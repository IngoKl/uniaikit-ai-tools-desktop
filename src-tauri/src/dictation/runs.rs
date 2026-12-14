//! Dictation through the platform: ordinary runs (`createRun`, then the
//! run's event stream), made by the core itself on its authorised path
//! (`http::Authorized`: bearer token, client header, one refresh after a
//! 401). The web view takes no part, so neither the recording nor the
//! transcript ever enters it.
//!
//! - Speech recognition (`server.tool_id`, `transcription-v1`): the
//!   recording as a WAV file built in memory, `processing_level: light`.
//!   The audio leaves the PC; it is never written to disk or logged.
//! - Cleanup (`cleanup.tool_id`, `dictation-cleanup-v1`): the transcript as
//!   the run's `text`; only text leaves the PC.
//!
//! The answer is the run's `result.markdown`. The stream is read until
//! `done` and resumed with `?after=<last id>` when the server closes it
//! early (its ~120 s limit). A run that outlives its budget is cancelled.

use std::time::{Duration, Instant};

use serde::Deserialize;
use serde_json::Value;
use tauri::{AppHandle, Manager};
use tauri_plugin_http::reqwest::{self, header, Method, StatusCode};
use url::Url;

use super::pipeline::{BoxFuture, RemoteSpeech};
use super::DictationCode;
use crate::config;
use crate::folders::upload::{is_plain_id, same_instance_url};
use crate::http::{self, Authorized, Body, SendError};
use crate::instance::Session as InstanceSession;

/// `CreateRunForm.source`: where the run started, for the platform's statistics.
pub const SOURCE: &str = "dictation";
/// The recording's file name in the run (the platform takes the type from it).
pub const WAV_NAME: &str = "diktat.wav";
/// How long a recognition may take in all (upload, queue, answer).
pub const TRANSCRIBE_BUDGET: Duration = Duration::from_secs(5 * 60);
/// How long the person waits for the cleanup before the raw text is pasted.
pub const CLEANUP_BUDGET: Duration = Duration::from_secs(45);
/// One request: the upload of up to 15 minutes of 16 kHz audio (~29 MB).
const CREATE_TIMEOUT: Duration = Duration::from_secs(180);
/// One stream connection; the server closes it after about 120 s.
const STREAM_TIMEOUT: Duration = Duration::from_secs(150);
/// Reconnects (or 429 waits) of one run's stream before giving up.
const MAX_RECONNECTS: u32 = 8;
/// A dictation's events are a few kilobytes; far more is refused.
const MAX_STREAM_BYTES: usize = 8 * 1024 * 1024;
/// The longest `Retry-After` the core waits for a stream.
const MAX_RETRY_WAIT: Duration = Duration::from_secs(10);

// ---------------------------------------------------------------------------
// The request body.

/// A `multipart/form-data` body, built by hand: the HTTP plugin's reqwest
/// has no multipart feature enabled.
pub struct Form {
    boundary: String,
    bytes: Vec<u8>,
}

impl Default for Form {
    fn default() -> Self {
        Self { boundary: format!("uniaikit-{:032x}", rand::random::<u128>()), bytes: Vec::new() }
    }
}

impl Form {
    fn part(&mut self, disposition: &str, content_type: Option<&str>, value: &[u8]) {
        let head =
            format!("--{}\r\nContent-Disposition: form-data; {disposition}\r\n", self.boundary);
        self.bytes.extend_from_slice(head.as_bytes());
        if let Some(content_type) = content_type {
            self.bytes.extend_from_slice(format!("Content-Type: {content_type}\r\n").as_bytes());
        }
        self.bytes.extend_from_slice(b"\r\n");
        self.bytes.extend_from_slice(value);
        self.bytes.extend_from_slice(b"\r\n");
    }

    /// A plain field. `name` is one of ours (no quoting needed).
    #[must_use]
    pub fn text(mut self, name: &str, value: &str) -> Self {
        self.part(&format!("name=\"{name}\""), None, value.as_bytes());
        self
    }

    /// A JSON field (the contract encodes `fields` as `application/json`).
    #[must_use]
    pub fn json(mut self, name: &str, value: &Value) -> Self {
        let bytes = serde_json::to_vec(value).unwrap_or_else(|_| b"{}".to_vec());
        self.part(&format!("name=\"{name}\""), Some("application/json"), &bytes);
        self
    }

    /// A file field. `filename` is one of ours (no quoting needed).
    #[must_use]
    pub fn file(mut self, name: &str, filename: &str, content_type: &str, bytes: &[u8]) -> Self {
        self.part(&format!("name=\"{name}\"; filename=\"{filename}\""), Some(content_type), bytes);
        self
    }

    pub fn finish(mut self) -> Body {
        self.bytes.extend_from_slice(format!("--{}--\r\n", self.boundary).as_bytes());
        Body {
            content_type: format!("multipart/form-data; boundary={}", self.boundary),
            bytes: self.bytes,
        }
    }
}

/// The run that recognises a recording.
pub fn transcription_form(tool_id: &str, wav: &[u8]) -> Body {
    Form::default()
        .text("tool_id", tool_id)
        .text("source", SOURCE)
        // Paragraphs and punctuation only: no headings in a dictation.
        .json("fields", &serde_json::json!({"processing_level": "light"}))
        .file("files", WAV_NAME, "audio/wav", wav)
        .finish()
}

/// The run that tidies a transcript; only the text goes.
pub fn cleanup_form(tool_id: &str, text: &str) -> Body {
    Form::default().text("tool_id", tool_id).text("source", SOURCE).text("text", text).finish()
}

// ---------------------------------------------------------------------------
// The event stream.

/// One SSE frame (`id:`, `event:`, `data:` lines up to a blank line).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Frame {
    pub id: Option<String>,
    pub event: String,
    pub data: String,
}

/// Splits a byte stream into SSE frames; comments (`: keepalive`) and
/// unknown fields are skipped. Bytes may arrive cut anywhere.
#[derive(Default)]
pub struct SseParser {
    pending: Vec<u8>,
    frame: Frame,
    has_data: bool,
}

impl SseParser {
    /// Feeds bytes; returns the frames they completed.
    pub fn feed(&mut self, bytes: &[u8]) -> Vec<Frame> {
        self.pending.extend_from_slice(bytes);
        let mut frames = Vec::new();
        while let Some(end) = self.pending.iter().position(|b| *b == b'\n') {
            let line: Vec<u8> = self.pending.drain(..=end).collect();
            let line = String::from_utf8_lossy(&line);
            let line = line.trim_end_matches(['\n', '\r']);
            if line.is_empty() {
                if self.has_data || !self.frame.event.is_empty() {
                    frames.push(std::mem::take(&mut self.frame));
                }
                self.has_data = false;
                continue;
            }
            if line.starts_with(':') {
                continue;
            }
            let (field, value) = line.split_once(':').unwrap_or((line, ""));
            let value = value.strip_prefix(' ').unwrap_or(value);
            match field {
                "id" => self.frame.id = Some(value.to_owned()),
                "event" => value.clone_into(&mut self.frame.event),
                "data" => {
                    if self.has_data {
                        self.frame.data.push('\n');
                    }
                    self.frame.data.push_str(value);
                    self.has_data = true;
                }
                _ => {}
            }
        }
        frames
    }
}

/// A run's failure as dictation's code: the wallet, or anything else.
fn failure(code: &str) -> DictationCode {
    if code == "insufficient_credits" {
        DictationCode::InsufficientCredits
    } else {
        DictationCode::ServerFailed
    }
}

/// Follows a run's frames to its answer. Unknown events are ignored (open set).
#[derive(Default)]
pub struct RunTracker {
    result: Option<String>,
}

impl RunTracker {
    /// Takes one frame; `Some` once the run's outcome is known.
    pub fn apply(&mut self, frame: &Frame) -> Option<Result<String, DictationCode>> {
        let data: Value = serde_json::from_str(&frame.data).unwrap_or(Value::Null);
        match frame.event.as_str() {
            "result" => {
                self.result = data["result"]["markdown"].as_str().map(str::to_owned);
                None
            }
            "error" => Some(Err(failure(data["code"].as_str().unwrap_or_default()))),
            "done" => Some(match (data["status"].as_str(), self.result.take()) {
                (Some("succeeded"), Some(text)) => Ok(text),
                _ => Err(DictationCode::ServerFailed),
            }),
            _ => None,
        }
    }
}

// ---------------------------------------------------------------------------
// The client.

#[derive(Deserialize)]
struct CreatedRun {
    id: String,
    events_url: String,
}

#[derive(Deserialize)]
struct RunEnvelope {
    run: CreatedRun,
}

fn send_failure(error: &SendError) -> DictationCode {
    match error {
        SendError::SignedOut => DictationCode::NotConfigured,
        _ => DictationCode::ServerFailed,
    }
}

fn retry_after(response: &reqwest::Response) -> Duration {
    response
        .headers()
        .get(header::RETRY_AFTER)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.trim().parse::<u64>().ok())
        .map_or(Duration::from_secs(1), Duration::from_secs)
        .clamp(Duration::from_secs(1), MAX_RETRY_WAIT)
}

/// The platform's runs for one dictation, on the current instance.
pub struct PlatformRuns {
    app: AppHandle,
    base: Url,
    header: String,
    create_http: reqwest::Client,
    stream_http: reqwest::Client,
}

impl PlatformRuns {
    pub fn new(app: &AppHandle) -> Result<Self, DictationCode> {
        let base = app.state::<InstanceSession>().instance.as_ref().map(|i| i.url.clone());
        let base = base.ok_or(DictationCode::NotConfigured)?;
        let client =
            |timeout| http::client(&base, timeout).map_err(|_| DictationCode::ServerFailed);
        Ok(Self {
            app: app.clone(),
            header: http::client_header(&app.package_info().version),
            create_http: client(CREATE_TIMEOUT)?,
            stream_http: client(STREAM_TIMEOUT)?,
            base,
        })
    }

    /// Starts a run and follows it to its answer within `budget`.
    async fn run(&self, body: Body, budget: Duration) -> Result<String, DictationCode> {
        let started = Instant::now();
        let session = self.app.state::<InstanceSession>();
        let auth = session.auth().map_err(|_| DictationCode::NotConfigured)?;
        let create = Authorized { http: &self.create_http, auth, client_header: &self.header };
        let run = tokio::time::timeout(budget, self.create(&create, &body))
            .await
            .map_err(|_| DictationCode::ServerFailed)??;
        drop(body);
        let stream = Authorized { http: &self.stream_http, auth, client_header: &self.header };
        let left = budget.saturating_sub(started.elapsed());
        if let Ok(outcome) = tokio::time::timeout(left, self.follow(&stream, &run)).await {
            return outcome;
        }
        log::info!("a dictation run took too long; cancelling it");
        self.cancel(&create, &run.id).await;
        Err(DictationCode::ServerFailed)
    }

    /// `POST /api/v1/runs/` → the run's id and events URL.
    async fn create(
        &self,
        client: &Authorized<'_>,
        body: &Body,
    ) -> Result<CreatedRun, DictationCode> {
        let url =
            config::endpoint(&self.base, "api/v1/runs/").ok_or(DictationCode::ServerFailed)?;
        let response =
            client.send(Method::POST, &url, Some(body)).await.map_err(|e| send_failure(&e))?;
        let status = response.status();
        if status == StatusCode::PAYMENT_REQUIRED {
            return Err(DictationCode::InsufficientCredits);
        }
        if status != StatusCode::ACCEPTED && !status.is_success() {
            log::warn!("a dictation run was refused: {status}");
            return Err(DictationCode::ServerFailed);
        }
        let bytes = response.bytes().await.map_err(|_| DictationCode::ServerFailed)?;
        let run = serde_json::from_slice::<RunEnvelope>(&bytes)
            .map_err(|_| DictationCode::ServerFailed)?
            .run;
        if !is_plain_id(&run.id) {
            return Err(DictationCode::ServerFailed);
        }
        Ok(run)
    }

    /// Reads the run's events until its outcome, resuming after a close.
    async fn follow(
        &self,
        client: &Authorized<'_>,
        run: &CreatedRun,
    ) -> Result<String, DictationCode> {
        // The token goes only to the instance's own origin and base path.
        let events =
            same_instance_url(&self.base, &run.events_url).ok_or(DictationCode::ServerFailed)?;
        let mut tracker = RunTracker::default();
        let mut last_id: Option<String> = None;
        let mut received = 0usize;
        let mut attempts = 0u32;
        loop {
            if attempts > MAX_RECONNECTS {
                return Err(DictationCode::ServerFailed);
            }
            attempts += 1;
            let mut url = events.clone();
            if let Some(id) = last_id.as_deref().filter(|id| id.bytes().all(|b| b.is_ascii_digit()))
            {
                url.query_pairs_mut().append_pair("after", id);
            }
            let mut response = match client.send(Method::GET, &url, None).await {
                Ok(response) => response,
                Err(SendError::SignedOut) => return Err(DictationCode::NotConfigured),
                Err(_) => {
                    tokio::time::sleep(Duration::from_secs(1)).await;
                    continue;
                }
            };
            if response.status() == StatusCode::TOO_MANY_REQUESTS {
                tokio::time::sleep(retry_after(&response)).await;
                continue;
            }
            if !response.status().is_success() {
                log::warn!("a dictation run's events answered {}", response.status());
                return Err(DictationCode::ServerFailed);
            }
            let mut parser = SseParser::default();
            // A broken connection ends this read; the loop resumes it.
            while let Ok(Some(chunk)) = response.chunk().await {
                received += chunk.len();
                if received > MAX_STREAM_BYTES {
                    return Err(DictationCode::ServerFailed);
                }
                for frame in parser.feed(&chunk) {
                    if frame.id.is_some() {
                        last_id.clone_from(&frame.id);
                    }
                    if let Some(outcome) = tracker.apply(&frame) {
                        return outcome;
                    }
                }
            }
        }
    }

    /// Asks the platform to stop a run nobody waits for any more.
    async fn cancel(&self, client: &Authorized<'_>, run_id: &str) {
        let Some(url) = config::endpoint(&self.base, &format!("api/v1/runs/{run_id}/cancel/"))
        else {
            return;
        };
        if let Err(error) = client.send(Method::POST, &url, None).await {
            log::info!("a dictation run could not be cancelled: {}", error.code());
        }
    }
}

impl RemoteSpeech for PlatformRuns {
    fn transcribe<'a>(
        &'a self,
        tool_id: &'a str,
        wav: Vec<u8>,
    ) -> BoxFuture<'a, Result<String, DictationCode>> {
        Box::pin(async move {
            let body = transcription_form(tool_id, &wav);
            drop(wav);
            self.run(body, TRANSCRIBE_BUDGET).await
        })
    }

    fn clean_up<'a>(
        &'a self,
        tool_id: &'a str,
        text: &'a str,
    ) -> BoxFuture<'a, Result<String, DictationCode>> {
        Box::pin(self.run(cleanup_form(tool_id, text), CLEANUP_BUDGET))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn body_text(body: &Body) -> String {
        String::from_utf8_lossy(&body.bytes).into_owned()
    }

    #[test]
    fn the_transcription_form_carries_the_wav_and_light_processing() {
        let wav = super::super::audio::encode_wav(&[0.0, 0.5], 16_000);
        let body = transcription_form("transcription-v1", &wav);
        let boundary = body.content_type.trim_start_matches("multipart/form-data; boundary=");
        assert!(boundary.starts_with("uniaikit-"));
        let text = body_text(&body);
        assert!(text.contains("name=\"tool_id\"\r\n\r\ntranscription-v1\r\n"));
        assert!(text.contains("name=\"source\"\r\n\r\ndictation\r\n"));
        assert!(text.contains(
            "name=\"fields\"\r\nContent-Type: application/json\r\n\r\n{\"processing_level\":\"light\"}"
        ));
        assert!(text.contains(
            "name=\"files\"; filename=\"diktat.wav\"\r\nContent-Type: audio/wav\r\n\r\nRIFF"
        ));
        assert!(text.ends_with(&format!("--{boundary}--\r\n")));
        assert!(!text.contains("name=\"text\""), "no transcript goes with the audio");
    }

    #[test]
    fn the_cleanup_form_sends_only_text() {
        let body = cleanup_form("dictation-cleanup-v1", "äh hallo");
        let text = body_text(&body);
        assert!(text.contains("name=\"text\"\r\n\r\näh hallo\r\n"));
        assert!(!text.contains("filename="), "no file, no audio");
    }

    #[test]
    fn the_parser_reads_frames_cut_anywhere_and_skips_comments() {
        let raw = b": keepalive\n\nid: 1\nevent: status\ndata: {\"type\":\"status\"}\n\nid: 2\r\nevent: result\r\ndata: {\"a\":\r\ndata: 1}\r\n\r\n";
        let mut parser = SseParser::default();
        let mut frames = Vec::new();
        for chunk in raw.chunks(5) {
            frames.extend(parser.feed(chunk));
        }
        assert_eq!(frames.len(), 2);
        assert_eq!(frames[0].id.as_deref(), Some("1"));
        assert_eq!(frames[0].event, "status");
        assert_eq!(frames[1].event, "result");
        assert_eq!(frames[1].data, "{\"a\":\n1}");
    }

    fn frame(event: &str, data: &Value) -> Frame {
        Frame { id: None, event: event.into(), data: data.to_string() }
    }

    #[test]
    fn the_tracker_answers_the_result_after_done() {
        let mut tracker = RunTracker::default();
        assert_eq!(tracker.apply(&frame("status", &json!({"status": "running"}))), None);
        assert_eq!(tracker.apply(&frame("delta", &json!({"text": "Hal"}))), None);
        assert_eq!(tracker.apply(&frame("plan", &json!({}))), None, "unknown events are ignored");
        assert_eq!(
            tracker
                .apply(&frame("result", &json!({"result": {"markdown": "Hallo.", "files": []}}))),
            None
        );
        assert_eq!(
            tracker.apply(&frame("done", &json!({"status": "succeeded"}))),
            Some(Ok("Hallo.".into()))
        );
    }

    #[test]
    fn the_tracker_maps_failures() {
        let mut tracker = RunTracker::default();
        assert_eq!(
            tracker
                .apply(&frame("error", &json!({"code": "insufficient_credits", "message": "…"}))),
            Some(Err(DictationCode::InsufficientCredits))
        );
        let mut tracker = RunTracker::default();
        assert_eq!(
            tracker.apply(&frame("error", &json!({"code": "timeout", "message": "…"}))),
            Some(Err(DictationCode::ServerFailed))
        );
        let mut tracker = RunTracker::default();
        assert_eq!(
            tracker.apply(&frame("done", &json!({"status": "cancelled"}))),
            Some(Err(DictationCode::ServerFailed)),
            "done without a result"
        );
    }
}
