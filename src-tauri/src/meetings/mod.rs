//! The meeting recorder (contract 1.4.0, docs/architecture.md#meeting-recorder).
//!
//! Records the microphone and, if the person wants, the PC's own sound
//! (WASAPI loopback), mixes both to 16 kHz mono and writes them to disk as
//! they arrive (`recorder.rs`, `wav.rs`), so a crash loses seconds at most.
//! Recordings are kept per instance and account (`storage.rs`) and are not
//! wiped on sign-out; only the person deletes one, to the Recycle Bin.
//!
//! Transcription goes through the platform part by part (`transcribe.rs`);
//! the core uploads the audio itself, so it never enters the web view. The
//! transcript (text) and the analyses' results are handed to and from the
//! UI by command. Events carry only ids, levels and states.

pub mod capture;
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
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MeetingRecording {
    pub id: String,
    pub title: String,
    pub created_at_ms: u64,
    pub duration_seconds: u64,
    pub bytes: u64,
    pub sources: Sources,
    pub state: &'static str,
    pub transcript: TranscriptInfo,
    pub analyses: Vec<SavedAnalysis>,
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
        duration_seconds: samples / u64::from(wav::RATE),
        bytes,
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
        },
        analyses: meeting.analyses.clone(),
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
    /// Serialises every read-modify-write of a `meeting.json`.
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

fn toast_stopped(app: &AppHandle, reason: StopReason) {
    let (title, body) = match (reason, german(app)) {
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
        (StopReason::SignedOut, _) => return,
    };
    let toast = Toast { title: title.into(), body: body.into(), action: Some(ROUTE.into()) };
    if let Err(error) = notify::notify(app, &toast) {
        log::warn!("the recording toast failed: {}", error.code());
    }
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
        let meeting = self.update(dir, |m| {
            if orphaned_recording {
                m.state = State::Interrupted;
            }
            if orphaned_job {
                m.transcript.status =
                    transcribe::end_status(m.transcript.plan.as_ref(), true, false);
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
        let meeting =
            MeetingFile::new(id.clone(), storage::clean_title(&request.title), now_ms(), sources);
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
        changed(app, id, None);
        Ok(view(&dir, &meeting))
    }

    /// Moves the recording's folder to the Recycle Bin.
    pub fn delete(&self, app: &AppHandle, root: &Path, id: &str) -> Result<(), MeetingCode> {
        let dir = Self::dir(root, id)?;
        if self.active_id().as_deref() == Some(id) {
            return Err(MeetingCode::Busy);
        }
        if self.job_running(id) {
            return Err(MeetingCode::TranscriptionRunning);
        }
        trash::delete(&dir).map_err(|error| {
            log::warn!("a recording could not be moved to the Recycle Bin: {error}");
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
        let valid = !request.tool_id.is_empty()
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
        match std::fs::remove_file(dir.join(storage::TRANSCRIPT_FILE)) {
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => {
                return Err(write_failed(&error))
            }
            _ => {}
        }
        self.update(dir, |m| {
            m.transcript.status = TranscriptStatus::Running;
            m.transcript.plan = Some(plan);
            m.transcript.error_code = None;
            m.transcript.error_detail = None;
            m.transcript.edited = false;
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
        failure: Option<&Failure>,
    ) {
        let result = self.update(dir, |m| {
            let cancelled = failure.is_some_and(|f| f.code == "cancelled");
            let status =
                transcribe::end_status(m.transcript.plan.as_ref(), failure.is_some(), cancelled);
            if status == TranscriptStatus::Done {
                let plan = m.transcript.plan.as_ref().ok_or(MeetingCode::FileReadFailed)?;
                let pieces = storage::read_pieces(dir, plan).map_err(|e| read_failed(&e))?;
                storage::write_atomic(
                    &dir.join(storage::TRANSCRIPT_FILE),
                    storage::join_pieces(&pieces).as_bytes(),
                )
                .map_err(|e| write_failed(&e))?;
            }
            m.transcript.status = status;
            m.transcript.error_code = failure.map(|f| f.code.clone());
            m.transcript.error_detail = failure.and_then(|f| f.detail.clone());
            Ok(())
        });
        if let Err(code) = result {
            log::warn!("a finished transcription could not be saved: {}", code.as_str());
        }
        lock(&self.0.jobs).remove(id);
        changed(app, id, None);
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
            if m.transcript.status != TranscriptStatus::Done {
                m.transcript.status = TranscriptStatus::Done;
                m.transcript.error_code = None;
                m.transcript.error_detail = None;
            }
            Ok(())
        })?;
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
        changed(app, id, None);
        Ok(())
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
/// name that exists gets a number). Answers the file's name.
pub fn export_audio(dir: &Path, target: &Path) -> Result<String, MeetingCode> {
    let timeline = wav::Timeline::open(storage::audio_parts(dir)).map_err(|e| read_failed(&e))?;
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
