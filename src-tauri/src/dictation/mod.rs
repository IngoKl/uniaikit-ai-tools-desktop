//! Push-to-talk dictation (docs/architecture.md#dictation): hold the bound button, speak,
//! let go; the speech is recognized on this PC and the text is pasted where
//! the cursor was.
//!
//! | Module      | Holds                                                                  |
//! | ----------- | ---------------------------------------------------------------------- |
//! | `binding`   | The button model, combo rules, hold/toggle logic                       |
//! | `hotkey`    | Watching the button: global shortcut (press/release) or polling        |
//! | `capture`   | The microphone (`cpal`), 16 kHz mono in memory                         |
//! | `audio`     | Downmix, level, normalization, speech spans, chunking, WAV             |
//! | `engine`    | `SpeechEngine`, the worker thread (load on demand, unload when idle)   |
//! | `sherpa`    | Parakeet TDT and silero VAD through `sherpa-onnx`                      |
//! | `catalog`   | The platform's `DictationConfig` (fetched by the core), allowed models |
//! | `models`    | Installed models: download, verify, unpack, delete                     |
//! | `download`  | The dedicated model downloader (https, host rules, no credentials)     |
//! | `archive`   | SHA-256, safe `.tar.bz2` unpacking, model file check                   |
//! | `pipeline`  | Lokal / Server / Automatisch, the platform seams                       |
//! | `runs`      | The platform's runs: recognition and cleanup (`createRun` + events)    |
//! | `paste`     | Clipboard + Ctrl+V into the window of the press                        |
//! | `overlay`   | The „Hört zu …“ pill window                                            |
//! | `settings`  | The person's settings in the local store                               |
//!
//! Audio and transcripts never reach a log or the disk. The only text that
//! leaves this module is the pasted dictation (and, when the person chose
//! the platform, the run's upload).

pub mod archive;
pub mod audio;
pub mod binding;
pub mod capture;
pub mod catalog;
pub mod download;
pub mod engine;
pub mod hotkey;
pub mod models;
pub mod overlay;
pub mod paste;
pub mod pipeline;
pub mod runs;
pub mod settings;
pub mod sherpa;

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use crate::error::AppError;
use crate::instance::Session as InstanceSession;
use crate::notify::{self, Toast};
use crate::poller::{self, PollError};
use crate::store::AppStore;
use crate::tray;
use audio::SpeechDetector;
use binding::{Action, PressLogic, Trigger, MIN_HOLD};
use capture::{Microphone, Recording};
use catalog::{CatalogModel, DictationConfig};
use engine::{Benchmark, EngineWorker, SpeechEngine};
use hotkey::{Hotkeys, Refused};
use models::{ModelManager, ModelState, ModelStatus};
use overlay::OverlayState;
use paste::PasteOutcome;
use pipeline::{RemoteSpeech, Route, RouteInput};
use runs::PlatformRuns;
use settings::{DictationSettings, SettingsStore};

/// Emitted to the main window: the dictation's phase and outcome.
pub const STATUS_EVENT: &str = "dictation:status";
/// Emitted to the main window: a model download's progress.
pub const MODEL_EVENT: &str = "dictation:model";
/// Emitted to the main window with the new [`DictationState`] whenever the
/// platform's settings change (fetched by the core, or cleared on sign-out).
pub const STATE_EVENT: &str = "dictation:state";
/// Emitted to the main window during the microphone test: [`MicLevel`].
pub const MIC_LEVEL_EVENT: &str = "dictation:mic-level";
/// The warning before the cap shows this many seconds ahead.
const WARN_BEFORE_END: u32 = 10;
/// The microphone test stops by itself after this long.
const MIC_TEST_SECONDS: u64 = 60;

/// Why dictation failed; the UI words each code (`dictationErrorMessage`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DictationCode {
    BindingInvalid,
    ShortcutReserved,
    ShortcutTaken,
    MicrophoneUnavailable,
    /// A dictation is recording; the microphone test waits.
    MicrophoneBusy,
    ModelUnknown,
    ModelNotInstalled,
    ModelBusy,
    ModelDownloadFailed,
    ModelDownloadCanceled,
    ModelChecksumMismatch,
    ModelInvalidArchive,
    ModelDeleteFailed,
    EngineFailed,
    /// The clipboard could not be written, so the recognized text is lost.
    PasteFailed,
    /// Not enough free space on the models' volume for a download.
    NotEnoughDiskSpace,
    ServerNotAvailable,
    /// The platform's recognition run failed (network, refusal, run error).
    ServerFailed,
    /// The platform refused the run: the wallet is empty.
    InsufficientCredits,
    NotConfigured,
}

impl DictationCode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::BindingInvalid => "binding_invalid",
            Self::ShortcutReserved => "shortcut_reserved",
            Self::ShortcutTaken => "shortcut_taken",
            Self::MicrophoneUnavailable => "microphone_unavailable",
            Self::MicrophoneBusy => "microphone_busy",
            Self::ModelUnknown => "model_unknown",
            Self::ModelNotInstalled => "model_not_installed",
            Self::ModelBusy => "model_busy",
            Self::ModelDownloadFailed => "model_download_failed",
            Self::ModelDownloadCanceled => "model_download_canceled",
            Self::ModelChecksumMismatch => "model_checksum_mismatch",
            Self::ModelInvalidArchive => "model_invalid_archive",
            Self::ModelDeleteFailed => "model_delete_failed",
            Self::EngineFailed => "engine_failed",
            Self::PasteFailed => "paste_failed",
            Self::NotEnoughDiskSpace => "not_enough_disk_space",
            Self::ServerNotAvailable => "server_not_available",
            Self::ServerFailed => "server_failed",
            Self::InsufficientCredits => "insufficient_credits",
            Self::NotConfigured => "dictation_not_configured",
        }
    }
}

impl From<DictationCode> for AppError {
    fn from(code: DictationCode) -> Self {
        Self::Dictation { code: code.as_str(), message: format!("{code:?}") }
    }
}

/// The phase and outcome the main window sees (never the text itself).
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    /// `listening`, `recognizing`, `cleaning` or `idle`.
    pub phase: &'static str,
    /// While `recognizing`: `local` (on this PC) or `server` (the recording
    /// is being sent to the platform).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub route: Option<&'static str>,
    /// After a dictation: `pasted`, `focus_changed`, `password_field`, `elevated`, `blocked`, `failed`,
    /// `empty` (nothing recognized), `too_short` or `error` (see `code`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub outcome: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<&'static str>,
}

/// The microphone test's meter (no audio: the test keeps none).
#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MicLevel {
    /// 0..1.
    pub level: f32,
    /// `false` once the test stopped (by itself, by a dictation or on request).
    pub active: bool,
}

/// The running microphone test.
#[derive(Default)]
struct MicTest {
    recording: Option<Recording>,
    /// Counts tests, so a late stop timer leaves a newer one alone.
    id: u64,
}

/// A download step, for the main window.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelProgress {
    pub id: String,
    pub state: ModelState,
    pub received: u64,
    pub total: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<&'static str>,
}

/// What the settings section shows.
#[allow(clippy::struct_excessive_bools)]
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DictationState {
    /// The core has the platform's dictation settings (dictation is on there).
    pub configured: bool,
    /// The button is being watched.
    pub active: bool,
    /// Why the button cannot be watched, e.g. `shortcut_taken`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub binding_error: Option<&'static str>,
    pub settings: DictationSettings,
    pub models: Vec<ModelStatus>,
    pub server_available: bool,
    pub cleanup_available: bool,
    pub max_seconds: u32,
    pub benchmark: Option<Benchmark>,
}

#[derive(Default)]
struct Session {
    logic: PressLogic,
    recording: Option<Recording>,
    window: Option<String>,
    /// Counts recordings, so a late cap timer leaves a newer one alone.
    id: u64,
    /// A recognition is running; presses wait until it is done.
    busy: bool,
    /// The button that started the recording; the other one waits.
    source: Source,
}

/// Which button: the dictation button or „Diktieren + glätten“.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Source {
    #[default]
    Dictate,
    /// Always tidied by the platform (when the cleanup is offered).
    DictateAndClean,
}

struct Inner {
    models: ModelManager,
    worker: EngineWorker,
    hotkeys: Hotkeys,
    config: Mutex<Option<DictationConfig>>,
    settings: Mutex<DictationSettings>,
    session: Mutex<Session>,
    /// The capture field („Taste festlegen“) is open: the button is not watched.
    capturing: Mutex<bool>,
    /// Why the last attempt to watch the button failed.
    button_error: Mutex<Option<DictationCode>>,
    mic_test: Mutex<MicTest>,
    started: Instant,
}

/// Managed state; cheap to clone.
#[derive(Clone)]
pub struct Dictation(Arc<Inner>);

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

fn store(app: &AppHandle) -> Option<AppStore> {
    app.try_state::<AppStore>().map(|state| state.inner().clone()).filter(AppStore::is_bound)
}

/// The overlay's language: the person's, from `/me`.
fn lang(app: &AppHandle) -> &'static str {
    if german(app) {
        "de"
    } else {
        "en"
    }
}

/// German or English, for the core's own toast texts.
fn german(app: &AppHandle) -> bool {
    store(app).and_then(|s| s.account()).is_none_or(|account| !account.locale.starts_with("en"))
}

fn toast(app: &AppHandle, de: (&str, &str), en: (&str, &str)) {
    let (title, body) = if german(app) { de } else { en };
    let toast = Toast {
        title: title.into(),
        body: body.into(),
        action: Some("/settings/dictation".into()),
    };
    if let Err(error) = notify::notify(app, &toast) {
        log::warn!("dictation toast: {error}");
    }
}

/// Why a dictation failed, as the toast says it (German, English): the
/// sentences of `dictation.errors` in the interface's strings. The last
/// arm holds codes a dictation itself does not end with.
fn failure_body(code: DictationCode) -> (&'static str, &'static str) {
    match code {
        DictationCode::MicrophoneUnavailable => (
            "Das Mikrofon lässt sich nicht öffnen. Prüfe, ob es angeschlossen ist und Apps darauf zugreifen dürfen.",
            "The microphone cannot be opened. Check that it is connected and that apps may use it.",
        ),
        DictationCode::ModelNotInstalled => (
            "Lade zuerst ein Sprachmodell herunter.",
            "Download a speech model first.",
        ),
        DictationCode::EngineFailed => (
            "Die Spracherkennung ist fehlgeschlagen. Versuche es noch einmal.",
            "Speech recognition failed. Try again.",
        ),
        DictationCode::PasteFailed => (
            "Der Text konnte nicht eingefügt werden, weil die Zwischenablage gesperrt ist. Diktiere noch einmal.",
            "The text could not be pasted because the clipboard is locked. Dictate again.",
        ),
        DictationCode::ServerNotAvailable => (
            "Die Erkennung durch UniAiKit ist gerade nicht verfügbar.",
            "Recognition by UniAiKit is not available right now.",
        ),
        DictationCode::ServerFailed => (
            "Die Erkennung durch UniAiKit hat nicht geklappt. Prüfe deine Internetverbindung und versuche es noch einmal.",
            "Recognition by UniAiKit did not work. Check your internet connection and try again.",
        ),
        DictationCode::InsufficientCredits => (
            "Dein Guthaben reicht für die Erkennung durch UniAiKit nicht aus.",
            "Your credits are not enough for recognition by UniAiKit.",
        ),
        DictationCode::NotConfigured => (
            "Melde dich in UniAiKit an und diktiere noch einmal.",
            "Sign in to UniAiKit and dictate again.",
        ),
        _ => (
            "Öffne die Diktat-Einstellungen, um es zu beheben.",
            "Open the dictation settings to fix it.",
        ),
    }
}

impl Dictation {
    /// `local_data` holds the shared model folder; `vad_model` is the
    /// bundled `silero_vad.onnx` (a missing one falls back to an energy detector).
    pub fn new(local_data: &Path, vad_model: Option<PathBuf>) -> Self {
        let worker = EngineWorker::start(
            Box::new(|dir| {
                sherpa::SherpaParakeet::load(dir).map(|e| Box::new(e) as Box<dyn SpeechEngine>)
            }),
            Box::new(move || {
                Box::new(sherpa::SileroDetector::new(vad_model.clone())) as Box<dyn SpeechDetector>
            }),
            engine::IDLE_UNLOAD,
        );
        let models = ModelManager::new(local_data);
        // Partial downloads nobody resumed for long are dropped at startup.
        models.prune_downloads(None, models::PART_MAX_AGE);
        Self(Arc::new(Inner {
            models,
            worker,
            hotkeys: Hotkeys::default(),
            config: Mutex::new(None),
            settings: Mutex::new(DictationSettings::default()),
            session: Mutex::new(Session::default()),
            capturing: Mutex::new(false),
            button_error: Mutex::new(None),
            mic_test: Mutex::new(MicTest::default()),
            started: Instant::now(),
        }))
    }

    fn config(&self) -> Option<DictationConfig> {
        lock(&self.0.config).clone()
    }

    fn settings(&self) -> DictationSettings {
        lock(&self.0.settings).clone()
    }

    /// `features.dictation_server`, as the dictation config says it.
    fn server_available(config: &DictationConfig) -> bool {
        config.server.available && !config.server.tool_id.is_empty()
    }

    /// `features.dictation_cleanup`, as the dictation config says it.
    fn cleanup_available(config: &DictationConfig) -> bool {
        config.cleanup.available && !config.cleanup.tool_id.is_empty()
    }

    /// The current state for the settings section.
    pub fn state(&self, app: &AppHandle) -> DictationState {
        let config = self.config();
        let empty = DictationConfig {
            local: false,
            server: catalog::Fallback::default(),
            cleanup: catalog::Fallback::default(),
            max_seconds: catalog::DEFAULT_MAX_SECONDS,
            models: Vec::new(),
        };
        let shown = config.as_ref().unwrap_or(&empty);
        let (active, binding_error) = self.button_state();
        DictationState {
            configured: config.is_some(),
            active,
            binding_error,
            settings: self.settings(),
            models: self.0.models.statuses(shown),
            server_available: Self::server_available(shown),
            cleanup_available: Self::cleanup_available(shown),
            max_seconds: shown.max_seconds(),
            benchmark: store(app).and_then(|s| s.benchmark()),
        }
    }

    fn is_active(&self) -> bool {
        let settings = self.settings();
        settings.enabled && self.config().is_some() && !*lock(&self.0.capturing)
    }

    /// Whether the button is watched, and why not when watching it failed.
    fn button_state(&self) -> (bool, Option<&'static str>) {
        let error = *lock(&self.0.button_error);
        (self.is_active() && error.is_none(), error.map(DictationCode::as_str))
    }

    /// Takes the platform's settings the poller fetched while the store was
    /// in `epoch`. Settings fetched for an account that signed out since
    /// (the store was wiped or bound anew) are dropped; clearing (`None`)
    /// always applies.
    pub fn configure_in(&self, app: &AppHandle, epoch: u64, config: Option<DictationConfig>) {
        let current = store(app).is_some_and(|s| s.epoch() == epoch);
        if config.is_some() && !current {
            log::info!("dictation settings of a former session dropped");
            return;
        }
        self.configure(app, config);
    }

    /// Fetches the platform's settings now (the settings view opened):
    /// `features.dictation`, then `GET /api/v1/dictation/config/`, through
    /// the core's authorized path. Without a network the settings it had
    /// stay.
    pub async fn refresh_config(&self, app: &AppHandle) -> Result<DictationState, AppError> {
        let store = poller::ensure_account(app).await?;
        let epoch = store.epoch();
        let base = app.state::<InstanceSession>().instance.as_ref().map(|i| i.url.clone());
        let fetch = poller::CoreFetch::new(app, &base.ok_or(AppError::NoInstance)?)?;
        match poller::fetch_dictation_config(&fetch).await {
            Ok(config) => self.configure_in(app, epoch, config),
            Err(PollError::SignedOut) => return Err(AppError::StoreUnavailable),
            Err(error) => log::info!("dictation settings not refreshed: {error:?}"),
        }
        Ok(self.state(app))
    }

    /// Takes the platform's settings (`None` while dictation is off there or
    /// unknown), restricted to models this build may download for the
    /// current instance; reloads the person's settings and watches the
    /// button. Nothing changes (and the button is not re-registered) when
    /// both are as before.
    fn configure(&self, app: &AppHandle, config: Option<DictationConfig>) {
        let instance = app.state::<InstanceSession>().instance.as_ref().map(|i| i.url.clone());
        let config = config.zip(instance).map(|(config, url)| config.restricted_to(&url));
        let settings = store(app).map(|s| SettingsStore::load(&s)).unwrap_or_default();
        if *lock(&self.0.config) == config && *lock(&self.0.settings) == settings {
            // The other program may have let go of the button since.
            let failed = lock(&self.0.button_error).is_some();
            if failed && self.apply(app).is_ok() {
                let _ = app.emit_to(tray::MAIN_WINDOW, STATE_EVENT, self.state(app));
            }
            return;
        }
        if let Some(config) = &config {
            let keep: Vec<&str> = config.models.iter().map(|m| m.sha256.as_str()).collect();
            self.0.models.prune_downloads(Some(&keep), models::PART_MAX_AGE);
        }
        *lock(&self.0.config) = config;
        *lock(&self.0.settings) = settings;
        if self.is_active() {
            // Create the overlay now, outside any event handler (window
            // creation there can dead-lock on Windows).
            overlay::prepare(app);
        }
        if let Err(refused) = self.apply(app) {
            log::info!("the dictation button is not active: {}", refused.code.as_str());
        }
        let _ = app.emit_to(tray::MAIN_WINDOW, STATE_EVENT, self.state(app));
    }

    /// Forgets the platform's settings, the person's and any recording.
    fn forget(&self) {
        *lock(&self.0.config) = None;
        *lock(&self.0.settings) = DictationSettings::default();
        *lock(&self.0.capturing) = false;
        *lock(&self.0.button_error) = None;
        let mut session = lock(&self.0.session);
        session.recording = None;
        session.logic.reset();
    }

    /// Whether the button should be watched: dictation is on and someone
    /// is signed in (`bound`: the store is bound to an account).
    fn wants_button(&self, bound: bool) -> bool {
        bound && self.is_active()
    }

    /// Watches the bound button when [`Self::wants_button`], else nothing,
    /// and keeps the outcome for the settings.
    fn apply(&self, app: &AppHandle) -> Result<(), Refused> {
        let result = self.watch_button(app);
        self.note_button(result.as_ref().copied().map_err(|refused| refused.code));
        result
    }

    fn note_button(&self, result: Result<(), DictationCode>) {
        *lock(&self.0.button_error) = result.err();
    }

    fn watch_button(&self, app: &AppHandle) -> Result<(), Refused> {
        if !self.wants_button(store(app).is_some()) {
            self.0.hotkeys.deactivate(app);
            return Ok(());
        }
        let settings = self.settings();
        let cleanup_offered = self.config().as_ref().is_some_and(Self::cleanup_available);
        let mut bindings = vec![(settings.binding.clone(), Source::Dictate)];
        if let Some(second) = settings.cleanup_binding.clone().filter(|_| cleanup_offered) {
            bindings.push((second, Source::DictateAndClean));
        }
        let watched = bindings
            .into_iter()
            .map(|(binding, source)| {
                let this = self.clone();
                let handle = app.clone();
                let on: hotkey::OnTrigger =
                    Arc::new(move |trigger| this.on_trigger(&handle, source, trigger));
                (binding, on)
            })
            .collect();
        self.0.hotkeys.activate(app, watched)
    }

    /// Saves new settings. A newly chosen button that cannot be watched
    /// (taken by another app) is refused and the old settings stay, and so is
    /// turning dictation on with one. A button that was already set never
    /// holds up the other settings: they are saved, and the state says why
    /// it is not watched.
    pub fn set_settings(
        &self,
        app: &AppHandle,
        new: DictationSettings,
    ) -> Result<DictationState, AppError> {
        let new = new.validated()?;
        let store = store(app).ok_or(DictationCode::NotConfigured)?;
        let old = std::mem::replace(&mut *lock(&self.0.settings), new.clone());
        let microphone_changed = old.microphone != new.microphone;
        if let Err(refused) = self.apply(app) {
            if old.asks_anew_for(&refused.binding) {
                *lock(&self.0.settings) = old;
                let _ = self.apply(app);
                return Err(refused.code.into());
            }
            log::info!("the dictation button is not active: {}", refused.code.as_str());
        }
        if new.enabled && self.config().is_some() {
            overlay::prepare(app);
        }
        SettingsStore::save(&store, &new)?;
        if microphone_changed && lock(&self.0.mic_test).recording.is_some() {
            // The test follows the newly chosen microphone.
            self.start_mic_test(app)?;
        }
        Ok(self.state(app))
    }

    /// The capture field opened (`true`) or closed: stop or resume watching,
    /// so pressing the current button records it instead of dictating.
    pub fn set_capturing(&self, app: &AppHandle, capturing: bool) {
        *lock(&self.0.capturing) = capturing;
        if let Err(refused) = self.apply(app) {
            log::info!("the dictation button is not active: {}", refused.code.as_str());
        }
        // Closing the field is a new attempt; the settings show its outcome.
        if !capturing {
            let _ = app.emit_to(tray::MAIN_WINDOW, STATE_EVENT, self.state(app));
        }
    }

    pub fn microphones() -> Vec<Microphone> {
        capture::microphones()
    }

    /// Starts (`true`) or stops the microphone test on the chosen
    /// microphone: only its level goes to the main window, as
    /// [`MIC_LEVEL_EVENT`]; no audio is kept. Stops by itself after
    /// [`MIC_TEST_SECONDS`] and when a dictation starts. Blocks while the
    /// microphone opens (call it off the main thread).
    pub fn mic_test(&self, app: &AppHandle, active: bool) -> Result<(), DictationCode> {
        if active {
            self.start_mic_test(app)
        } else {
            self.stop_mic_test(app);
            Ok(())
        }
    }

    fn start_mic_test(&self, app: &AppHandle) -> Result<(), DictationCode> {
        if self.config().is_none() {
            return Err(DictationCode::NotConfigured);
        }
        if lock(&self.0.session).recording.is_some() {
            return Err(DictationCode::MicrophoneBusy);
        }
        // A test on the previous microphone ends quietly; this one replaces it.
        let previous = lock(&self.0.mic_test).recording.take();
        drop(previous);
        let handle = app.clone();
        let on_level = Box::new(move |level: f32| {
            let meter = MicLevel { level, active: true };
            let _ = handle.emit_to(tray::MAIN_WINDOW, MIC_LEVEL_EVENT, meter);
        });
        // `max_seconds` 0: the capture keeps no audio at all, only the meter runs.
        let recording = Recording::start(self.settings().microphone, 0, on_level)?;
        let id = {
            let mut test = lock(&self.0.mic_test);
            test.id += 1;
            test.recording = Some(recording);
            test.id
        };
        let this = self.clone();
        let handle = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_secs(MIC_TEST_SECONDS)).await;
            if lock(&this.0.mic_test).id == id {
                this.stop_mic_test(&handle);
            }
        });
        Ok(())
    }

    fn stop_mic_test(&self, app: &AppHandle) {
        let recording = lock(&self.0.mic_test).recording.take();
        if let Some(recording) = recording {
            drop(recording);
            let meter = MicLevel { level: 0.0, active: false };
            let _ = app.emit_to(tray::MAIN_WINDOW, MIC_LEVEL_EVENT, meter);
        }
    }

    /// „Stopp“ in the overlay: ends the recording and recognizes it, as
    /// letting go of the button would.
    pub fn overlay_stop(&self, app: &AppHandle) {
        {
            let mut session = lock(&self.0.session);
            if session.recording.is_none() {
                return;
            }
            session.logic.reset();
        }
        self.stop(app, None);
    }

    /// „Abbrechen“ in the overlay: drops the recording unheard.
    pub fn overlay_cancel(&self, app: &AppHandle) {
        let recording = {
            let mut session = lock(&self.0.session);
            let recording = session.recording.take();
            if recording.is_some() {
                session.logic.reset();
                session.window = None;
            }
            recording
        };
        let Some(recording) = recording else { return };
        drop(recording);
        self.overlay(app, OverlayState::Hidden);
        Self::emit_status(
            app,
            &Status { phase: "idle", route: None, outcome: Some("canceled"), code: None },
        );
    }

    /// Shows the overlay in `state`, worded and placed as the person chose.
    fn overlay(&self, app: &AppHandle, state: OverlayState) {
        overlay::show(app, state, lang(app), self.settings().overlay_position);
    }

    fn catalog_model(&self, id: &str) -> Result<CatalogModel, DictationCode> {
        self.config().and_then(|c| c.model(id).cloned()).ok_or(DictationCode::ModelUnknown)
    }

    /// Downloads and installs a model, reporting progress as [`MODEL_EVENT`].
    pub async fn download_model(&self, app: &AppHandle, id: &str) -> Result<(), AppError> {
        let model = self.catalog_model(id)?;
        let emit = |state: ModelState, received: u64, code: Option<&'static str>| {
            let progress =
                ModelProgress { id: model.id.clone(), state, received, total: model.bytes, code };
            let _ = app.emit_to(tray::MAIN_WINDOW, MODEL_EVENT, progress);
        };
        let result =
            self.0.models.install(&model, &|state, received| emit(state, received, None)).await;
        if let Err(code) = result {
            emit(ModelState::NotInstalled, 0, Some(code.as_str()));
            return Err(code.into());
        }
        Ok(())
    }

    pub fn cancel_download(&self, id: &str) -> Result<(), AppError> {
        self.0.models.cancel(&self.catalog_model(id)?);
        Ok(())
    }

    pub async fn delete_model(&self, id: &str) -> Result<(), AppError> {
        let model = self.catalog_model(id)?;
        // A loaded model holds its files open.
        self.0.worker.unload();
        let this = self.clone();
        tauri::async_runtime::spawn_blocking(move || {
            // Give the worker a moment to drop it.
            std::thread::sleep(Duration::from_millis(200));
            this.0.models.delete(&model)
        })
        .await
        .map_err(|e| AppError::Internal(e.to_string()))??;
        Ok(())
    }

    /// The installed model to use: the chosen one, else the recommended,
    /// else any installed one.
    fn local_model(
        &self,
        config: &DictationConfig,
        settings: &DictationSettings,
    ) -> Option<PathBuf> {
        let chosen = settings.model_id.as_deref().and_then(|id| config.model(id));
        chosen
            .into_iter()
            .chain(config.recommended())
            .chain(config.usable_models())
            .find_map(|model| self.0.models.installed_dir(model))
    }

    /// The installed model a meeting transcription on this PC uses: the one
    /// dictation uses. `None` while the platform's dictation settings are
    /// missing or no model is installed.
    pub fn meeting_model(&self) -> Option<PathBuf> {
        let config = self.config()?;
        self.local_model(&config, &self.settings())
    }

    /// The microphone the person chose for dictation (`None`: the default).
    pub fn microphone(&self) -> Option<String> {
        self.settings().microphone
    }

    /// Recognizes 16 kHz mono audio of any length on this PC (VAD chunks),
    /// for a meeting transcription. Waits behind a running dictation.
    pub async fn transcribe_samples(
        &self,
        model: PathBuf,
        samples: Vec<f32>,
    ) -> Result<String, DictationCode> {
        self.0.worker.transcribe(model, samples).await
    }

    fn emit_status(app: &AppHandle, status: &Status) {
        let _ = app.emit_to(tray::MAIN_WINDOW, STATUS_EVENT, status.clone());
    }

    fn now(&self) -> Duration {
        self.0.started.elapsed()
    }

    /// A press or release of the bound button.
    fn on_trigger(&self, app: &AppHandle, source: Source, trigger: Trigger) {
        let settings = self.settings();
        let binding = match source {
            Source::Dictate => Some(&settings.binding),
            Source::DictateAndClean => settings.cleanup_binding.as_ref(),
        };
        let Some(binding) = binding else { return };
        let action = {
            let mut session = lock(&self.0.session);
            if session.busy && !session.logic.is_recording() {
                return;
            }
            // While one button records, the other one is not listened to.
            if session.logic.is_recording() && session.source != source {
                return;
            }
            let action =
                session.logic.on(trigger, self.now(), settings.trigger_mode, binding.taps_toggle());
            if action == Action::Start {
                session.source = source;
            }
            action
        };
        match action {
            Action::Start => self.start(app, &settings),
            Action::Stop => self.stop(app, None),
            Action::Discard => self.discard(app),
            Action::None => {}
        }
    }

    fn start(&self, app: &AppHandle, settings: &DictationSettings) {
        let Some(config) = self.config() else { return };
        let max_seconds = config.max_seconds();
        let window = paste::foreground_window();
        let started = Instant::now();
        let handle = app.clone();
        let language = lang(app);
        let position = settings.overlay_position;
        let on_level = Box::new(move |level: f32| {
            let elapsed = u32::try_from(started.elapsed().as_secs()).unwrap_or(u32::MAX);
            let left = max_seconds.saturating_sub(elapsed);
            let seconds_left = (left <= WARN_BEFORE_END).then_some(left);
            overlay::show(
                &handle,
                OverlayState::Listening { level, elapsed, seconds_left },
                language,
                position,
            );
        });
        // Dictation wins over a running microphone test.
        self.stop_mic_test(app);
        match Recording::start(settings.microphone.clone(), max_seconds, on_level) {
            Ok(recording) => {
                let id = {
                    let mut session = lock(&self.0.session);
                    session.id += 1;
                    session.recording = Some(recording);
                    session.window = window;
                    session.id
                };
                self.overlay(
                    app,
                    OverlayState::Listening { level: 0.0, elapsed: 0, seconds_left: None },
                );
                Self::emit_status(
                    app,
                    &Status { phase: "listening", route: None, outcome: None, code: None },
                );
                // Stop at the cap.
                let this = self.clone();
                let handle = app.clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(Duration::from_secs(u64::from(max_seconds))).await;
                    let current = lock(&this.0.session).id == id;
                    if current && lock(&this.0.session).logic.is_recording() {
                        lock(&this.0.session).logic.reset();
                        this.stop(&handle, Some(id));
                    }
                });
            }
            Err(code) => {
                lock(&self.0.session).logic.reset();
                self.fail(app, code);
            }
        }
    }

    fn discard(&self, app: &AppHandle) {
        let recording = lock(&self.0.session).recording.take();
        drop(recording);
        self.overlay(app, OverlayState::Hidden);
        Self::emit_status(
            app,
            &Status { phase: "idle", route: None, outcome: Some("too_short"), code: None },
        );
    }

    fn fail(&self, app: &AppHandle, code: DictationCode) {
        lock(&self.0.session).busy = false;
        self.overlay(app, OverlayState::Hidden);
        Self::emit_status(
            app,
            &Status {
                phase: "idle",
                route: None,
                outcome: Some("error"),
                code: Some(code.as_str()),
            },
        );
        let (de, en) = failure_body(code);
        toast(app, ("Diktat fehlgeschlagen", de), ("Dictation failed", en));
    }

    /// Stops the recording (`only`: just this one) and recognizes it.
    fn stop(&self, app: &AppHandle, only: Option<u64>) {
        let (recording, window, source) = {
            let mut session = lock(&self.0.session);
            if only.is_some_and(|id| id != session.id) {
                return;
            }
            let Some(recording) = session.recording.take() else { return };
            session.busy = true;
            (recording, session.window.take(), session.source)
        };
        self.overlay(app, OverlayState::Recognizing);
        Self::emit_status(
            app,
            &Status { phase: "recognizing", route: None, outcome: None, code: None },
        );
        let this = self.clone();
        let handle = app.clone();
        tauri::async_runtime::spawn(async move {
            let outcome = this.process(&handle, recording, window, source).await;
            lock(&this.0.session).busy = false;
            match outcome {
                Ok(outcome) => {
                    this.overlay(&handle, OverlayState::Hidden);
                    Self::emit_status(
                        &handle,
                        &Status { phase: "idle", route: None, outcome: Some(outcome), code: None },
                    );
                }
                Err(code) => this.fail(&handle, code),
            }
        });
    }

    async fn process(
        &self,
        app: &AppHandle,
        recording: Recording,
        window: Option<String>,
        source: Source,
    ) -> Result<&'static str, DictationCode> {
        let samples = tauri::async_runtime::spawn_blocking(move || recording.finish())
            .await
            .map_err(|_| DictationCode::MicrophoneUnavailable)??;
        #[allow(clippy::cast_possible_truncation)]
        let min_samples = (MIN_HOLD.as_millis() as usize) * audio::MODEL_RATE as usize / 1000;
        if samples.len() < min_samples {
            return Ok("too_short");
        }
        // Cleaned before it goes anywhere: to the platform's cleanup or the paste.
        let text = paste::sanitize(&self.recognize(app, samples).await?);
        if text.trim().is_empty() {
            return Ok("empty");
        }
        let text = pipeline::to_paste(&self.clean_up(app, text, source).await);
        let outcome =
            tauri::async_runtime::spawn_blocking(move || paste::paste(&text, window.as_deref()))
                .await
                .unwrap_or(PasteOutcome::Failed);
        match outcome {
            PasteOutcome::Pasted => Ok("pasted"),
            PasteOutcome::FocusChanged => {
                toast(
                    app,
                    (
                        "Text liegt in der Zwischenablage",
                        "Du hast das Fenster gewechselt. Füge den Text mit Strg+V ein.",
                    ),
                    ("Text is on the clipboard", "You switched windows. Paste it with Ctrl+V."),
                );
                Ok("focus_changed")
            }
            PasteOutcome::PasswordField => {
                toast(
                    app,
                    (
                        "Nicht in das Passwortfeld eingefügt",
                        "In Passwortfelder fügt die App nichts ein. Der Text liegt in der Zwischenablage.",
                    ),
                    (
                        "Not pasted into the password field",
                        "The app pastes nothing into password fields. The text is on the clipboard.",
                    ),
                );
                Ok("password_field")
            }
            PasteOutcome::Elevated => {
                toast(
                    app,
                    (
                        "Text liegt in der Zwischenablage",
                        "Das Fenster läuft mit Administratorrechten, darum kann die Diktierfunktion nicht einfügen. Füge den Text mit Strg+V ein.",
                    ),
                    (
                        "Text is on the clipboard",
                        "The window runs with administrator rights, so dictation cannot paste into it. Paste the text with Ctrl+V.",
                    ),
                );
                Ok("elevated")
            }
            PasteOutcome::Blocked => {
                toast(
                    app,
                    (
                        "Text liegt in der Zwischenablage",
                        "Dieses Fenster nimmt keine Eingaben an, etwa weil es als Administrator läuft. Füge den Text mit Strg+V ein.",
                    ),
                    (
                        "Text is on the clipboard",
                        "This window does not accept input, for example because it runs as administrator. Paste it with Ctrl+V.",
                    ),
                );
                Ok("blocked")
            }
            PasteOutcome::Failed => Err(DictationCode::PasteFailed),
        }
    }

    async fn recognize(&self, app: &AppHandle, samples: Vec<f32>) -> Result<String, DictationCode> {
        let config = self.config().ok_or(DictationCode::NotConfigured)?;
        let settings = self.settings();
        let model = self.local_model(&config, &settings);
        let store = store(app);
        let mut input = RouteInput {
            mode: settings.engine,
            model_ready: model.is_some(),
            server_available: Self::server_available(&config),
            benchmark: store.as_ref().and_then(SettingsStore::benchmark),
        };
        let mut route = pipeline::choose_route(input)?;
        if route == Route::BenchmarkFirst {
            let dir = model.clone().ok_or(DictationCode::ModelNotInstalled)?;
            let benchmark = self.0.worker.benchmark(dir).await?;
            log::info!("dictation speed check: real-time factor {:.2}", benchmark.real_time_factor);
            if let Some(store) = &store {
                let _ = store.save_benchmark(benchmark);
            }
            input.benchmark = Some(benchmark);
            route = pipeline::choose_route(input)?;
        }
        match (route, model) {
            (Route::Local, Some(dir)) => self.0.worker.transcribe(dir, samples).await,
            (Route::Server, _) => {
                // Said plainly: the recording now leaves the PC.
                self.overlay(app, OverlayState::RecognizingRemote);
                Self::emit_status(
                    app,
                    &Status {
                        phase: "recognizing",
                        route: Some("server"),
                        outcome: None,
                        code: None,
                    },
                );
                // Built in memory, sent, dropped: never on disk, never logged.
                let wav = audio::encode_wav(&samples, audio::MODEL_RATE);
                drop(samples);
                PlatformRuns::new(app)?.transcribe(&config.server.tool_id, wav).await
            }
            _ => Err(DictationCode::ModelNotInstalled),
        }
    }

    /// The platform cleanup when it is offered and the person turned it on
    /// (or pressed „Diktieren + glätten“); on any failure the raw text is
    /// pasted.
    async fn clean_up(&self, app: &AppHandle, text: String, source: Source) -> String {
        let Some(config) = self.config() else { return text };
        if !wants_cleanup(&config, &self.settings(), source) {
            return text;
        }
        let Ok(remote) = PlatformRuns::new(app) else { return text };
        self.overlay(app, OverlayState::Cleaning);
        Self::emit_status(
            app,
            &Status { phase: "cleaning", route: None, outcome: None, code: None },
        );
        pipeline::clean_or_raw(&remote, &config.cleanup.tool_id, text).await
    }

    /// Sign-out: stops watching the button and forgets the platform's
    /// settings and the person's, so nothing (a late `dictation_capture`,
    /// `dictation_set_settings` or poll) can arm push-to-talk again until
    /// the next sign-in brings new settings.
    pub fn shutdown(&self, app: &AppHandle) {
        self.stop_mic_test(app);
        self.forget();
        self.0.hotkeys.deactivate(app);
        self.overlay(app, OverlayState::Hidden);
        let _ = app.emit_to(tray::MAIN_WINDOW, STATE_EVENT, self.state(app));
    }
}

/// Whether a dictation goes through the platform's cleanup.
fn wants_cleanup(config: &DictationConfig, settings: &DictationSettings, source: Source) -> bool {
    Dictation::cleanup_available(config) && (settings.cleanup || source == Source::DictateAndClean)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cleanup_runs_only_when_offered_and_asked_for() {
        let mut config = catalog::tests::config(vec![]);
        let off = DictationSettings::default();
        let on = DictationSettings { cleanup: true, ..DictationSettings::default() };
        assert!(!wants_cleanup(&config, &on, Source::Dictate), "not offered");
        assert!(!wants_cleanup(&config, &on, Source::DictateAndClean), "not offered");
        config.cleanup =
            catalog::Fallback { available: true, tool_id: "dictation-cleanup-v1".into() };
        assert!(!wants_cleanup(&config, &off, Source::Dictate), "off by default");
        assert!(wants_cleanup(&config, &on, Source::Dictate));
        assert!(wants_cleanup(&config, &off, Source::DictateAndClean), "the second button");
    }

    #[test]
    fn codes_are_stable_snake_case() {
        let error: AppError = DictationCode::ModelChecksumMismatch.into();
        assert_eq!(error.code(), "model_checksum_mismatch");
        let json = serde_json::to_value(&error).unwrap_or_default();
        assert_eq!(json["code"], "model_checksum_mismatch");
        assert_eq!(DictationCode::NotConfigured.as_str(), "dictation_not_configured");
    }

    #[test]
    fn a_failed_dictation_says_why_in_the_words_of_the_interface() {
        let strings =
            |json: &str| -> serde_json::Value { serde_json::from_str(json).unwrap_or_default() };
        let de = strings(include_str!("../../../src/i18n/locales/de.json"));
        let en = strings(include_str!("../../../src/i18n/locales/en.json"));
        for code in [
            DictationCode::MicrophoneUnavailable,
            DictationCode::ModelNotInstalled,
            DictationCode::EngineFailed,
            DictationCode::PasteFailed,
            DictationCode::ServerNotAvailable,
            DictationCode::ServerFailed,
            DictationCode::InsufficientCredits,
        ] {
            let (german, english) = failure_body(code);
            assert_eq!(de["dictation"]["errors"][code.as_str()], german, "{code:?}");
            assert_eq!(en["dictation"]["errors"][code.as_str()], english, "{code:?}");
        }
        let general = failure_body(DictationCode::ModelBusy);
        assert_ne!(failure_body(DictationCode::NotConfigured), general);
    }

    #[test]
    fn a_button_that_cannot_be_watched_is_not_shown_as_ready() {
        let dir = crate::folders::tests::TempDir::new();
        let dictation = Dictation::new(&dir.0, None);
        *lock(&dictation.0.config) = Some(catalog::tests::config(vec![]));
        *lock(&dictation.0.settings) = DictationSettings { enabled: true, ..Default::default() };

        dictation.note_button(Err(DictationCode::ShortcutTaken));
        assert_eq!(dictation.button_state(), (false, Some("shortcut_taken")));
        assert!(dictation.wants_button(true), "still wanted, so it is tried again");

        dictation.note_button(Ok(()));
        assert_eq!(dictation.button_state(), (true, None));
    }

    #[test]
    fn signing_out_disarms_push_to_talk_for_good() {
        let dir = crate::folders::tests::TempDir::new();
        let dictation = Dictation::new(&dir.0, None);
        *lock(&dictation.0.config) = Some(catalog::tests::config(vec![]));
        *lock(&dictation.0.settings) = DictationSettings { enabled: true, ..Default::default() };
        assert!(dictation.wants_button(true));
        assert!(!dictation.wants_button(false), "never without a bound store");

        dictation.forget();

        assert!(dictation.config().is_none());
        assert_eq!(dictation.settings(), DictationSettings::default());
        // Closing the capture field (or anything else that re-applies)
        // finds nothing to arm, even with a store bound again.
        *lock(&dictation.0.capturing) = false;
        assert!(!dictation.wants_button(true));
    }

    #[test]
    fn status_leaves_out_what_is_not_set() {
        let status = Status { phase: "idle", route: None, outcome: Some("pasted"), code: None };
        assert_eq!(
            serde_json::to_value(status).unwrap_or_default(),
            serde_json::json!({"phase": "idle", "outcome": "pasted"})
        );
    }
}
