//! Nib on the desktop: a small transparent window with Nib, always on top,
//! for people who like company while they work in other apps. A toy; it
//! decides nothing and reaches the platform not at all.
//!
//! - It shows while the platform offers Nib (`features.nib`, which includes
//!   the person's own switch; the poller's `NibPetTarget` reports it) and
//!   the person turned it on in Nib's settings (`settings.nib_pet` in the
//!   local store, off by default). Sign-out closes it.
//! - It opens at the bottom right of the work area without taking the
//!   focus and has no taskbar entry. The person can drag it anywhere, and
//!   it walks a little along its row now and then (`nib_pet_step`, unless
//!   `settings.nib_pet_wander` is off); the core moves only this window and
//!   keeps it inside its monitor's work area. It does not remember the
//!   place (the window-state plugin skips it).
//! - Its mood follows the PC, as the web's nav mascot follows the page:
//!   [`IdleClock`] reads only whether the mouse cursor moved since the
//!   window last asked; no key, no position is kept or sent anywhere.
//! - It reacts to what the app does, through one [`PetStatus`] the core
//!   keeps and sends as [`STATUS_EVENT`] on every change: the unread count,
//!   a running or paused Lerneinheit, Lerneinheiten and tool runs that
//!   finished, dictation listening, and the equipped skin (`NibPetTarget`
//!   reads `equipped_outfit` while the window is on). Counts, flags and a
//!   skin slug only: no message, no tool name, no route. Which result a
//!   click opens stays in the core (`nib_pet_open`).
//!
//! Its web view (`nib-pet.html`) gets only what it does (capability
//! `nib-pet`): listening to its status, the idle seconds, opening Nib's
//! chat, the inbox or the newest result in the main window, a step along
//! its row, hiding itself (which turns the setting off) and starting a
//! window drag. No HTTP, no store, no other command.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use device_query::{DeviceQuery, DeviceState};
use serde::{Deserialize, Serialize};
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, Runtime, WebviewUrl, WebviewWindowBuilder,
};

use crate::error::{AppError, AppResult};
use crate::store::AppStore;
use crate::timer::{TimerSnapshot, TimerState};

/// The window's label; its capability is `capabilities/nib-pet.json`.
pub const PET_WINDOW: &str = "nib-pet";
/// `bool` in the local store, off unless the person turned it on.
pub const SETTING_KEY: &str = "settings.nib_pet";
/// `bool` in the local store: whether Nib walks now and then (on by default).
pub const WANDER_KEY: &str = "settings.nib_pet_wander";
/// [`PetStatus`] on every change, to the pet's window only.
pub const STATUS_EVENT: &str = "nib-pet://status";
/// The route of Nib's chat in the main window.
pub const NIB_ROUTE: &str = "/nib";
/// Where a result opens when the newest one is unknown.
const HISTORY_ROUTE: &str = "/history";
/// Skins with sprites in the app (`src/assets/nib/<slug>/`); any other
/// `equipped_outfit` shows the standard Nib.
const SKINS: [&str; 2] = ["cyber", "summer"];

/// Logical pixels: wide enough for a speech bubble above Nib.
const WIDTH: f64 = 168.0;
const HEIGHT: f64 = 176.0;
/// Distance from the work area's bottom right corner, in logical pixels.
const MARGIN: f64 = 16.0;
/// The longest step the window may ask for, in logical pixels.
const MAX_STEP: i32 = 16;

/// Whether the person turned the pet on (off by default and while nobody is
/// signed in).
pub fn enabled(store: &AppStore) -> bool {
    store.read::<bool>(SETTING_KEY).unwrap_or(false)
}

fn wander(store: &AppStore) -> bool {
    store.read::<bool>(WANDER_KEY).unwrap_or(true)
}

/// Whether the window should be open.
pub fn wanted(offered: bool, enabled: bool) -> bool {
    offered && enabled
}

/// A skin the app has sprites for, else `None` (the standard Nib).
pub fn known_skin(slug: Option<&str>) -> Option<&'static str> {
    slug.and_then(|slug| SKINS.into_iter().find(|known| *known == slug))
}

/// A Lerneinheit while it runs or is paused.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Focus {
    pub paused: bool,
    /// At the last change; the window counts down itself while it runs.
    pub remaining_seconds: u32,
}

/// What the pet shows besides its mood (TS `NibPetStatus`). The counters
/// only grow while the app runs; the window cheers when one grows.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PetStatus {
    pub unread: u32,
    pub focus: Option<Focus>,
    pub sessions_done: u32,
    pub runs_finished: u32,
    pub last_run_failed: bool,
    pub listening: bool,
    pub skin: Option<&'static str>,
    pub wander: bool,
}

impl PetStatus {
    /// Follows the Lerneinheit timer; a running or paused one that is now
    /// `done` counts as a finished session.
    pub fn follow_timer(&mut self, timer: Option<&TimerSnapshot>) {
        let ended = timer.is_some_and(|t| t.state == TimerState::Done);
        if ended && self.focus.is_some() {
            self.sessions_done = self.sessions_done.saturating_add(1);
        }
        self.focus = timer.and_then(|t| match t.state {
            TimerState::Running => {
                Some(Focus { paused: false, remaining_seconds: t.remaining_seconds })
            }
            TimerState::Paused => {
                Some(Focus { paused: true, remaining_seconds: t.remaining_seconds })
            }
            TimerState::Done => None,
        });
    }
}

/// What a click on the pet may open in the main window.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum OpenTarget {
    Chat,
    Inbox,
    Result,
}

/// Time since the cursor last moved, as seen at the moments it is asked.
#[derive(Debug)]
pub struct IdleClock {
    last: Option<(i32, i32)>,
    since: Instant,
}

impl IdleClock {
    fn new(now: Instant) -> Self {
        Self { last: None, since: now }
    }

    /// Takes the cursor's position now and answers how long it has not moved.
    pub fn observe(&mut self, cursor: (i32, i32), now: Instant) -> Duration {
        if self.last != Some(cursor) {
            self.last = Some(cursor);
            self.since = now;
        }
        now.saturating_duration_since(self.since)
    }
}

/// Managed state: whether the platform offers Nib, the idle clock, the
/// status and the newest finished run's route.
pub struct NibPet {
    offered: AtomicBool,
    clock: Mutex<IdleClock>,
    status: Mutex<PetStatus>,
    last_result: Mutex<Option<String>>,
}

impl Default for NibPet {
    fn default() -> Self {
        Self {
            offered: AtomicBool::new(false),
            clock: Mutex::new(IdleClock::new(Instant::now())),
            status: Mutex::new(PetStatus { wander: true, ..PetStatus::default() }),
            last_result: Mutex::new(None),
        }
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

impl NibPet {
    /// Seconds since the cursor last moved (see [`IdleClock`]).
    pub fn idle_seconds(&self) -> u64 {
        let cursor = DeviceState::new().get_mouse().coords;
        lock(&self.clock).observe(cursor, Instant::now()).as_secs()
    }

    pub fn status(&self) -> PetStatus {
        lock(&self.status).clone()
    }

    /// The route a click on `target` opens.
    pub fn route(&self, target: OpenTarget) -> String {
        match target {
            OpenTarget::Chat => NIB_ROUTE.to_owned(),
            OpenTarget::Inbox => crate::poller::INBOX_ROUTE.to_owned(),
            OpenTarget::Result => {
                lock(&self.last_result).clone().unwrap_or_else(|| HISTORY_ROUTE.to_owned())
            }
        }
    }
}

/// Changes the status and sends it to the window when it changed.
fn update<R: Runtime>(app: &AppHandle<R>, change: impl FnOnce(&mut PetStatus)) {
    let Some(state) = app.try_state::<NibPet>() else { return };
    let mut status = lock(&state.status);
    let before = status.clone();
    change(&mut status);
    if *status != before {
        let payload = status.clone();
        drop(status);
        // Nothing listens while the window is closed; it reads the status when it opens.
        let _ = app.emit_to(PET_WINDOW, STATUS_EVENT, payload);
    }
}

/// The unread count the tray shows (`None` while unknown: no envelope).
pub fn set_unread<R: Runtime>(app: &AppHandle<R>, count: Option<u32>) {
    update(app, |s| s.unread = count.unwrap_or(0));
}

/// The Lerneinheit timer changed.
pub fn set_timer<R: Runtime>(app: &AppHandle<R>, timer: Option<&TimerSnapshot>) {
    update(app, |s| s.follow_timer(timer));
}

/// Dictation started or stopped listening.
pub fn set_listening<R: Runtime>(app: &AppHandle<R>, listening: bool) {
    update(app, |s| s.listening = listening);
}

/// A tool run the person started finished; `route` opens its result.
pub fn run_finished<R: Runtime>(app: &AppHandle<R>, succeeded: bool, route: Option<String>) {
    if let Some(state) = app.try_state::<NibPet>() {
        *lock(&state.last_result) = route;
    }
    update(app, |s| {
        s.runs_finished = s.runs_finished.saturating_add(1);
        s.last_run_failed = !succeeded;
    });
}

/// The equipped skin, from the poller (`equipped_outfit`).
pub fn set_skin<R: Runtime>(app: &AppHandle<R>, slug: Option<&str>) {
    let skin = known_skin(slug);
    update(app, |s| s.skin = skin);
}

/// The platform's switch, from the poller. Opens or closes the window.
pub fn set_offered<R: Runtime>(app: &AppHandle<R>, offered: bool) {
    let Some(state) = app.try_state::<NibPet>() else { return };
    if state.offered.swap(offered, Ordering::SeqCst) != offered {
        sync(app);
    }
}

/// Sign-out: no window until the poller offers Nib again, and nothing of
/// the account left in the status.
pub fn shutdown<R: Runtime>(app: &AppHandle<R>) {
    set_offered(app, false);
    if let Some(state) = app.try_state::<NibPet>() {
        *lock(&state.last_result) = None;
    }
    update(app, |s| *s = PetStatus { wander: true, ..PetStatus::default() });
}

/// Opens or closes the window for the switch and the setting as they are
/// now, and takes the wander setting. Called when either changes. On a
/// blocking thread: building or destroying a window waits for the main
/// thread's event loop.
pub fn sync<R: Runtime>(app: &AppHandle<R>) {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let offered = app.try_state::<NibPet>().is_some_and(|s| s.offered.load(Ordering::SeqCst));
        let (on, walks) = app
            .try_state::<AppStore>()
            .map_or((false, true), |store| (enabled(&store), wander(&store)));
        update(&app, |s| s.wander = walks);
        let result = if wanted(offered, on) { open(&app) } else { close(&app) };
        if let Err(error) = result {
            log::warn!("Nib's desktop window: {error}");
        }
    });
}

/// The pet's „Ausblenden“: turns the setting off, so it stays away after a
/// restart too, and closes the window.
pub fn hide<R: Runtime>(app: &AppHandle<R>) -> AppResult<()> {
    if let Some(store) = app.try_state::<AppStore>() {
        store.set(SETTING_KEY, &false)?;
    }
    sync(app);
    Ok(())
}

/// Where a window `width` wide at `x` may go after a step of `dx`, inside
/// `[left, right)`; `None` when it already stands at that edge.
pub fn step_x(x: i32, width: i32, dx: i32, left: i32, right: i32) -> Option<i32> {
    let target = x.saturating_add(dx).clamp(left, (right - width).max(left));
    (target != x).then_some(target)
}

/// Moves the window `dx` logical pixels along its row, inside the work
/// area of the monitor it is on. `false` when it is at the edge.
pub fn step<R: Runtime>(app: &AppHandle<R>, dx: i32) -> AppResult<bool> {
    let dx = dx.clamp(-MAX_STEP, MAX_STEP);
    let Some(window) = app.get_webview_window(PET_WINDOW) else { return Ok(false) };
    let tauri = |e: tauri::Error| AppError::Internal(e.to_string());
    let Some(monitor) = window.current_monitor().map_err(tauri)? else { return Ok(false) };
    let position = window.outer_position().map_err(tauri)?;
    let size = window.outer_size().map_err(tauri)?;
    let area = monitor.work_area();
    #[allow(clippy::cast_possible_truncation)]
    let scaled = (f64::from(dx) * monitor.scale_factor()).round() as i32;
    let left = area.position.x;
    let right = left.saturating_add(i32::try_from(area.size.width).unwrap_or(i32::MAX));
    let width = i32::try_from(size.width).unwrap_or(i32::MAX);
    let Some(x) = step_x(position.x, width, scaled, left, right) else { return Ok(false) };
    window.set_position(PhysicalPosition::new(x, position.y)).map_err(tauri)?;
    Ok(true)
}

/// Bottom right of the primary monitor's work area.
fn place<R: Runtime>(window: &tauri::WebviewWindow<R>) -> tauri::Result<()> {
    let Some(monitor) = window.primary_monitor()? else { return Ok(()) };
    let area = monitor.work_area();
    let scale = monitor.scale_factor();
    let x = f64::from(area.position.x) + f64::from(area.size.width) - (WIDTH + MARGIN) * scale;
    let y = f64::from(area.position.y) + f64::from(area.size.height) - (HEIGHT + MARGIN) * scale;
    #[allow(clippy::cast_possible_truncation)]
    window.set_position(PhysicalPosition::new(x.round() as i32, y.round() as i32))
}

fn open<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    if app.get_webview_window(PET_WINDOW).is_some() {
        return Ok(());
    }
    let window = WebviewWindowBuilder::new(app, PET_WINDOW, WebviewUrl::App("nib-pet.html".into()))
        .title("Nib")
        .inner_size(WIDTH, HEIGHT)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(false)
        .visible(false)
        .build()?;
    place(&window)?;
    window.show()
}

fn close<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    match app.get_webview_window(PET_WINDOW) {
        Some(window) => window.destroy(),
        None => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::folders::tests::TempDir;
    use crate::store::tests::store_in;

    fn timer(state: TimerState, remaining_seconds: u32) -> TimerSnapshot {
        TimerSnapshot {
            label: String::new(),
            project: None,
            total_minutes: 25,
            remaining_seconds,
            worked_seconds: 900,
            state,
            started_at_ms: 0,
        }
    }

    #[test]
    fn the_settings_are_off_and_walking_until_changed() -> AppResult<()> {
        let dir = TempDir::new();
        let store = store_in(&dir.0);
        assert!(!enabled(&store), "signed out: off");
        store.bind_account(store.epoch(), "alice", "de");
        assert!(!enabled(&store), "off by default");
        assert!(wander(&store), "walks by default");
        store.set(SETTING_KEY, &true)?;
        store.set(WANDER_KEY, &false)?;
        assert!(enabled(&store));
        assert!(!wander(&store));
        assert!(crate::store::web_may_access(SETTING_KEY), "Nib's settings write it");
        assert!(crate::store::web_may_access(WANDER_KEY));
        Ok(())
    }

    #[test]
    fn the_window_needs_the_platform_and_the_person() {
        assert!(wanted(true, true));
        assert!(!wanted(true, false));
        assert!(!wanted(false, true), "Nib off on the platform or for the person");
    }

    #[test]
    fn idle_time_counts_from_the_last_move() {
        let start = Instant::now();
        let mut clock = IdleClock::new(start);
        assert_eq!(clock.observe((10, 10), start), Duration::ZERO);
        let later = start + Duration::from_secs(200);
        assert_eq!(clock.observe((10, 10), later), Duration::from_secs(200));
        assert_eq!(clock.observe((11, 10), later), Duration::ZERO, "moved: awake again");
        let after = later + Duration::from_secs(5);
        assert_eq!(clock.observe((11, 10), after), Duration::from_secs(5));
    }

    #[test]
    fn routes_are_fixed_by_the_core() {
        let pet = NibPet::default();
        assert_eq!(pet.route(OpenTarget::Chat), NIB_ROUTE);
        assert_eq!(pet.route(OpenTarget::Inbox), crate::poller::INBOX_ROUTE);
        assert_eq!(pet.route(OpenTarget::Result), HISTORY_ROUTE, "no run yet: the history");
        *lock(&pet.last_result) = Some("/history/r1".into());
        assert_eq!(pet.route(OpenTarget::Result), "/history/r1");
        for route in [NIB_ROUTE, crate::poller::INBOX_ROUTE, HISTORY_ROUTE] {
            assert!(crate::notify::valid_route(route));
        }
        let parsed: Result<OpenTarget, _> = serde_json::from_str(r#""settings""#);
        assert!(parsed.is_err(), "only the three targets");
    }

    #[test]
    fn a_finished_lerneinheit_counts_once() {
        let mut status = PetStatus::default();
        status.follow_timer(Some(&timer(TimerState::Running, 600)));
        assert_eq!(status.focus, Some(Focus { paused: false, remaining_seconds: 600 }));
        status.follow_timer(Some(&timer(TimerState::Paused, 540)));
        assert_eq!(status.focus, Some(Focus { paused: true, remaining_seconds: 540 }));
        status.follow_timer(Some(&timer(TimerState::Done, 0)));
        assert_eq!((status.focus, status.sessions_done), (None, 1));
        status.follow_timer(None);
        assert_eq!(status.sessions_done, 1, "cleared after done: no second cheer");

        let mut restored = PetStatus::default();
        restored.follow_timer(Some(&timer(TimerState::Done, 0)));
        assert_eq!(restored.sessions_done, 0, "a wrap-up from before the start is no news");
    }

    #[test]
    fn only_skins_the_app_has_show() {
        assert_eq!(known_skin(Some("cyber")), Some("cyber"));
        assert_eq!(known_skin(Some("summer")), Some("summer"));
        assert_eq!(known_skin(Some("winter")), None, "unknown: the standard Nib");
        assert_eq!(known_skin(Some("default")), None);
        assert_eq!(known_skin(None), None);
    }

    #[test]
    fn steps_stay_inside_the_work_area() {
        assert_eq!(step_x(100, 50, 10, 0, 1000), Some(110));
        assert_eq!(step_x(945, 50, 10, 0, 1000), Some(950), "stops at the right edge");
        assert_eq!(step_x(950, 50, 10, 0, 1000), None, "already there");
        assert_eq!(step_x(4, 50, -10, 0, 1000), Some(0));
        assert_eq!(step_x(0, 50, -10, 0, 1000), None);
        assert_eq!(step_x(-1900, 50, 10, -1920, 0), Some(-1890), "a monitor on the left");
    }

    #[test]
    fn the_status_carries_no_content() -> Result<(), serde_json::Error> {
        let status = PetStatus { unread: 2, skin: Some("cyber"), ..PetStatus::default() };
        let json = serde_json::to_value(&status)?;
        let keys: Vec<_> =
            json.as_object().map(|o| o.keys().cloned().collect()).unwrap_or_default();
        assert_eq!(
            keys,
            [
                "focus",
                "lastRunFailed",
                "listening",
                "runsFinished",
                "sessionsDone",
                "skin",
                "unread",
                "wander"
            ]
        );
        Ok(())
    }
}
