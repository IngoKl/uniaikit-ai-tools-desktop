//! The meeting recorder (docs/architecture.md#meeting-recorder).
//!
//! Records the microphone and, if the person wants, the PC's own sound
//! (WASAPI loopback), mixes both to 16 kHz mono and writes them to disk as
//! they arrive (`recorder.rs`, `wav.rs`), so a crash loses seconds at most.
//! Recordings are kept per instance and account (`storage.rs`) and are not
//! wiped on sign-out; only the person deletes one, for good. The
//! audio alone is deleted after 30 days (`storage::sweep_audio`, at startup).
//!
//! Transcription goes through the platform part by part (`transcribe.rs`);
//! the core uploads the audio itself, so it never enters the web view. The
//! transcript (text) and the analyses' results are handed to and from the
//! UI by command. Events carry only ids, levels and states.

pub mod capture;
pub mod document;
pub mod mixer;
pub mod recorder;
pub mod storage;
pub mod transcribe;
pub mod wav;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::thread::JoinHandle;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};
use url::Url;

use crate::error::AppError;
use crate::folders::instance_key;
use crate::notify::{self, Toast};
use crate::store::AppStore;
use crate::tray;
use capture::{Kind, Source};
use recorder::{Control, Input};
use storage::{MeetingFile, SavedAnalysis, Sources, State, TranscriptStatus};
use transcribe::Failure;

/// The running recording's levels and time, every ~200 ms; `null` when it ends.
pub const LIVE_EVENT: &str = "meeting://live";
/// A recording changed or went away (id only).
pub const CHANGED_EVENT: &str = "meeting://changed";
/// Free space needed to start a recording (about 8 hours of audio).
const START_FREE_BYTES: u64 = 1024 * 1024 * 1024;
/// The route a toast about a recording opens.
const ROUTE: &str = "/meetings";
/// Longest analysis result kept.
const MAX_ANALYSIS_BYTES: usize = 4 * 1024 * 1024;
/// Longest transcript the person may save by hand.
const MAX_TRANSCRIPT_BYTES: usize = 16 * 1024 * 1024;
const MAX_TOOL_CHARS: usize = 200;

/// The recorder's failures; `code` is what the UI branches on.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MeetingCode {
    Busy,
    Unknown,
    NoSource,
    MicrophoneUnavailable,
    SystemAudioUnavailable,
    LowDisk,
    NotSignedIn,
    TranscriptionRunning,
    NoAudio,
    FileReadFailed,
    FileWriteFailed,
    InvalidArgument,
}

impl MeetingCode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Busy => "meeting_busy",
            Self::Unknown => "meeting_unknown",
            Self::NoSource => "meeting_no_source",
            Self::MicrophoneUnavailable => "microphone_unavailable",
            Self::SystemAudioUnavailable => "system_audio_unavailable",
            Self::LowDisk => "low_disk",
            Self::NotSignedIn => "not_signed_in",
            Self::TranscriptionRunning => "transcription_running",
            Self::NoAudio => "no_audio",
            Self::FileReadFailed => "file_read_failed",
            Self::FileWriteFailed => "file_write_failed",
            Self::InvalidArgument => "invalid_argument",
        }
    }
}

impl From<MeetingCode> for AppError {
    fn from(code: MeetingCode) -> Self {
        Self::Meeting { code: code.as_str(), message: format!("{code:?}") }
    }
}

fn read_failed(error: &std::io::Error) -> MeetingCode {
    log::warn!("a recording could not be read: {:?}", error.kind());
    MeetingCode::FileReadFailed
}

fn write_failed(error: &std::io::Error) -> MeetingCode {
    log::warn!("a recording could not be written: {:?}", error.kind());
    MeetingCode::FileWriteFailed
}

/// Why the core stopped a recording by itself.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StopReason {
    LowDisk,
    MaxDuration,
    SignedOut,
}

impl StopReason {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::LowDisk => "low_disk",
            Self::MaxDuration => "max_duration",
            Self::SignedOut => "signed_out",
        }
    }
}

// ---------------------------------------------------------------------------
// The wire (`src/platform/meetings.ts`).

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartMeeting {
    pub title: String,
    pub microphone: bool,
    pub microphone_id: Option<String>,
    pub system: bool,
    pub system_id: Option<String>,
    /// Share the recording with the platform once it has a transcript
    /// (the person's default; per recording later).
    #[serde(default)]
    pub share: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptInfo {
    pub status: &'static str,
    pub parts_done: usize,
    pub parts_total: usize,
    pub chars: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_detail: Option<String>,
    pub edited: bool,
    /// A new run stopped part way: the text is still the earlier transcript.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub previous_kept: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MeetingRecording {
    pub id: String,
    pub title: String,
    pub created_at_ms: u64,
    pub duration_seconds: u64,
    pub bytes: u64,
    /// The age sweep deleted the audio; the length and the texts stay.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub audio_removed: bool,
    pub sources: Sources,
    pub state: &'static str,
    pub transcript: TranscriptInfo,
    pub analyses: Vec<SavedAnalysis>,
    pub share: ShareInfo,
}

/// Whether the recording is shared with the platform.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShareInfo {
    pub shared: bool,
    /// The meeting's id on the platform, once the recording has one.
    pub platform_id: Option<String>,
    /// The platform's revision at the last sync; `None` before the first.
    pub revision: Option<u64>,
}

/// The recording as the platform keeps it, with what a sync needs.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MeetingDocumentInfo {
    pub document: document::Document,
    pub shared: bool,
    /// The platform's revision at the last sync; `None` before the first.
    pub revision: Option<u64>,
    /// The recording changed here since the last sync (always before the first).
    pub local_changed: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MeetingLive {
    pub id: String,
    pub state: &'static str,
    pub elapsed_seconds: u64,
    pub microphone_level: Option<f32>,
    pub system_level: Option<f32>,
    pub device_lost: bool,
    pub low_disk: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MeetingChanged {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stop_reason: Option<&'static str>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscribeMeeting {
    pub tool_id: String,
    pub fields: serde_json::Value,
    pub max_part_bytes: u64,
    pub max_part_seconds: u64,
    pub restart: bool,
    /// Transcribe on this PC with dictation's installed model; the audio
    /// then never leaves the PC and `tool_id`/`fields` are not used.
    #[serde(default)]
    pub local: bool,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveAnalysis {
    pub tool_id: String,
    pub tool_name: String,
    pub run_id: Option<String>,
    pub markdown: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportedAudio {
    pub file_name: String,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
}

/// Whether there is a transcript with words in it: the finished one of a
/// run, or the person's.
fn has_transcript(dir: &Path) -> std::io::Result<bool> {
    Ok(storage::read_transcript(dir)?.is_some_and(|text| !text.trim().is_empty()))
}

/// Notes where the transcript came from.
fn set_origin(transcript: &mut storage::TranscriptFile, request: &TranscribeMeeting) {
    transcript.engine = Some(if request.local { "local" } else { "platform" }.into());
    transcript.tool_id = (!request.local).then(|| request.tool_id.clone());
}

/// What the UI sees of a recording.
fn view(dir: &Path, meeting: &MeetingFile) -> MeetingRecording {
    let (bytes, samples) = storage::audio_size(dir);
    let transcript = &meeting.transcript;
    let chars = storage::current_transcript(dir, meeting)
        .ok()
        .flatten()
        .map_or(0, |text| text.chars().count());
    let (parts_done, parts_total) = transcript
        .plan
        .as_ref()
        .map_or((0, 0), |plan| (plan.pieces.iter().filter(|p| p.done).count(), plan.pieces.len()));
    MeetingRecording {
        id: meeting.id.clone(),
        title: meeting.title.clone(),
        created_at_ms: meeting.created_at_ms,
        // A swept recording keeps its length, though its audio is gone.
        duration_seconds: (samples + meeting.audio_removed_samples.unwrap_or(0))
            / u64::from(wav::RATE),
        bytes,
        audio_removed: meeting.audio_removed_samples.is_some(),
        sources: meeting.sources,
        state: meeting.state.as_str(),
        transcript: TranscriptInfo {
            status: transcript.status.as_str(),
            parts_done,
            parts_total,
            chars,
            error_code: transcript.error_code.clone(),
            error_detail: transcript.error_detail.clone(),
            edited: transcript.edited,
            // Only a finished or edited text is in the transcript file while
            // a run is partial.
            previous_kept: transcript.status == TranscriptStatus::Partial
                && has_transcript(dir).unwrap_or(false),
        },
        analyses: meeting.analyses.clone(),
        share: ShareInfo {
            shared: meeting.share.shared,
            platform_id: meeting.share.uuid.clone(),
            revision: meeting.share.revision,
        },
    }
}

// ---------------------------------------------------------------------------
// The state.

struct Active {
    id: String,
    dir: PathBuf,
    control: Arc<Control>,
    thread: Option<JoinHandle<Option<StopReason>>>,
}

struct Inner {
    /// `<local data>/<instance key>/meetings`; `None` before an instance is chosen.
    base: Option<PathBuf>,
    active: Mutex<Option<Active>>,
    live: Arc<Mutex<Option<MeetingLive>>>,
    /// Running transcriptions: recording id → cancel flag.
    jobs: Mutex<HashMap<String, Arc<AtomicBool>>>,
    /// Serializes every read-modify-write of a `meeting.json`.
    files: Mutex<()>,
}

/// Managed state; cheap to clone.
#[derive(Clone)]
pub struct Meetings(Arc<Inner>);

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

fn german(app: &AppHandle) -> bool {
    app.try_state::<AppStore>()
        .and_then(|store| store.account())
        .is_none_or(|account| !account.locale.starts_with("en"))
}

fn changed(app: &AppHandle, id: &str, stop_reason: Option<StopReason>) {
    let payload =
        MeetingChanged { id: id.to_owned(), stop_reason: stop_reason.map(StopReason::as_str) };
    let _ = app.emit_to(tray::MAIN_WINDOW, CHANGED_EVENT, payload);
}

/// Title and body of the toast when the core stopped a recording. Signing
/// out covers a deliberate one and a sign-in the platform rejected.
fn stop_toast(reason: StopReason, german: bool) -> (&'static str, &'static str) {
    match (reason, german) {
        (StopReason::LowDisk, true) => (
            "Aufnahme beendet",
            "Der Speicherplatz wird knapp. Die Aufnahme ist bis hierhin gespeichert.",
        ),
        (StopReason::LowDisk, false) => {
            ("Recording stopped", "Disk space is running low. The recording is saved up to here.")
        }
        (StopReason::MaxDuration, true) => {
            ("Aufnahme beendet", "Die Aufnahme hat die Höchstdauer erreicht und ist gespeichert.")
        }
        (StopReason::MaxDuration, false) => {
            ("Recording stopped", "The recording reached its maximum length and is saved.")
        }
        (StopReason::SignedOut, true) => {
            ("Aufnahme beendet", "Du bist abgemeldet. Die Aufnahme ist bis hierhin gespeichert.")
        }
        (StopReason::SignedOut, false) => {
            ("Recording stopped", "You are signed out. The recording is saved up to here.")
        }
    }
}

fn toast_stopped(app: &AppHandle, reason: StopReason) {
    let (title, body) = stop_toast(reason, german(app));
    let toast = Toast { title: title.into(), body: body.into(), action: Some(ROUTE.into()) };
    if let Err(error) = notify::notify(app, &toast) {
        log::warn!("the recording toast failed: {}", error.code());
    }
}

/// The tray's line and its stop item for the running recording.
fn tray_texts(paused: bool, german: bool) -> (&'static str, &'static str) {
    match (paused, german) {
        (false, true) => ("Aufnahme läuft", "Aufnahme beenden"),
        (true, true) => ("Aufnahme pausiert", "Aufnahme beenden"),
        (false, false) => ("Recording", "Stop Recording"),
        (true, false) => ("Recording paused", "Stop Recording"),
    }
}

/// The tray's „Aufnahme beenden“; off the main thread, as stopping waits for
/// the recording to be closed.
pub fn stop_from_tray(app: &AppHandle) {
    let Some(meetings) = app.try_state::<Meetings>().map(|state| state.inner().clone()) else {
        return;
    };
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || meetings.stop(&app, None));
}

impl Meetings {
    /// `local_data` is the app's local data folder.
    pub fn new(local_data: &Path, instance: Option<&Url>) -> Self {
        Self(Arc::new(Inner {
            base: instance.map(|url| local_data.join(instance_key(url)).join("meetings")),
            active: Mutex::new(None),
            live: Arc::new(Mutex::new(None)),
            jobs: Mutex::new(HashMap::new()),
            files: Mutex::new(()),
        }))
    }

    /// Deletes the audio of recordings older than [`storage::KEEP_AUDIO`],
    /// for every account of the instance; transcripts and analyses stay, and
    /// so does the audio of the running recording and of one that is being
    /// transcribed. Runs on its own thread, so it never waits for a sign-in; at startup and then
    /// daily (`retention.rs`).
    pub fn sweep_old_audio(&self) {
        let meetings = self.clone();
        std::thread::spawn(move || meetings.sweep(now_ms()));
    }

    fn sweep(&self, now_ms: u64) {
        let Some(base) = self.0.base.as_ref() else { return };
        // The sweep rewrites `meeting.json` files.
        let _guard = lock(&self.0.files);
        let busy = |id: &str| self.job_running(id) || self.is_recording(id);
        storage::sweep_audio(base, storage::KEEP_AUDIO, now_ms, &busy);
    }

    /// The signed-in account's folder of recordings.
    pub fn root(&self, store: &AppStore) -> Result<PathBuf, MeetingCode> {
        let base = self.0.base.as_ref().ok_or(MeetingCode::NotSignedIn)?;
        let account = store.account().ok_or(MeetingCode::NotSignedIn)?;
        Ok(base.join(account.key()))
    }

    fn dir(root: &Path, id: &str) -> Result<PathBuf, MeetingCode> {
        if !storage::valid_id(id) {
            return Err(MeetingCode::InvalidArgument);
        }
        let dir = root.join(id);
        if dir.join(storage::MEETING_FILE).is_file() {
            Ok(dir)
        } else {
            Err(MeetingCode::Unknown)
        }
    }

    fn active_id(&self) -> Option<String> {
        lock(&self.0.active).as_ref().map(|active| active.id.clone())
    }

    fn job_running(&self, id: &str) -> bool {
        lock(&self.0.jobs).contains_key(id)
    }

    /// Reads, changes and writes a `meeting.json` under the files lock.
    fn update(
        &self,
        dir: &Path,
        change: impl FnOnce(&mut MeetingFile) -> Result<(), MeetingCode>,
    ) -> Result<MeetingFile, MeetingCode> {
        let _guard = lock(&self.0.files);
        let mut meeting = storage::read_meeting(dir).map_err(|e| read_failed(&e))?;
        change(&mut meeting)?;
        storage::write_meeting(dir, &meeting).map_err(|e| write_failed(&e))?;
        Ok(meeting)
    }

    /// A recording as the UI sees it, after fixing what a crash left behind:
    /// a recording that was running when the app ended is repaired and
    /// `interrupted`; a transcription that was running is `partial` (or
    /// `failed`).
    fn load(&self, dir: &Path) -> Result<MeetingRecording, MeetingCode> {
        let meeting = storage::read_meeting(dir).map_err(|e| read_failed(&e))?;
        let orphaned_recording = matches!(meeting.state, State::Recording | State::Paused)
            && self.active_id().as_deref() != Some(meeting.id.as_str());
        let orphaned_job = meeting.transcript.status == TranscriptStatus::Running
            && !self.job_running(&meeting.id);
        if !orphaned_recording && !orphaned_job {
            return Ok(view(dir, &meeting));
        }
        if orphaned_recording {
            storage::repair_audio(dir);
        }
        let has_text = has_transcript(dir).map_err(|e| read_failed(&e))?;
        let meeting = self.update(dir, |m| {
            if orphaned_recording {
                m.state = State::Interrupted;
            }
            if orphaned_job {
                m.transcript.status =
                    transcribe::end_status(m.transcript.plan.as_ref(), has_text, true, false);
                m.transcript.error_code = Some("interrupted".into());
                m.transcript.error_detail = None;
            }
            Ok(())
        })?;
        Ok(view(dir, &meeting))
    }

    // ---- Recording --------------------------------------------------------

    /// Starts a recording; it is on disk from the first second.
    pub fn start(
        &self,
        app: &AppHandle,
        root: &Path,
        request: &StartMeeting,
    ) -> Result<MeetingRecording, MeetingCode> {
        if !request.microphone && !request.system {
            return Err(MeetingCode::NoSource);
        }
        let mut active = lock(&self.0.active);
        if active.is_some() {
            return Err(MeetingCode::Busy);
        }
        std::fs::create_dir_all(root).map_err(|e| write_failed(&e))?;
        if !recorder::has_room(root, START_FREE_BYTES) {
            return Err(MeetingCode::LowDisk);
        }
        let id = storage::new_id();
        let dir = root.join(&id);
        std::fs::create_dir(&dir).map_err(|e| write_failed(&e))?;
        let sources = Sources { microphone: request.microphone, system: request.system };
        let mut meeting =
            MeetingFile::new(id.clone(), storage::clean_title(&request.title), now_ms(), sources);
        meeting.share.shared = request.share;
        let started = self.start_threads(app, &dir, &id, request, &meeting);
        let (control, thread) = match started {
            Ok(running) => running,
            Err(code) => {
                let _ = std::fs::remove_dir_all(&dir);
                return Err(code);
            }
        };
        *active = Some(Active { id: id.clone(), dir: dir.clone(), control, thread: Some(thread) });
        drop(active);
        self.show_in_tray(app);
        changed(app, &id, None);
        Ok(view(&dir, &meeting))
    }

    fn start_threads(
        &self,
        app: &AppHandle,
        dir: &Path,
        id: &str,
        request: &StartMeeting,
        meeting: &MeetingFile,
    ) -> Result<(Arc<Control>, JoinHandle<Option<StopReason>>), MeetingCode> {
        storage::write_meeting(dir, meeting).map_err(|e| write_failed(&e))?;
        let control = Arc::new(Control::default());
        let mut inputs = Vec::new();
        let wanted = [
            (request.microphone, Kind::Microphone, &request.microphone_id),
            (request.system, Kind::System, &request.system_id),
        ];
        for (on, kind, device) in wanted {
            if !on {
                continue;
            }
            match Source::start(kind, device.clone(), control.stop.clone()) {
                Ok(source) => inputs.push(Input { kind, source }),
                Err(code) => {
                    control.stop.store(true, Ordering::SeqCst);
                    for input in inputs {
                        input.source.join();
                    }
                    return Err(code);
                }
            }
        }
        let parts = match recorder::first_part(dir) {
            Ok(parts) => parts,
            Err(error) => {
                control.stop.store(true, Ordering::SeqCst);
                for input in inputs {
                    input.source.join();
                }
                return Err(write_failed(&error));
            }
        };
        let (app, meetings, id, thread_control, live) =
            (app.clone(), self.clone(), id.to_owned(), control.clone(), self.0.live.clone());
        let thread = std::thread::Builder::new()
            .name("meeting-recorder".into())
            .spawn(move || {
                let reason =
                    recorder::run(app.clone(), id.clone(), parts, inputs, thread_control, live);
                if let Some(reason) = reason {
                    meetings.ended_by_itself(&app, &id, reason);
                }
                reason
            })
            .map_err(|_| {
                control.stop.store(true, Ordering::SeqCst);
                MeetingCode::MicrophoneUnavailable
            })?;
        Ok((control, thread))
    }

    /// Keeps the tray in step: with the window closed, it is where the app
    /// shows that it records.
    fn show_in_tray(&self, app: &AppHandle) {
        let paused = lock(&self.0.active)
            .as_ref()
            .map(|active| active.control.paused.load(Ordering::SeqCst));
        tray::set_recording(app, paused.map(|paused| tray_texts(paused, german(app))));
    }

    /// The recording thread stopped by itself (disk, length).
    fn ended_by_itself(&self, app: &AppHandle, id: &str, reason: StopReason) {
        let taken = {
            let mut active = lock(&self.0.active);
            if active.as_ref().is_some_and(|a| a.id == id) {
                active.take()
            } else {
                None
            }
        };
        if let Some(mut active) = taken {
            // This runs on the thread itself; it is not joined.
            active.thread.take();
            self.finalize(app, &active.dir, id, Some(reason));
        }
    }

    fn finalize(&self, app: &AppHandle, dir: &Path, id: &str, reason: Option<StopReason>) {
        if let Err(code) = self.update(dir, |m| {
            m.state = State::Saved;
            Ok(())
        }) {
            log::warn!("a finished recording could not be marked saved: {}", code.as_str());
        }
        self.show_in_tray(app);
        changed(app, id, reason);
        if let Some(reason) = reason {
            toast_stopped(app, reason);
        }
    }

    pub fn pause(&self, app: &AppHandle, paused: bool) -> Result<(), MeetingCode> {
        let (id, dir) = {
            let active = lock(&self.0.active);
            let active = active.as_ref().ok_or(MeetingCode::Unknown)?;
            active.control.paused.store(paused, Ordering::SeqCst);
            (active.id.clone(), active.dir.clone())
        };
        self.show_in_tray(app);
        self.update(&dir, |m| {
            m.state = if paused { State::Paused } else { State::Recording };
            Ok(())
        })?;
        changed(app, &id, None);
        Ok(())
    }

    /// Ends the running recording; `None` when none runs.
    pub fn stop(&self, app: &AppHandle, reason: Option<StopReason>) -> Option<MeetingRecording> {
        let mut active = lock(&self.0.active).take()?;
        active.control.stop.store(true, Ordering::SeqCst);
        if let Some(thread) = active.thread.take() {
            let _ = thread.join();
        }
        self.finalize(app, &active.dir, &active.id, reason);
        self.load(&active.dir).ok()
    }

    pub fn live(&self) -> Option<MeetingLive> {
        lock(&self.0.live).clone()
    }

    // ---- The list -----------------------------------------------------------

    pub fn list(&self, root: &Path) -> Vec<MeetingRecording> {
        let mut found: Vec<MeetingRecording> = storage::meeting_dirs(root)
            .iter()
            .filter_map(|dir| match self.load(dir) {
                Ok(meeting) => Some(meeting),
                Err(code) => {
                    log::warn!("a recording could not be listed: {}", code.as_str());
                    None
                }
            })
            .collect();
        found.sort_by(|a, b| b.created_at_ms.cmp(&a.created_at_ms));
        found
    }

    pub fn get(&self, root: &Path, id: &str) -> Result<MeetingRecording, MeetingCode> {
        self.load(&Self::dir(root, id)?)
    }

    pub fn rename(
        &self,
        app: &AppHandle,
        root: &Path,
        id: &str,
        title: &str,
    ) -> Result<MeetingRecording, MeetingCode> {
        let dir = Self::dir(root, id)?;
        let title = storage::clean_title(title);
        let meeting = self.update(&dir, |m| {
            m.title = title;
            Ok(())
        })?;
        self.keep_document(&dir);
        changed(app, id, None);
        Ok(view(&dir, &meeting))
    }

    /// Deletes the recording's folder for good (audio parts, transcript,
    /// analyses, meeting document); nothing goes to the Recycle Bin.
    pub fn delete(&self, app: &AppHandle, root: &Path, id: &str) -> Result<(), MeetingCode> {
        let dir = Self::dir(root, id)?;
        if self.active_id().as_deref() == Some(id) {
            return Err(MeetingCode::Busy);
        }
        if self.job_running(id) {
            return Err(MeetingCode::TranscriptionRunning);
        }
        storage::delete_recording(&dir).map_err(|error| {
            log::warn!("a recording could not be deleted: {:?}", error.kind());
            MeetingCode::FileWriteFailed
        })?;
        changed(app, id, None);
        Ok(())
    }

    // ---- The transcript -----------------------------------------------------

    /// Starts or resumes the transcription in the background.
    pub fn transcribe(
        &self,
        app: &AppHandle,
        root: &Path,
        id: &str,
        request: TranscribeMeeting,
    ) -> Result<MeetingRecording, MeetingCode> {
        let dir = Self::dir(root, id)?;
        let valid = (request.local || !request.tool_id.is_empty())
            && request.tool_id.len() <= MAX_TOOL_CHARS
            && request.fields.is_object()
            && request.max_part_bytes > 0
            && request.max_part_seconds > 0;
        if !valid {
            return Err(MeetingCode::InvalidArgument);
        }
        if self.active_id().as_deref() == Some(id) {
            return Err(MeetingCode::Busy);
        }
        let cancel = Arc::new(AtomicBool::new(false));
        {
            let mut jobs = lock(&self.0.jobs);
            if jobs.contains_key(id) {
                return Err(MeetingCode::TranscriptionRunning);
            }
            jobs.insert(id.to_owned(), cancel.clone());
        }
        let prepared = self.prepare_transcription(&dir, &request);
        let meeting = match prepared {
            Ok(meeting) => meeting,
            Err(code) => {
                lock(&self.0.jobs).remove(id);
                return Err(code);
            }
        };
        changed(app, id, None);
        let (app, meetings, id) = (app.clone(), self.clone(), id.to_owned());
        let job_dir = dir.clone();
        tauri::async_runtime::spawn(transcribe::run_job(
            app, meetings, job_dir, id, request, cancel,
        ));
        Ok(view(&dir, &meeting))
    }

    fn prepare_transcription(
        &self,
        dir: &Path,
        request: &TranscribeMeeting,
    ) -> Result<MeetingFile, MeetingCode> {
        let kept = storage::read_meeting(dir).map_err(|e| read_failed(&e))?.transcript.plan;
        let plan =
            transcribe::plan_for(dir, kept.as_ref(), request).map_err(|e| read_failed(&e))?;
        if plan.pieces.is_empty() {
            return Err(MeetingCode::NoAudio);
        }
        let fresh = kept.as_ref() != Some(&plan);
        if fresh {
            match std::fs::remove_dir_all(dir.join(storage::TRANSCRIPT_DIR)) {
                Err(error) if error.kind() != std::io::ErrorKind::NotFound => {
                    return Err(write_failed(&error));
                }
                _ => {}
            }
        }
        std::fs::create_dir_all(dir.join(storage::TRANSCRIPT_DIR)).map_err(|e| write_failed(&e))?;
        // An earlier transcript, corrected or not, stays until the new one is
        // complete (`finish_transcription`); an empty file holds nothing.
        let has_text = has_transcript(dir).map_err(|e| read_failed(&e))?;
        if !has_text {
            match std::fs::remove_file(dir.join(storage::TRANSCRIPT_FILE)) {
                Err(error) if error.kind() != std::io::ErrorKind::NotFound => {
                    return Err(write_failed(&error))
                }
                _ => {}
            }
        }
        self.update(dir, |m| {
            m.transcript.status = TranscriptStatus::Running;
            m.transcript.plan = Some(plan);
            m.transcript.error_code = None;
            m.transcript.error_detail = None;
            // Until then, these describe the text that is there.
            if !has_text {
                m.transcript.edited = false;
                set_origin(&mut m.transcript, request);
            }
            Ok(())
        })
    }

    /// One part of a running transcription is done.
    fn piece_done(
        &self,
        app: &AppHandle,
        dir: &Path,
        id: &str,
        index: usize,
        text: &str,
    ) -> Result<(), MeetingCode> {
        storage::write_atomic(
            &dir.join(storage::TRANSCRIPT_DIR).join(storage::piece_name(index)),
            text.as_bytes(),
        )
        .map_err(|e| write_failed(&e))?;
        self.update(dir, |m| {
            if let Some(piece) =
                m.transcript.plan.as_mut().and_then(|plan| plan.pieces.get_mut(index))
            {
                piece.done = true;
            }
            Ok(())
        })?;
        changed(app, id, None);
        Ok(())
    }

    /// A transcription ended: joins the parts when all are done.
    fn finish_transcription(
        &self,
        app: &AppHandle,
        dir: &Path,
        id: &str,
        request: &TranscribeMeeting,
        failure: Option<&Failure>,
    ) {
        self.save_outcome(dir, request, failure);
        self.keep_document(dir);
        lock(&self.0.jobs).remove(id);
        changed(app, id, None);
    }

    /// The new transcript replaces the earlier one only when every part is done.
    fn save_outcome(&self, dir: &Path, request: &TranscribeMeeting, failure: Option<&Failure>) {
        let result = self.update(dir, |m| {
            let canceled = failure.is_some_and(|f| f.code == "canceled");
            let has_text = has_transcript(dir).map_err(|e| read_failed(&e))?;
            let complete = failure.is_none()
                && m.transcript
                    .plan
                    .as_ref()
                    .is_some_and(|p| !p.pieces.is_empty() && p.pieces.iter().all(|x| x.done));
            if complete {
                let plan = m.transcript.plan.as_ref().ok_or(MeetingCode::FileReadFailed)?;
                let pieces = storage::read_pieces(dir, plan).map_err(|e| read_failed(&e))?;
                storage::write_atomic(
                    &dir.join(storage::TRANSCRIPT_FILE),
                    storage::join_pieces(&pieces).as_bytes(),
                )
                .map_err(|e| write_failed(&e))?;
                m.transcript.edited = false;
                set_origin(&mut m.transcript, request);
            }
            m.transcript.status = transcribe::end_status(
                m.transcript.plan.as_ref(),
                has_text,
                failure.is_some(),
                canceled,
            );
            m.transcript.error_code = failure.map(|f| f.code.clone());
            m.transcript.error_detail = failure.and_then(|f| f.detail.clone());
            Ok(())
        });
        if let Err(code) = result {
            log::warn!("a finished transcription could not be saved: {}", code.as_str());
        }
    }

    pub fn cancel_transcription(&self, id: &str) -> Result<(), MeetingCode> {
        if !storage::valid_id(id) {
            return Err(MeetingCode::InvalidArgument);
        }
        if let Some(cancel) = lock(&self.0.jobs).get(id) {
            cancel.store(true, Ordering::SeqCst);
        }
        Ok(())
    }

    pub fn transcript(root: &Path, id: &str) -> Result<Option<String>, MeetingCode> {
        let dir = Self::dir(root, id)?;
        let meeting = storage::read_meeting(&dir).map_err(|e| read_failed(&e))?;
        storage::current_transcript(&dir, &meeting).map_err(|e| read_failed(&e))
    }

    pub fn set_transcript(
        &self,
        app: &AppHandle,
        root: &Path,
        id: &str,
        text: &str,
    ) -> Result<MeetingRecording, MeetingCode> {
        let dir = Self::dir(root, id)?;
        if text.len() > MAX_TRANSCRIPT_BYTES {
            return Err(MeetingCode::InvalidArgument);
        }
        if self.job_running(id) {
            return Err(MeetingCode::TranscriptionRunning);
        }
        let meeting = self.update(&dir, |m| {
            storage::write_atomic(&dir.join(storage::TRANSCRIPT_FILE), text.as_bytes())
                .map_err(|e| write_failed(&e))?;
            m.transcript.edited = true;
            // The person's text settles whatever an earlier run left open.
            m.transcript.status = TranscriptStatus::Done;
            m.transcript.error_code = None;
            m.transcript.error_detail = None;
            Ok(())
        })?;
        self.keep_document(&dir);
        changed(app, id, None);
        Ok(view(&dir, &meeting))
    }

    // ---- Analyses ---------------------------------------------------------

    pub fn save_analysis(
        &self,
        app: &AppHandle,
        root: &Path,
        id: &str,
        analysis: &SaveAnalysis,
    ) -> Result<SavedAnalysis, MeetingCode> {
        let dir = Self::dir(root, id)?;
        let valid = !analysis.tool_id.is_empty()
            && analysis.tool_id.len() <= MAX_TOOL_CHARS
            && analysis.tool_name.chars().count() <= MAX_TOOL_CHARS
            && analysis.markdown.len() <= MAX_ANALYSIS_BYTES
            && analysis.run_id.as_deref().is_none_or(storage::valid_id);
        if !valid {
            return Err(MeetingCode::InvalidArgument);
        }
        let saved = SavedAnalysis {
            id: storage::new_id(),
            tool_id: analysis.tool_id.clone(),
            tool_name: storage::clean_title(&analysis.tool_name),
            run_id: analysis.run_id.clone(),
            created_at_ms: now_ms(),
        };
        let folder = dir.join(storage::ANALYSES_DIR);
        std::fs::create_dir_all(&folder).map_err(|e| write_failed(&e))?;
        storage::write_atomic(
            &folder.join(format!("{}.md", saved.id)),
            analysis.markdown.as_bytes(),
        )
        .map_err(|e| write_failed(&e))?;
        let entry = saved.clone();
        self.update(&dir, |m| {
            m.analyses.insert(0, entry);
            Ok(())
        })?;
        self.keep_document(&dir);
        changed(app, id, None);
        Ok(saved)
    }

    fn analysis_file(
        root: &Path,
        id: &str,
        analysis_id: &str,
    ) -> Result<(PathBuf, PathBuf), MeetingCode> {
        let dir = Self::dir(root, id)?;
        if !storage::valid_id(analysis_id) {
            return Err(MeetingCode::InvalidArgument);
        }
        let file = dir.join(storage::ANALYSES_DIR).join(format!("{analysis_id}.md"));
        Ok((dir, file))
    }

    pub fn analysis(root: &Path, id: &str, analysis_id: &str) -> Result<String, MeetingCode> {
        let (_, file) = Self::analysis_file(root, id, analysis_id)?;
        std::fs::read_to_string(file).map_err(|error| {
            if error.kind() == std::io::ErrorKind::NotFound {
                MeetingCode::Unknown
            } else {
                read_failed(&error)
            }
        })
    }

    pub fn delete_analysis(
        &self,
        app: &AppHandle,
        root: &Path,
        id: &str,
        analysis_id: &str,
    ) -> Result<(), MeetingCode> {
        let (dir, file) = Self::analysis_file(root, id, analysis_id)?;
        self.update(&dir, |m| {
            m.analyses.retain(|a| a.id != analysis_id);
            Ok(())
        })?;
        match std::fs::remove_file(file) {
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => {
                return Err(write_failed(&error))
            }
            _ => {}
        }
        self.keep_document(&dir);
        changed(app, id, None);
        Ok(())
    }

    // ---- The platform's document ---------------------------

    /// The analyses as the document's notes, newest first.
    fn notes(dir: &Path, meeting: &MeetingFile) -> Vec<document::Note> {
        meeting
            .analyses
            .iter()
            .filter_map(|analysis| {
                let file = dir.join(storage::ANALYSES_DIR).join(format!("{}.md", analysis.id));
                let markdown = std::fs::read_to_string(file).ok()?;
                Some(document::Note {
                    id: analysis.id.clone(),
                    title: analysis.tool_name.clone(),
                    tool_id: analysis.tool_id.clone(),
                    created_at: document::iso(analysis.created_at_ms),
                    markdown,
                })
            })
            .collect()
    }

    /// The recording's document as it stands now, built from what is kept.
    fn local_document(dir: &Path, meeting: &MeetingFile, uuid: &str) -> document::Document {
        let transcript = storage::current_transcript(dir, meeting).ok().flatten();
        let (_, samples) = storage::audio_size(dir);
        let transcript_file = &meeting.transcript;
        let engine = if transcript_file.edited && transcript_file.engine.is_none() {
            "manual"
        } else {
            transcript_file.engine.as_deref().unwrap_or("platform")
        };
        let length = samples + meeting.audio_removed_samples.unwrap_or(0);
        #[allow(clippy::cast_precision_loss)]
        let duration = (length > 0).then(|| length as f64 / f64::from(wav::RATE));
        let local = document::Local {
            uuid,
            revision: meeting.share.revision.unwrap_or(1),
            title: &meeting.title,
            created_at_ms: meeting.created_at_ms,
            duration_seconds: duration,
            engine,
            tool_id: transcript_file.tool_id.as_deref().unwrap_or_default(),
            model: "",
            has_audio: samples > 0,
            transcript: transcript.as_deref(),
            notes: Self::notes(dir, meeting),
        };
        document::build(&local, document::read(dir).as_ref())
    }

    /// Writes `recording.meeting.json` anew (giving the recording its
    /// platform id the first time) and answers it with the kept state.
    fn refresh_document(
        &self,
        dir: &Path,
    ) -> Result<(MeetingFile, document::Document), MeetingCode> {
        let _guard = lock(&self.0.files);
        let mut meeting = storage::read_meeting(dir).map_err(|e| read_failed(&e))?;
        if meeting.share.uuid.is_none() {
            meeting.share.uuid = Some(document::new_uuid());
            storage::write_meeting(dir, &meeting).map_err(|e| write_failed(&e))?;
        }
        let uuid = meeting.share.uuid.clone().unwrap_or_default();
        let built = Self::local_document(dir, &meeting, &uuid);
        document::write(dir, &built).map_err(|e| write_failed(&e))?;
        Ok((meeting, built))
    }

    /// Best effort after a change; a failure is logged, the change stands.
    fn keep_document(&self, dir: &Path) {
        if let Err(code) = self.refresh_document(dir) {
            log::warn!("a recording's meeting document could not be written: {}", code.as_str());
        }
    }

    /// The recording's document for a sync, with its sync state.
    pub fn document(&self, root: &Path, id: &str) -> Result<MeetingDocumentInfo, MeetingCode> {
        let dir = Self::dir(root, id)?;
        let (meeting, built) = self.refresh_document(&dir)?;
        let local_changed =
            meeting.share.synced.as_deref() != Some(document::content_hash(&built).as_str());
        Ok(MeetingDocumentInfo {
            document: built,
            shared: meeting.share.shared,
            revision: meeting.share.revision,
            local_changed,
        })
    }

    /// Shares the recording with the platform, or stops sharing it (the
    /// platform's copy stays there until it is deleted).
    pub fn set_shared(
        &self,
        app: &AppHandle,
        root: &Path,
        id: &str,
        shared: bool,
    ) -> Result<MeetingRecording, MeetingCode> {
        let dir = Self::dir(root, id)?;
        let meeting = self.update(&dir, |m| {
            m.share.shared = shared;
            Ok(())
        })?;
        changed(app, id, None);
        Ok(view(&dir, &meeting))
    }

    /// The platform took the recording's document at `revision`.
    pub fn synced(
        &self,
        app: &AppHandle,
        root: &Path,
        id: &str,
        revision: u64,
    ) -> Result<MeetingRecording, MeetingCode> {
        let dir = Self::dir(root, id)?;
        let meeting = self.synced_in(&dir, revision)?;
        changed(app, id, None);
        Ok(view(&dir, &meeting))
    }

    fn synced_in(&self, dir: &Path, revision: u64) -> Result<MeetingFile, MeetingCode> {
        self.update(dir, |m| {
            m.share.revision = Some(revision);
            let uuid = m.share.uuid.clone().ok_or(MeetingCode::InvalidArgument)?;
            let built = Self::local_document(dir, m, &uuid);
            m.share.synced = Some(document::content_hash(&built));
            document::write(dir, &built).map_err(|e| write_failed(&e))
        })
    }

    /// When the platform's copy holds what this recording holds (same
    /// [`document::content_hash`]), records its revision as synced and
    /// answers the recording; `None` when they differ. A newer revision
    /// with the same content is no conflict: the platform may have taken a
    /// write whose answer got lost, or bumped the revision by itself.
    pub fn settle(
        &self,
        app: &AppHandle,
        root: &Path,
        id: &str,
        incoming: &document::Document,
    ) -> Result<Option<MeetingRecording>, MeetingCode> {
        let dir = Self::dir(root, id)?;
        let Some(meeting) = self.settle_in(&dir, incoming)? else { return Ok(None) };
        changed(app, id, None);
        Ok(Some(view(&dir, &meeting)))
    }

    fn settle_in(
        &self,
        dir: &Path,
        incoming: &document::Document,
    ) -> Result<Option<MeetingFile>, MeetingCode> {
        let (meeting, built) = self.refresh_document(dir)?;
        if incoming.header.revision == 0
            || meeting.share.uuid.as_deref() != Some(incoming.header.id.as_str())
        {
            return Err(MeetingCode::InvalidArgument);
        }
        if document::content_hash(incoming) != document::content_hash(&built) {
            return Ok(None);
        }
        self.synced_in(dir, incoming.header.revision).map(Some)
    }

    /// Takes the platform's copy: its title, transcript and notes replace
    /// what is kept here, its speakers and turns are kept in the document.
    pub fn apply(
        &self,
        app: &AppHandle,
        root: &Path,
        id: &str,
        incoming: &document::Document,
    ) -> Result<MeetingRecording, MeetingCode> {
        let dir = Self::dir(root, id)?;
        if self.active_id().as_deref() == Some(id) {
            return Err(MeetingCode::Busy);
        }
        if self.job_running(id) {
            return Err(MeetingCode::TranscriptionRunning);
        }
        let meeting = self.apply_in(&dir, incoming)?;
        changed(app, id, None);
        Ok(view(&dir, &meeting))
    }

    fn apply_in(
        &self,
        dir: &Path,
        incoming: &document::Document,
    ) -> Result<MeetingFile, MeetingCode> {
        let valid = incoming.readable()
            && incoming.header.revision > 0
            && incoming.notes.iter().all(|n| n.markdown.len() <= MAX_ANALYSIS_BYTES)
            && incoming.plain_text().len() <= MAX_TRANSCRIPT_BYTES;
        if !valid {
            return Err(MeetingCode::InvalidArgument);
        }
        self.update(dir, |m| {
            if m.share.uuid.as_deref() != Some(incoming.header.id.as_str()) {
                return Err(MeetingCode::InvalidArgument);
            }
            let text = incoming.plain_text();
            storage::write_atomic(&dir.join(storage::TRANSCRIPT_FILE), text.as_bytes())
                .map_err(|e| write_failed(&e))?;
            m.title = storage::clean_title(&incoming.header.title);
            if !text.is_empty() {
                m.transcript.status = TranscriptStatus::Done;
                m.transcript.error_code = None;
                m.transcript.error_detail = None;
            }
            m.transcript.edited = true;
            m.analyses = Self::apply_notes(dir, &m.analyses, &incoming.notes)?;
            let mut kept = incoming.clone();
            let (_, samples) = storage::audio_size(dir);
            kept.header.audio.kept_on = if samples > 0 { "desktop" } else { "none" }.into();
            document::write(dir, &kept).map_err(|e| write_failed(&e))?;
            m.share.revision = Some(incoming.header.revision);
            let built = Self::local_document(dir, m, &incoming.header.id);
            m.share.synced = Some(document::content_hash(&built));
            document::write(dir, &built).map_err(|e| write_failed(&e))
        })
    }

    /// The platform's notes as the analyses kept here: a note with a known
    /// id keeps its creation time, analyses without a note are removed.
    fn apply_notes(
        dir: &Path,
        kept: &[SavedAnalysis],
        notes: &[document::Note],
    ) -> Result<Vec<SavedAnalysis>, MeetingCode> {
        let folder = dir.join(storage::ANALYSES_DIR);
        std::fs::create_dir_all(&folder).map_err(|e| write_failed(&e))?;
        let mut analyses = Vec::new();
        for note in notes {
            let id = if storage::valid_id(&note.id) { note.id.clone() } else { storage::new_id() };
            let previous = kept.iter().find(|a| a.id == id);
            storage::write_atomic(&folder.join(format!("{id}.md")), note.markdown.as_bytes())
                .map_err(|e| write_failed(&e))?;
            analyses.push(SavedAnalysis {
                id,
                tool_id: note.tool_id.chars().take(MAX_TOOL_CHARS).collect(),
                tool_name: storage::clean_title(&note.title),
                run_id: previous.and_then(|a| a.run_id.clone()),
                created_at_ms: previous.map_or_else(now_ms, |a| a.created_at_ms),
            });
        }
        for gone in kept.iter().filter(|a| !analyses.iter().any(|n| n.id == a.id)) {
            match std::fs::remove_file(folder.join(format!("{}.md", gone.id))) {
                Err(error) if error.kind() != std::io::ErrorKind::NotFound => {
                    return Err(write_failed(&error));
                }
                _ => {}
            }
        }
        Ok(analyses)
    }

    /// The platform no longer has the meeting: the recording stays here,
    /// unshared, and would be shared as new.
    pub fn unlink(
        &self,
        app: &AppHandle,
        root: &Path,
        id: &str,
    ) -> Result<MeetingRecording, MeetingCode> {
        let dir = Self::dir(root, id)?;
        let meeting = self.update(&dir, |m| {
            m.share.shared = false;
            m.share.revision = None;
            m.share.synced = None;
            Ok(())
        })?;
        changed(app, id, None);
        Ok(view(&dir, &meeting))
    }

    // ---- Files ------------------------------------------------------------

    /// The recording's folder, for export and Explorer.
    pub fn folder(root: &Path, id: &str) -> Result<PathBuf, MeetingCode> {
        Self::dir(root, id)
    }

    /// Whether the recording is being recorded right now.
    pub fn is_recording(&self, id: &str) -> bool {
        self.active_id().as_deref() == Some(id)
    }

    /// Sign-out and app exit: the running recording is stopped and saved,
    /// running transcriptions are told to stop.
    pub fn shutdown(&self, app: &AppHandle, reason: Option<StopReason>) {
        for cancel in lock(&self.0.jobs).values() {
            cancel.store(true, Ordering::SeqCst);
        }
        let _ = self.stop(app, reason);
    }
}

/// Writes the whole recording as one WAV file at `target` (a new file; a
/// name that exists gets a number). Answers the file's name; `NoAudio` when
/// there is none, never an empty file.
pub fn export_audio(dir: &Path, target: &Path) -> Result<String, MeetingCode> {
    let parts = storage::audio_parts(dir);
    if parts.is_empty() {
        return Err(MeetingCode::NoAudio);
    }
    let timeline = wav::Timeline::open(parts).map_err(|e| read_failed(&e))?;
    let (file, written) =
        crate::files::create_new_numbered(target).map_err(|e| write_failed(&e))?;
    let mut out = std::io::BufWriter::with_capacity(1 << 20, file);
    if let Err(error) = timeline.write_wav(&mut out) {
        drop(out);
        let _ = std::fs::remove_file(&written);
        return Err(write_failed(&error));
    }
    Ok(written.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::folders::tests::TempDir;

    fn meetings_in(dir: &TempDir) -> (Meetings, PathBuf) {
        let url = Url::parse("https://kit.example.org/").unwrap_or_else(|_| unreachable!());
        let meetings = Meetings::new(dir.0.as_path(), Some(&url));
        let root = dir.0.as_path().join("root");
        std::fs::create_dir_all(&root).unwrap_or_default();
        (meetings, root)
    }

    fn saved_meeting(root: &Path, id: &str, state: State) -> PathBuf {
        let dir = root.join(id);
        std::fs::create_dir_all(&dir).unwrap_or_default();
        let mut meeting = MeetingFile::new(
            id.into(),
            "Team".into(),
            1,
            Sources { microphone: true, system: true },
        );
        meeting.state = state;
        storage::write_meeting(&dir, &meeting).unwrap_or_default();
        dir
    }

    #[test]
    fn a_recording_cut_off_by_a_crash_is_repaired_and_interrupted() {
        let temp = TempDir::new();
        let (meetings, root) = meetings_in(&temp);
        let dir = saved_meeting(&root, "crashed", State::Recording);
        let mut bytes = wav::header(0).to_vec();
        bytes.extend_from_slice(&vec![0_u8; 32_000 * 3]);
        std::fs::write(dir.join(storage::audio_name(1)), bytes).unwrap_or_default();

        let listed = meetings.list(&root);
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].state, "interrupted");
        assert_eq!(listed[0].duration_seconds, 3);
        let header = std::fs::read(dir.join(storage::audio_name(1))).unwrap_or_default();
        assert_eq!(u32::from_le_bytes([header[40], header[41], header[42], header[43]]), 96_000);
    }

    #[test]
    fn only_the_running_recording_is_spared_from_the_age_sweep() {
        let temp = TempDir::new();
        let (meetings, _) = meetings_in(&temp);
        let account = meetings.0.base.clone().unwrap_or_default().join("account");
        let audio = |dir: &Path| {
            std::fs::write(dir.join(storage::audio_name(1)), wav::encode(&[1])).unwrap_or_default();
        };
        let running = saved_meeting(&account, "running", State::Paused);
        let crashed = saved_meeting(&account, "crashed", State::Recording);
        audio(&running);
        audio(&crashed);
        *lock(&meetings.0.active) = Some(Active {
            id: "running".into(),
            dir: running.clone(),
            control: Arc::default(),
            thread: None,
        });

        meetings.sweep(40 * 24 * 3600 * 1000);

        assert_eq!(storage::audio_parts(&running).len(), 1);
        assert!(storage::audio_parts(&crashed).is_empty());
    }

    #[test]
    fn a_swept_recording_says_so_and_exports_nothing() {
        let temp = TempDir::new();
        let (meetings, _) = meetings_in(&temp);
        let account = meetings.0.base.clone().unwrap_or_default().join("account");
        let dir = saved_meeting(&account, "old", State::Saved);
        std::fs::write(dir.join(storage::audio_name(1)), wav::encode(&vec![0; 32_000]))
            .unwrap_or_default();

        meetings.sweep(40 * 24 * 3600 * 1000);

        let listed = meetings.get(&account, "old").unwrap_or_else(|_| unreachable!());
        assert!(listed.audio_removed);
        assert_eq!(listed.duration_seconds, 2);
        let target = temp.0.as_path().join("Team.wav");
        assert_eq!(export_audio(&dir, &target).err(), Some(MeetingCode::NoAudio));
        assert!(!target.exists());
    }

    #[test]
    fn a_transcription_cut_off_by_a_crash_is_partial() {
        let temp = TempDir::new();
        let (meetings, root) = meetings_in(&temp);
        let dir = saved_meeting(&root, "halfway", State::Saved);
        std::fs::create_dir_all(dir.join(storage::TRANSCRIPT_DIR)).unwrap_or_default();
        std::fs::write(
            dir.join(storage::TRANSCRIPT_DIR).join(storage::piece_name(0)),
            "Erster Teil.",
        )
        .unwrap_or_default();
        let _ = meetings.update(&dir, |m| {
            m.transcript.status = TranscriptStatus::Running;
            m.transcript.plan = Some(storage::Plan {
                max_samples: 10,
                total_samples: 20,
                pieces: vec![
                    storage::Piece { start: 0, end: 10, done: true },
                    storage::Piece { start: 10, end: 20, done: false },
                ],
            });
            Ok(())
        });
        let meeting = meetings.get(&root, "halfway").unwrap_or_else(|_| unreachable!());
        assert_eq!(meeting.transcript.status, "partial");
        assert_eq!((meeting.transcript.parts_done, meeting.transcript.parts_total), (1, 2));
        assert_eq!(meeting.transcript.error_code.as_deref(), Some("interrupted"));
        assert_eq!(
            Meetings::transcript(&root, "halfway").ok().flatten().as_deref(),
            Some("Erster Teil.")
        );
    }

    #[test]
    fn every_stop_by_itself_is_told_also_a_sign_out() {
        for reason in [StopReason::LowDisk, StopReason::MaxDuration, StopReason::SignedOut] {
            for german in [true, false] {
                let (title, body) = stop_toast(reason, german);
                assert!(!title.is_empty() && !body.is_empty(), "{reason:?}");
            }
        }
        assert!(stop_toast(StopReason::SignedOut, true).1.contains("abgemeldet"));
    }

    #[test]
    fn ids_from_the_web_view_never_leave_the_folder() {
        let temp = TempDir::new();
        let (meetings, root) = meetings_in(&temp);
        for id in ["..", "../x", "a/b", ""] {
            assert_eq!(meetings.get(&root, id).err(), Some(MeetingCode::InvalidArgument));
        }
        assert_eq!(meetings.get(&root, "missing").err(), Some(MeetingCode::Unknown));
        saved_meeting(&root, "here", State::Saved);
        assert_eq!(
            Meetings::analysis_file(&root, "here", "../meeting").err(),
            Some(MeetingCode::InvalidArgument)
        );
    }

    fn with_transcript(root: &Path, id: &str, text: &str) -> PathBuf {
        let dir = saved_meeting(root, id, State::Saved);
        std::fs::write(dir.join(storage::TRANSCRIPT_FILE), text).unwrap_or_default();
        let mut meeting = storage::read_meeting(&dir).unwrap_or_else(|_| unreachable!());
        meeting.transcript.status = TranscriptStatus::Done;
        meeting.transcript.engine = Some("local".into());
        storage::write_meeting(&dir, &meeting).unwrap_or_default();
        dir
    }

    #[test]
    fn a_new_run_keeps_the_corrected_transcript_until_it_is_complete() {
        let temp = TempDir::new();
        let (meetings, root) = meetings_in(&temp);
        let dir = with_transcript(&root, "again", "Von Hand korrigiert.");
        std::fs::write(dir.join(storage::audio_name(1)), wav::encode(&vec![0; 16_000]))
            .unwrap_or_default();
        let _ = meetings.update(&dir, |m| {
            m.transcript.edited = true;
            Ok(())
        });
        let request = TranscribeMeeting {
            tool_id: "t".into(),
            fields: serde_json::json!({}),
            max_part_bytes: 1_000_000,
            max_part_seconds: 600,
            restart: true,
            local: false,
        };
        let text = || Meetings::transcript(&root, "again").ok().flatten().unwrap_or_default();
        let state = || storage::read_meeting(&dir).unwrap_or_else(|_| unreachable!()).transcript;

        meetings.prepare_transcription(&dir, &request).unwrap_or_else(|_| unreachable!());
        assert_eq!(text(), "Von Hand korrigiert.");
        let offline = Failure { code: "network_error".into(), detail: None, retry: true };
        meetings.save_outcome(&dir, &request, Some(&offline));
        assert_eq!(text(), "Von Hand korrigiert.");
        let shown = || meetings.get(&root, "again").unwrap_or_else(|_| unreachable!()).transcript;
        assert!(!shown().previous_kept, "the whole text is the earlier one");
        assert_eq!(state().status, TranscriptStatus::Done);
        assert!(state().edited);
        assert_eq!(state().engine.as_deref(), Some("local"));
        assert_eq!(state().error_code.as_deref(), Some("network_error"));

        // A run that stops part way says that the text is still the earlier one.
        meetings.prepare_transcription(&dir, &request).unwrap_or_else(|_| unreachable!());
        let _ = meetings.update(&dir, |m| {
            let plan = m.transcript.plan.as_mut().ok_or(MeetingCode::FileReadFailed)?;
            plan.pieces.push(storage::Piece { start: 0, end: 1, done: false });
            plan.pieces[0].done = true;
            Ok(())
        });
        meetings.save_outcome(&dir, &request, Some(&offline));
        assert_eq!(shown().status, "partial");
        assert!(shown().previous_kept);
        assert_eq!(text(), "Von Hand korrigiert.");

        // A run that finishes every part replaces it.
        meetings.prepare_transcription(&dir, &request).unwrap_or_else(|_| unreachable!());
        std::fs::write(
            dir.join(storage::TRANSCRIPT_DIR).join(storage::piece_name(0)),
            "Neu verschriftlicht.",
        )
        .unwrap_or_default();
        let _ = meetings.update(&dir, |m| {
            for piece in m.transcript.plan.iter_mut().flat_map(|p| p.pieces.iter_mut()) {
                piece.done = true;
            }
            Ok(())
        });
        meetings.save_outcome(&dir, &request, None);
        assert_eq!(text(), "Neu verschriftlicht.");
        assert!(!state().edited);
        assert_eq!(state().engine.as_deref(), Some("platform"));
    }

    #[test]
    fn a_recording_keeps_its_meeting_document_and_knows_when_it_changed() {
        let temp = TempDir::new();
        let (meetings, root) = meetings_in(&temp);
        let dir = with_transcript(&root, "doc", "Hallo.\n\nLos geht's.");

        let first = meetings.document(&root, "doc").unwrap_or_else(|_| unreachable!());
        assert!(first.local_changed);
        assert_eq!(first.revision, None);
        assert_eq!(first.document.header.title, "Team");
        assert_eq!(first.document.header.transcription.engine, "local");
        assert_eq!(first.document.transcript.turns.len(), 2);
        assert!(dir.join(document::DOCUMENT_FILE).is_file());
        let uuid = first.document.header.id.clone();

        meetings.synced_in(&dir, 1).unwrap_or_else(|_| unreachable!());
        let after = meetings.document(&root, "doc").unwrap_or_else(|_| unreachable!());
        assert!(!after.local_changed);
        assert_eq!((after.revision, after.document.header.id.as_str()), (Some(1), uuid.as_str()));

        std::fs::write(dir.join(storage::TRANSCRIPT_FILE), "Hallo.\n\nWir fangen an.")
            .unwrap_or_default();
        assert!(meetings.document(&root, "doc").unwrap_or_else(|_| unreachable!()).local_changed);
    }

    #[test]
    fn the_platform_copy_replaces_transcript_and_analyses_and_keeps_speakers() {
        let temp = TempDir::new();
        let (meetings, root) = meetings_in(&temp);
        let dir = with_transcript(&root, "pull", "Hallo.");
        let analyses = dir.join(storage::ANALYSES_DIR);
        std::fs::create_dir_all(&analyses).unwrap_or_default();
        std::fs::write(analyses.join("old.md"), "# Alt").unwrap_or_default();
        let _ = meetings.update(&dir, |m| {
            m.analyses.push(SavedAnalysis {
                id: "old".into(),
                tool_id: "summary-v1".into(),
                tool_name: "Zusammenfassung".into(),
                run_id: None,
                created_at_ms: 1,
            });
            Ok(())
        });
        let mut incoming =
            meetings.document(&root, "pull").unwrap_or_else(|_| unreachable!()).document;
        incoming.header.revision = 4;
        incoming.header.title = "Vom Web".into();
        incoming.speakers = vec![document::Speaker { id: "s1".into(), label: "Anna".into() }];
        incoming.transcript.turns = vec![document::Turn {
            id: "t1".into(),
            speaker: Some("s1".into()),
            text: "Hallo zusammen.".into(),
            ..document::Turn::default()
        }];
        incoming.notes = vec![document::Note {
            id: "n1".into(),
            title: "Protokoll".into(),
            tool_id: "meeting-audio-v1".into(),
            created_at: "2026-12-17T10:00:00+00:00".into(),
            markdown: "# Protokoll".into(),
        }];

        let meeting = meetings.apply_in(&dir, &incoming).unwrap_or_else(|_| unreachable!());
        assert_eq!(meeting.title, "Vom Web");
        assert_eq!(meeting.share.revision, Some(4));
        assert_eq!(
            Meetings::transcript(&root, "pull").ok().flatten().as_deref(),
            Some("Hallo zusammen.")
        );
        assert_eq!(meeting.analyses.len(), 1);
        assert_eq!(meeting.analyses[0].id, "n1");
        assert!(!analyses.join("old.md").exists());
        let kept = meetings.document(&root, "pull").unwrap_or_else(|_| unreachable!());
        assert!(!kept.local_changed);
        assert_eq!(kept.document.transcript.turns[0].speaker.as_deref(), Some("s1"));
        assert_eq!(kept.document.speakers.len(), 1);

        let mut foreign = incoming.clone();
        foreign.header.id = "someone-else".into();
        assert_eq!(meetings.apply_in(&dir, &foreign).err(), Some(MeetingCode::InvalidArgument));
    }

    #[test]
    fn a_newer_platform_copy_with_the_same_content_is_no_conflict() {
        let temp = TempDir::new();
        let (meetings, root) = meetings_in(&temp);
        let dir = with_transcript(&root, "same", "Hallo.\n\nLos geht's.");
        let local = meetings.document(&root, "same").unwrap_or_else(|_| unreachable!());
        assert!(local.local_changed);

        // The platform took this PC's write at revision 3, but the answer got lost.
        let mut incoming = local.document.clone();
        incoming.header.revision = 3;
        incoming.header.updated_at = "2026-12-20T09:00:00+00:00".into();
        let settled = meetings.settle_in(&dir, &incoming).unwrap_or_else(|_| unreachable!());
        assert_eq!(settled.and_then(|m| m.share.revision), Some(3));
        let after = meetings.document(&root, "same").unwrap_or_else(|_| unreachable!());
        assert!(!after.local_changed);
        assert_eq!(after.revision, Some(3));

        // Different content stays a conflict for the person; nothing is recorded.
        incoming.header.revision = 4;
        incoming.header.title = "Vom Web".into();
        assert!(meetings.settle_in(&dir, &incoming).unwrap_or_else(|_| unreachable!()).is_none());
        assert_eq!(
            meetings.document(&root, "same").unwrap_or_else(|_| unreachable!()).revision,
            Some(3)
        );

        let mut foreign = incoming.clone();
        foreign.header.id = "someone-else".into();
        assert_eq!(meetings.settle_in(&dir, &foreign).err(), Some(MeetingCode::InvalidArgument));
    }

    #[test]
    fn the_whole_recording_exports_as_one_new_file() {
        let temp = TempDir::new();
        let (_, root) = meetings_in(&temp);
        let dir = saved_meeting(&root, "exp", State::Saved);
        std::fs::write(dir.join(storage::audio_name(1)), wav::encode(&[1, 2])).unwrap_or_default();
        std::fs::write(dir.join(storage::audio_name(2)), wav::encode(&[3])).unwrap_or_default();
        let target = temp.0.as_path().join("Team.wav");
        assert_eq!(export_audio(&dir, &target).ok().as_deref(), Some("Team.wav"));
        assert_eq!(std::fs::read(&target).unwrap_or_default(), wav::encode(&[1, 2, 3]));
        assert_eq!(export_audio(&dir, &target).ok().as_deref(), Some("Team (2).wav"));
    }
}
