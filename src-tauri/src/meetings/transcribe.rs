//! Transcribing a recording through the platform
//! (`getMeetingRecorder`).
//!
//! The recording is cut into parts the transcription tool takes (at most
//! `max_part_seconds` and `max_part_bytes`, cut in the quietest moment of
//! the last seconds before the limit, so no word is split if it can be
//! helped). The plan is kept in `meeting.json`; a resumed transcription
//! sends only the parts not done yet.
//!
//! Each part is an ordinary run that the core starts and follows itself,
//! as dictation does (`dictation/runs.rs`): `createRun` with the part as a
//! WAV file built in memory (`source: meeting_recorder`), then the run's
//! event stream, resumed with `?after=` when the server closes it. The web
//! view never sees the audio. A part that fails for a passing reason
//! (network, a 5xx, the server's own timeout) is tried again; a refusal
//! (402, 403, 413, a validation error) stops the transcription with the
//! platform's `error` and `detail`, so the person can read why.
//!
//! With `local`, each part is recognized on this PC instead, by dictation's
//! installed model (`Dictation::transcribe_samples`, VAD-chunked); nothing
//! is uploaded. The engine takes a part in slices of at most
//! [`LOCAL_SLICE_SAMPLES`], so a dictation meanwhile waits for one slice,
//! not for the part, and a cancel takes effect after the current slice.

use std::future::Future;
use std::io;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use serde_json::Value;
use tauri::{AppHandle, Manager};
use tauri_plugin_http::reqwest::{self, header, Method, StatusCode};
use url::Url;

use super::storage::{self, Piece, Plan, TranscriptStatus};
use super::wav::{self, Timeline, HEADER_BYTES, RATE};
use super::{Meetings, TranscribeMeeting};
use crate::config;
use crate::dictation::runs::{Frame, SseParser};
use crate::dictation::Dictation;
use crate::folders::upload::{is_plain_id, same_instance_url};
use crate::http::{self, Authorized, Body, Form, SendError};
use crate::instance::Session as InstanceSession;

/// `CreateRunForm.source`.
pub const SOURCE: &str = "meeting_recorder";
/// One part is never shorter than this (unless the recording is).
const MIN_PIECE_SAMPLES: u64 = RATE as u64;
/// The quiet moment is looked for in windows of 100 ms …
const QUIET_WINDOW: u64 = RATE as u64 / 10;
/// … within the last 15 s before the limit.
const QUIET_SEARCH: u64 = 15 * RATE as u64;
/// The most of a part the engine on this PC takes at once (30 s).
const LOCAL_SLICE_SAMPLES: u64 = 30 * RATE as u64;
/// Tries per part for passing failures.
const MAX_ATTEMPTS: u32 = 3;
/// One upload of up to ~25 MB.
const CREATE_TIMEOUT: Duration = Duration::from_secs(10 * 60);
/// One stream connection; the server closes it after about 120 s.
const STREAM_TIMEOUT: Duration = Duration::from_secs(150);
/// Reconnects of one run's stream in a row before giving up.
const MAX_RECONNECTS: u32 = 8;
/// A part's events are its transcript and a few frames.
const MAX_STREAM_BYTES: usize = 16 * 1024 * 1024;
const MAX_CREATE_BYTES: usize = 64 * 1024;
/// The longest `Retry-After` honored.
const MAX_RETRY_WAIT: Duration = Duration::from_secs(60);
const CANCEL_TIMEOUT: Duration = Duration::from_secs(10);
/// How often a waiting upload or stream looks at the cancel flag.
const CANCEL_POLL: Duration = Duration::from_millis(500);

// ---------------------------------------------------------------------------
// The plan.

/// The longest part: what the tool takes by time and by size, less 3 %.
pub fn max_piece_samples(max_part_seconds: u64, max_part_bytes: u64) -> u64 {
    let by_time = max_part_seconds.saturating_mul(u64::from(RATE));
    let by_size = max_part_bytes.saturating_sub(HEADER_BYTES) / 2;
    (by_time.min(by_size) / 100 * 97).max(MIN_PIECE_SAMPLES)
}

/// The middle of the quietest 100 ms window in `samples` (its offset).
pub fn quietest(samples: &[i16]) -> usize {
    let window = usize::try_from(QUIET_WINDOW).unwrap_or(1600);
    let mut best = (u64::MAX, samples.len());
    for (index, chunk) in samples.chunks(window).enumerate() {
        if chunk.len() < window {
            break;
        }
        let energy = chunk.iter().map(|s| u64::from(s.unsigned_abs()).pow(2)).sum::<u64>();
        if energy < best.0 {
            best = (energy, index * window + window / 2);
        }
    }
    best.1
}

/// Cuts `total` samples into parts of at most `max`, each cut in the
/// quietest moment of the last [`QUIET_SEARCH`] before its limit.
pub fn plan(
    total: u64,
    max: u64,
    mut read: impl FnMut(u64, u64) -> io::Result<Vec<i16>>,
) -> io::Result<Vec<Piece>> {
    let mut pieces = Vec::new();
    let mut start = 0;
    while total - start > max {
        let limit = start + max;
        let from = limit.saturating_sub(QUIET_SEARCH).max(start + max / 2);
        let samples = read(from, limit)?;
        let cut = (from + quietest(&samples) as u64).clamp(start + 1, limit);
        pieces.push(Piece { start, end: cut, done: false });
        start = cut;
    }
    if total > start {
        pieces.push(Piece { start, end: total, done: false });
    }
    Ok(pieces)
}

// ---------------------------------------------------------------------------
// One part as a run.

/// Why a part could not be transcribed.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Failure {
    pub code: String,
    /// The platform's words for the person, when it sent any.
    pub detail: Option<String>,
    /// A passing failure: the part may be tried again.
    pub retry: bool,
}

impl Failure {
    fn new(code: &str, retry: bool) -> Self {
        Self { code: code.into(), detail: None, retry }
    }

    fn canceled() -> Self {
        Self::new("canceled", false)
    }
}

/// A refusal's envelope (`{error, detail}`) as a failure.
pub fn refusal(status: StatusCode, body: &[u8]) -> Failure {
    let parsed: Value = serde_json::from_slice(body).unwrap_or(Value::Null);
    let fallback = match status {
        StatusCode::PAYMENT_REQUIRED => "insufficient_credits",
        StatusCode::PAYLOAD_TOO_LARGE => "file_too_large",
        StatusCode::FORBIDDEN => "forbidden",
        _ => "refused",
    };
    Failure {
        code: parsed["error"].as_str().unwrap_or(fallback).to_owned(),
        detail: parsed["detail"].as_str().map(str::to_owned),
        retry: status.is_server_error(),
    }
}

/// Follows a run's frames to its transcript. Unknown events are ignored.
#[derive(Default)]
pub struct Tracker {
    result: Option<String>,
    error: Option<Failure>,
}

impl Tracker {
    pub fn apply(&mut self, frame: &Frame) -> Option<Result<String, Failure>> {
        let data: Value = serde_json::from_str(&frame.data).unwrap_or(Value::Null);
        match frame.event.as_str() {
            "result" => {
                self.result = data["result"]["markdown"].as_str().map(str::to_owned);
                None
            }
            "error" => {
                let code = data["code"].as_str().unwrap_or("run_failed");
                self.error = Some(Failure {
                    code: code.to_owned(),
                    detail: data["message"].as_str().map(str::to_owned),
                    retry: matches!(code, "timeout" | "no_response"),
                });
                None
            }
            "done" => {
                Some(match (data["status"].as_str(), self.result.take(), self.error.take()) {
                    (Some("succeeded"), Some(text), _) => Ok(text),
                    (_, _, Some(failure)) => Err(failure),
                    _ => Err(Failure::new("run_failed", false)),
                })
            }
            _ => None,
        }
    }
}

#[derive(serde::Deserialize)]
struct CreatedRun {
    id: String,
    events_url: String,
}

#[derive(serde::Deserialize)]
struct RunEnvelope {
    run: CreatedRun,
}

fn retry_after(response: &reqwest::Response) -> Duration {
    response
        .headers()
        .get(header::RETRY_AFTER)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.trim().parse::<u64>().ok())
        .map_or(Duration::from_secs(2), Duration::from_secs)
        .clamp(Duration::from_secs(1), MAX_RETRY_WAIT)
}

fn send_failure(error: &SendError) -> Failure {
    match error {
        SendError::SignedOut => Failure::new("not_signed_in", false),
        _ => Failure::new("network_error", true),
    }
}

/// Awaits `future`, or answers `None` once `cancel` is set.
async fn or_cancel<F: Future>(future: F, cancel: &AtomicBool) -> Option<F::Output> {
    let mut future = Box::pin(future);
    loop {
        if let Ok(output) = tokio::time::timeout(CANCEL_POLL, &mut future).await {
            return Some(output);
        }
        if cancel.load(Ordering::SeqCst) {
            return None;
        }
    }
}

/// The platform's runs for one transcription, on the current instance.
pub struct Uploader {
    app: AppHandle,
    base: Url,
    header: String,
    create_http: reqwest::Client,
    stream_http: reqwest::Client,
}

impl Uploader {
    pub fn new(app: &AppHandle) -> Result<Self, Failure> {
        let base = app.state::<InstanceSession>().instance.as_ref().map(|i| i.url.clone());
        let base = base.ok_or_else(|| Failure::new("not_signed_in", false))?;
        let client = |timeout| {
            http::client(&base, timeout).map_err(|_| Failure::new("network_error", false))
        };
        Ok(Self {
            app: app.clone(),
            header: http::client_header(&app.package_info().version),
            create_http: client(CREATE_TIMEOUT)?,
            stream_http: client(STREAM_TIMEOUT)?,
            base,
        })
    }

    /// Transcribes one part, trying passing failures again.
    pub async fn transcribe(
        &self,
        tool_id: &str,
        fields: &Value,
        name: &str,
        wav: &[u8],
        cancel: &AtomicBool,
    ) -> Result<String, Failure> {
        let mut attempt = 0;
        loop {
            attempt += 1;
            let body = Form::default()
                .text("tool_id", tool_id)
                .text("source", SOURCE)
                .json("fields", fields)
                .file("files", name, "audio/wav", wav)
                .finish();
            match self.run(&body, cancel).await {
                Ok(text) => return Ok(text),
                Err((failure, wait)) if failure.retry && attempt < MAX_ATTEMPTS => {
                    log::info!("a recording's part failed ({}); trying again", failure.code);
                    let pause = wait.unwrap_or(Duration::from_secs(2 * u64::from(attempt)));
                    if or_cancel(tokio::time::sleep(pause), cancel).await.is_none() {
                        return Err(Failure::canceled());
                    }
                }
                Err((failure, _)) => return Err(failure),
            }
        }
    }

    /// One run: create and follow. A failure may carry the server's wait.
    async fn run(
        &self,
        body: &Body,
        cancel: &AtomicBool,
    ) -> Result<String, (Failure, Option<Duration>)> {
        let session = self.app.state::<InstanceSession>();
        let auth = session.auth().map_err(|_| (Failure::new("not_signed_in", false), None))?;
        let create = Authorized { http: &self.create_http, auth, client_header: &self.header };
        let run = or_cancel(self.create(&create, body), cancel)
            .await
            .ok_or((Failure::canceled(), None))??;
        let stream = Authorized { http: &self.stream_http, auth, client_header: &self.header };
        let outcome = or_cancel(self.follow(&stream, &run), cancel).await;
        match outcome {
            Some(Ok(Ok(text))) => Ok(text),
            Some(Ok(Err(failure))) => Err((failure, None)),
            Some(Err(failure)) => {
                if failure.code != "not_signed_in" {
                    self.cancel_in_background(&run.id);
                }
                Err((failure, None))
            }
            None => {
                self.cancel_in_background(&run.id);
                Err((Failure::canceled(), None))
            }
        }
    }

    async fn create(
        &self,
        client: &Authorized<'_>,
        body: &Body,
    ) -> Result<CreatedRun, (Failure, Option<Duration>)> {
        let url = config::endpoint(&self.base, "api/v1/runs/")
            .ok_or((Failure::new("invalid_response", false), None))?;
        let mut response = client
            .send(Method::POST, &url, Some(body))
            .await
            .map_err(|e| (send_failure(&e), None))?;
        let status = response.status();
        if status == StatusCode::TOO_MANY_REQUESTS {
            return Err((Failure::new("rate_limited", true), Some(retry_after(&response))));
        }
        if status != StatusCode::ACCEPTED && !status.is_success() {
            log::warn!("a recording's part was refused: {status}");
            let bytes =
                http::read_limited(&mut response, MAX_CREATE_BYTES).await.unwrap_or_default();
            return Err((refusal(status, &bytes), None));
        }
        let invalid = || (Failure::new("invalid_response", false), None);
        let bytes =
            http::read_limited(&mut response, MAX_CREATE_BYTES).await.ok_or_else(invalid)?;
        let run = serde_json::from_slice::<RunEnvelope>(&bytes).map_err(|_| invalid())?.run;
        if !is_plain_id(&run.id) {
            return Err(invalid());
        }
        Ok(run)
    }

    /// Reads the run's events until its outcome (`Ok`), resuming after a
    /// close; `Err` when the core gave up following it.
    async fn follow(
        &self,
        client: &Authorized<'_>,
        run: &CreatedRun,
    ) -> Result<Result<String, Failure>, Failure> {
        let events = same_instance_url(&self.base, &run.events_url)
            .ok_or_else(|| Failure::new("invalid_response", false))?;
        let mut tracker = Tracker::default();
        let mut last_id: Option<String> = None;
        let mut received = 0usize;
        let mut failures = 0u32;
        loop {
            if failures > MAX_RECONNECTS {
                return Err(Failure::new("network_error", true));
            }
            if failures > 0 {
                tokio::time::sleep(Duration::from_secs(u64::from(failures.min(4)))).await;
            }
            let mut url = events.clone();
            if let Some(id) = last_id.as_deref().filter(|id| id.bytes().all(|b| b.is_ascii_digit()))
            {
                url.query_pairs_mut().append_pair("after", id);
            }
            let mut response = match client.send(Method::GET, &url, None).await {
                Ok(response) => response,
                Err(SendError::SignedOut) => return Err(Failure::new("not_signed_in", false)),
                Err(_) => {
                    failures += 1;
                    continue;
                }
            };
            if response.status() == StatusCode::TOO_MANY_REQUESTS {
                failures += 1;
                tokio::time::sleep(retry_after(&response)).await;
                continue;
            }
            if !response.status().is_success() {
                log::warn!("a recording part's events answered {}", response.status());
                return Err(Failure::new("network_error", true));
            }
            let mut parser = SseParser::default();
            let mut got_bytes = false;
            let closed_cleanly = loop {
                match response.chunk().await {
                    Ok(Some(chunk)) => {
                        got_bytes |= !chunk.is_empty();
                        received += chunk.len();
                        if received > MAX_STREAM_BYTES {
                            return Err(Failure::new("response_too_large", false));
                        }
                        for frame in parser.feed(&chunk) {
                            if frame.id.is_some() {
                                last_id.clone_from(&frame.id);
                            }
                            if let Some(outcome) = tracker.apply(&frame) {
                                return Ok(outcome);
                            }
                        }
                    }
                    Ok(None) => break true,
                    Err(_) => break false,
                }
            };
            if closed_cleanly && got_bytes {
                failures = 0;
            } else {
                failures += 1;
            }
        }
    }

    fn cancel_in_background(&self, run_id: &str) {
        let Some(url) = config::endpoint(&self.base, &format!("api/v1/runs/{run_id}/cancel/"))
        else {
            return;
        };
        let app = self.app.clone();
        let http = self.create_http.clone();
        let header = self.header.clone();
        tauri::async_runtime::spawn(async move {
            let session = app.state::<InstanceSession>();
            let Ok(auth) = session.auth() else { return };
            let client = Authorized { http: &http, auth, client_header: &header };
            if !matches!(
                tokio::time::timeout(CANCEL_TIMEOUT, client.send(Method::POST, &url, None)).await,
                Ok(Ok(_))
            ) {
                log::info!("a recording part's run could not be canceled");
            }
        });
    }
}

// ---------------------------------------------------------------------------
// The job.

/// The plan for a transcription: the kept one when it fits, else a new one.
pub fn plan_for(
    dir: &std::path::Path,
    kept: Option<&Plan>,
    request: &TranscribeMeeting,
) -> io::Result<Plan> {
    let timeline = Timeline::open(storage::audio_parts(dir))?;
    let total = timeline.total();
    let max_samples = max_piece_samples(request.max_part_seconds, request.max_part_bytes);
    if let Some(kept) = kept
        .filter(|p| !request.restart && p.max_samples == max_samples && p.total_samples == total)
    {
        return Ok(kept.clone());
    }
    let pieces = plan(total, max_samples, |from, to| timeline.read(from, to))?;
    Ok(Plan { max_samples, total_samples: total, pieces })
}

/// Who turns a part into text.
enum Engine {
    /// The platform's transcription tool, one run per part.
    Platform(Box<Uploader>),
    /// Dictation's installed model on this PC; the audio stays here.
    Local { dictation: Dictation, model: PathBuf },
}

/// The recording's 16-bit samples as the speech engine takes them.
fn to_float(samples: &[i16]) -> Vec<f32> {
    samples.iter().map(|&s| f32::from(s) / 32_768.0).collect()
}

/// Recognizes a part slice by slice, each cut in a quiet moment.
async fn in_slices<F: Future<Output = Result<String, Failure>>>(
    samples: &[i16],
    cancel: &AtomicBool,
    mut recognize: impl FnMut(Vec<f32>) -> F,
) -> Result<String, Failure> {
    let at = |i: u64| usize::try_from(i).map_or(samples.len(), |i| i.min(samples.len()));
    let slices = plan(samples.len() as u64, LOCAL_SLICE_SAMPLES, |from, to| {
        Ok(samples[at(from)..at(to)].to_vec())
    })
    .map_err(|_| Failure::new("file_read_failed", false))?;
    let mut texts = Vec::new();
    for slice in slices {
        if cancel.load(Ordering::SeqCst) {
            return Err(Failure::canceled());
        }
        let text = recognize(to_float(&samples[at(slice.start)..at(slice.end)])).await?;
        if !text.trim().is_empty() {
            texts.push(text.trim().to_owned());
        }
    }
    Ok(texts.join(" "))
}

/// Runs a transcription to its end (or its cancel), part by part.
pub async fn run_job(
    app: AppHandle,
    meetings: Meetings,
    dir: PathBuf,
    id: String,
    request: TranscribeMeeting,
    cancel: Arc<AtomicBool>,
) {
    let failure = transcribe_parts(&app, &meetings, &dir, &id, &request, &cancel).await.err();
    meetings.finish_transcription(&app, &dir, &id, &request, failure.as_ref());
}

async fn transcribe_parts(
    app: &AppHandle,
    meetings: &Meetings,
    dir: &std::path::Path,
    id: &str,
    request: &TranscribeMeeting,
    cancel: &AtomicBool,
) -> Result<(), Failure> {
    let engine = if request.local {
        let dictation = app
            .try_state::<Dictation>()
            .map(|state| state.inner().clone())
            .ok_or_else(|| Failure::new("model_not_installed", false))?;
        let model =
            dictation.meeting_model().ok_or_else(|| Failure::new("model_not_installed", false))?;
        Engine::Local { dictation, model }
    } else {
        Engine::Platform(Box::new(Uploader::new(app)?))
    };
    let plan = storage::read_meeting(dir)
        .ok()
        .and_then(|m| m.transcript.plan)
        .ok_or_else(|| Failure::new("file_read_failed", false))?;
    let count = plan.pieces.len();
    for (index, piece) in plan.pieces.iter().enumerate() {
        if piece.done {
            continue;
        }
        if cancel.load(Ordering::SeqCst) {
            return Err(Failure::canceled());
        }
        let parts_dir = dir.to_owned();
        let (start, end) = (piece.start, piece.end);
        let samples = tauri::async_runtime::spawn_blocking(move || {
            Timeline::open(storage::audio_parts(&parts_dir))
                .and_then(|timeline| timeline.read(start, end))
        })
        .await
        .ok()
        .and_then(Result::ok)
        .ok_or_else(|| Failure::new("file_read_failed", false))?;
        let text = match &engine {
            Engine::Local { dictation, model } => {
                in_slices(&samples, cancel, |slice| {
                    let recognized = dictation.transcribe_samples(model.clone(), slice);
                    async move { recognized.await.map_err(|c| Failure::new(c.as_str(), false)) }
                })
                .await?
            }
            Engine::Platform(uploader) => {
                let name = if count > 1 {
                    format!("aufnahme-teil-{:02}.wav", index + 1)
                } else {
                    "aufnahme.wav".to_owned()
                };
                let wav = wav::encode(&samples);
                uploader.transcribe(&request.tool_id, &request.fields, &name, &wav, cancel).await?
            }
        };
        drop(samples);
        meetings
            .piece_done(app, dir, id, index, &text)
            .map_err(|_| Failure::new("file_write_failed", false))?;
    }
    Ok(())
}

/// The status a transcription ends in. `has_text`: a transcript from before
/// the run is still there, and stands when the run finished no part.
pub fn end_status(
    plan: Option<&Plan>,
    has_text: bool,
    failed: bool,
    canceled: bool,
) -> TranscriptStatus {
    let done = plan.map_or(0, |p| p.pieces.iter().filter(|piece| piece.done).count());
    let all = plan.is_some_and(|p| !p.pieces.is_empty() && p.pieces.iter().all(|piece| piece.done));
    if all && !failed {
        TranscriptStatus::Done
    } else if done > 0 {
        TranscriptStatus::Partial
    } else if has_text {
        TranscriptStatus::Done
    } else if canceled {
        TranscriptStatus::None
    } else {
        TranscriptStatus::Failed
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_longest_part_follows_time_and_size() {
        // 10 minutes, 25 MB: time is the smaller limit.
        assert_eq!(max_piece_samples(600, 25 * 1024 * 1024), 600 * 16_000 / 100 * 97);
        // 5 MB holds less than 10 minutes.
        assert_eq!(max_piece_samples(600, 5 * 1024 * 1024), (5 * 1024 * 1024 - 44) / 2 / 100 * 97);
        assert_eq!(max_piece_samples(0, 0), 16_000);
    }

    #[test]
    fn the_quietest_window_is_found() {
        let mut samples = vec![10_000_i16; 16_000];
        for sample in &mut samples[8_000..9_600] {
            *sample = 0;
        }
        assert_eq!(quietest(&samples), 8_000 + 800);
        assert_eq!(quietest(&[]), 0);
    }

    #[test]
    fn a_long_recording_is_cut_in_pauses() {
        let rate = u64::from(RATE);
        let total = 100 * rate;
        let max = 40 * rate;
        // Loud everywhere except a pause at 35 s.
        let pause = 35 * rate..35 * rate + 1_600;
        let read = |from: u64, to: u64| -> io::Result<Vec<i16>> {
            Ok((from..to).map(|i| if pause.contains(&i) { 0 } else { 5_000 }).collect())
        };
        let pieces = plan(total, max, read).unwrap_or_default();
        assert_eq!(pieces.len(), 3);
        assert_eq!(pieces[0].start, 0);
        assert_eq!(pieces[0].end, 35 * rate + 800);
        assert_eq!(pieces[1].start, pieces[0].end);
        assert_eq!(pieces.last().map(|p| p.end), Some(total));
        assert!(pieces.iter().all(|p| p.end - p.start <= max && !p.done));
    }

    #[test]
    fn a_short_recording_is_one_part() {
        let pieces = plan(500, 1_000, |_, _| Ok(Vec::new())).unwrap_or_default();
        assert_eq!(pieces, vec![Piece { start: 0, end: 500, done: false }]);
        assert!(plan(0, 1_000, |_, _| Ok(Vec::new())).unwrap_or_default().is_empty());
    }

    #[test]
    fn samples_reach_the_local_engine_in_range() {
        let floats = to_float(&[i16::MIN, 0, 16_384, i16::MAX]);
        assert!((floats[0] + 1.0).abs() < f32::EPSILON);
        assert!(floats[1].abs() < f32::EPSILON);
        assert!((floats[2] - 0.5).abs() < f32::EPSILON);
        assert!(floats[3] < 1.0 && floats[3] > 0.999);
    }

    #[test]
    fn a_local_request_needs_no_tool() {
        let request: TranscribeMeeting = serde_json::from_value(serde_json::json!({
            "toolId": "", "fields": {}, "maxPartBytes": 1, "maxPartSeconds": 1,
            "restart": false, "local": true,
        }))
        .unwrap_or_else(|_| unreachable!());
        assert!(request.local);
        let older: TranscribeMeeting = serde_json::from_value(serde_json::json!({
            "toolId": "t", "fields": {}, "maxPartBytes": 1, "maxPartSeconds": 1, "restart": false,
        }))
        .unwrap_or_else(|_| unreachable!());
        assert!(!older.local);
    }

    #[tokio::test]
    async fn a_part_on_this_pc_goes_in_slices_and_cancels_between_them() {
        let samples = vec![1_000_i16; 100 * RATE as usize];
        let cancel = AtomicBool::new(false);
        let mut lengths = Vec::new();
        let text = in_slices(&samples, &cancel, |slice| {
            lengths.push(slice.len());
            async { Ok(" Wort ".to_owned()) }
        })
        .await;
        assert!(lengths.iter().all(|&n| n as u64 <= LOCAL_SLICE_SAMPLES), "{lengths:?}");
        assert_eq!(lengths.iter().sum::<usize>(), samples.len(), "nothing is left out");
        assert_eq!(text, Ok(vec!["Wort"; lengths.len()].join(" ")));

        let mut calls = 0;
        let stopped = in_slices(&samples, &cancel, |_| {
            calls += 1;
            cancel.store(true, Ordering::SeqCst);
            async { Ok(String::new()) }
        })
        .await;
        assert_eq!((stopped, calls), (Err(Failure::canceled()), 1));
    }

    fn frame(event: &str, data: &str) -> Frame {
        Frame { id: None, event: event.into(), data: data.into() }
    }

    #[test]
    fn the_tracker_reads_the_result_and_the_platforms_words() {
        let mut tracker = Tracker::default();
        assert!(tracker.apply(&frame("result", r#"{"result": {"markdown": "Hallo"}}"#)).is_none());
        assert_eq!(
            tracker.apply(&frame("done", r#"{"status": "succeeded"}"#)),
            Some(Ok("Hallo".into()))
        );

        let mut tracker = Tracker::default();
        tracker.apply(&frame(
            "error",
            r#"{"code": "insufficient_credits", "message": "Kein Guthaben."}"#,
        ));
        let outcome = tracker.apply(&frame("done", r#"{"status": "failed"}"#));
        assert_eq!(
            outcome,
            Some(Err(Failure {
                code: "insufficient_credits".into(),
                detail: Some("Kein Guthaben.".into()),
                retry: false
            }))
        );
        let mut tracker = Tracker::default();
        tracker.apply(&frame("error", r#"{"code": "timeout", "message": "x"}"#));
        assert!(matches!(
            tracker.apply(&frame("done", "{}")),
            Some(Err(Failure { retry: true, .. }))
        ));
    }

    #[test]
    fn refusals_keep_the_platforms_code_and_detail() {
        let failure =
            refusal(StatusCode::PAYMENT_REQUIRED, br#"{"success": false, "detail": "Leer."}"#);
        assert_eq!(failure.code, "insufficient_credits");
        assert_eq!(failure.detail.as_deref(), Some("Leer."));
        assert!(!failure.retry);
        let failure =
            refusal(StatusCode::BAD_REQUEST, br#"{"error": "file_rejected", "detail": "Nein."}"#);
        assert_eq!(failure.code, "file_rejected");
        assert!(refusal(StatusCode::BAD_GATEWAY, b"").retry);
    }

    #[test]
    fn the_end_status_follows_the_parts() {
        let plan = |done: &[bool]| Plan {
            max_samples: 1,
            total_samples: 1,
            pieces: done.iter().map(|d| Piece { start: 0, end: 1, done: *d }).collect(),
        };
        let status = |done: &[bool], has_text, canceled, failed| {
            end_status(Some(&plan(done)), has_text, failed, canceled)
        };
        assert_eq!(status(&[true, true], false, false, false), TranscriptStatus::Done);
        assert_eq!(status(&[true, false], false, false, true), TranscriptStatus::Partial);
        assert_eq!(status(&[false], false, false, true), TranscriptStatus::Failed);
        assert_eq!(status(&[false], false, true, true), TranscriptStatus::None);
        assert_eq!(status(&[false], true, false, true), TranscriptStatus::Done);
        assert_eq!(status(&[false], true, true, true), TranscriptStatus::Done);
    }
}
