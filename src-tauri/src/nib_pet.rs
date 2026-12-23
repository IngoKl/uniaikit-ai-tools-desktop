//! Nib on the desktop: a small transparent window with Nib, always on top,
//! for people who like company while they work in other apps. A toy; it
//! decides nothing and reaches the platform not at all.
//!
//! - It shows while the platform offers Nib (`features.nib`, which includes
//!   the person's own switch; the poller's `NibPetTarget` reports it) and
//!   the person turned it on in Nib's settings (`settings.nib_pet` in the
//!   local store, off by default). Sign-out closes it.
//! - It opens at the bottom right of the work area without taking the
//!   focus and has no taskbar entry; the tray's „Zu Nib wechseln“ gives it
//!   the keyboard ([`focus`]). The person can drag it anywhere, and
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
//! - Nib speaks through a speech bubble the core sends ([`say`]): a kind
//!   (`timer_done`, `timer_running`, `reminder`, an open set), an optional
//!   short text and an optional action whose route stays in the core. The
//!   event [`BUBBLE_EVENT`] carries only the bubble's id and kind; the
//!   window reads the rest with `nib_pet_bubble` (a reminder's title is
//!   personal content, and events are not isolated between windows).
//!   A bubble that waits for the person (`sticky`) is never pushed away by
//!   a passing one. While a bubble or the menu shows, the window grows
//!   ([`expanded_place`]) and stays inside its work area, with Nib on the
//!   same spot.
//! - Nib's own timer (`nib_timer.rs`) shows as `PetStatus.timer`.
//!
//! Its web view (`nib-pet.html`) gets only what it does (capability
//! `nib-pet`): listening to its status and bubbles, the idle seconds,
//! opening Nib's chat, the inbox or the newest result in the main window,
//! a step along its row, hiding itself (which turns the setting off),
//! starting a window drag, reading, closing and acting on its bubble,
//! growing for a bubble or its menu, and Nib's timer. No HTTP, no store,
//! no other command.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use device_query::{DeviceQuery, DeviceState};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, Runtime, WebviewWindowBuilder};

use crate::error::{AppError, AppResult};
use crate::nib_timer::NibTimerSnapshot;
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
/// [`BubbleSignal`] (or `null` when it went), to the pet's window only.
pub const BUBBLE_EVENT: &str = "nib-pet://bubble";
/// `bool` in the local store: the person's reminders (off by default), for
/// appointments, due flashcards and course deadlines, each while the
/// platform offers its feature.
pub const REMINDERS_KEY: &str = "settings.nib_pet_reminders";
/// `u32` in the local store: minutes before an appointment (5, 10, 15, 30).
pub const REMINDER_MINUTES_KEY: &str = "settings.nib_pet_reminder_minutes";
/// The lead times the settings offer; anything else counts as the default.
pub const REMINDER_MINUTES: [u32; 4] = [5, 10, 15, 30];
pub const REMINDER_MINUTES_DEFAULT: u32 = 10;
/// The longest text a bubble shows, in characters.
pub const BUBBLE_TEXT_MAX_CHARS: usize = 140;
/// The route of Nib's chat in the main window.
pub const NIB_ROUTE: &str = "/nib";
/// Where a result opens when the newest one is unknown.
const HISTORY_ROUTE: &str = "/history";
/// Skins with sprites in the app (`src/assets/nib/<slug>/`); any other
/// `equipped_outfit` shows the standard Nib.
const SKINS: [&str; 2] = ["cyber", "summer"];

/// Logical pixels: wide enough for a short bubble above Nib.
const WIDTH: f64 = 168.0;
const HEIGHT: f64 = 176.0;
/// While a bubble or the menu shows: room above Nib for either.
const EXPANDED_WIDTH: f64 = 232.0;
const EXPANDED_HEIGHT: f64 = 368.0;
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

/// Minutes before an appointment that Nib announces it, `None` while the
/// person has not turned reminders on. The flashcard and course-deadline
/// reminders ask only whether it is `Some`.
pub fn reminder_lead(store: &AppStore) -> Option<u32> {
    if !store.read::<bool>(REMINDERS_KEY).unwrap_or(false) {
        return None;
    }
    let minutes = store.read::<u32>(REMINDER_MINUTES_KEY).unwrap_or(REMINDER_MINUTES_DEFAULT);
    Some(if REMINDER_MINUTES.contains(&minutes) { minutes } else { REMINDER_MINUTES_DEFAULT })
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
    /// Nib's own timer while it runs or is paused (`nib_timer.rs`).
    pub timer: Option<Focus>,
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

/// Nib's timer as the pet shows it: a countdown while it runs or is
/// paused; nothing once done (the bubble says it then).
pub fn timer_badge(timer: Option<&NibTimerSnapshot>) -> Option<Focus> {
    timer.and_then(|t| match t.state {
        TimerState::Running => {
            Some(Focus { paused: false, remaining_seconds: t.remaining_seconds })
        }
        TimerState::Paused => Some(Focus { paused: true, remaining_seconds: t.remaining_seconds }),
        TimerState::Done => None,
    })
}

// ---- The speech bubble --------------------------------------------------------

/// What a bubble is about; the window words it (TS `NibPetBubble.kind`, an
/// open set there).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum BubbleKind {
    /// Nib's timer reached 0.
    TimerDone,
    /// Nib's timer was just started (`minutes`).
    TimerRunning,
    /// A calendar appointment: its title as `text`, `minutes` until it
    /// starts (0: now).
    Reminder,
}

/// What the core asks Nib to say.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Say {
    pub kind: BubbleKind,
    /// Shown as is (a title); `None`: the window words the kind.
    pub text: Option<String>,
    pub minutes: Option<u32>,
    /// A route in the main window the bubble opens; it never leaves the core.
    pub action: Option<String>,
    /// Stays until the person closes it (else it goes after a while).
    pub sticky: bool,
}

impl Say {
    pub fn new(kind: BubbleKind) -> Self {
        Self { kind, text: None, minutes: None, action: None, sticky: false }
    }

    #[must_use]
    pub fn sticky(mut self) -> Self {
        self.sticky = true;
        self
    }

    pub fn timer_running(minutes: u32) -> Self {
        Self { minutes: Some(minutes), ..Self::new(BubbleKind::TimerRunning) }
    }

    /// An appointment `minutes` ahead (0: it starts now, and the bubble
    /// waits for the person); a click opens `route`.
    pub fn reminder(title: &str, minutes: u32, route: Option<String>) -> Self {
        Self {
            kind: BubbleKind::Reminder,
            text: Some(title.to_owned()),
            minutes: Some(minutes),
            action: route,
            sticky: minutes == 0,
        }
    }
}

/// A bubble as the pet's window reads it (`nib_pet_bubble`; TS
/// `NibPetBubble`): whether there is an action, never its route.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BubbleView {
    pub id: u64,
    pub kind: BubbleKind,
    pub text: Option<String>,
    pub minutes: Option<u32>,
    pub action: bool,
    pub sticky: bool,
}

/// The [`BUBBLE_EVENT`] payload: that a bubble came, without its text.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct BubbleSignal {
    pub id: u64,
    pub kind: BubbleKind,
}

/// The bubble Nib shows now, if any; pure.
#[derive(Debug, Default)]
pub struct Bubbles {
    next_id: u64,
    current: Option<(u64, Say)>,
}

/// A text as a bubble shows it: one line of words, no control characters,
/// at most [`BUBBLE_TEXT_MAX_CHARS`]; empty is none.
pub fn clean_text(raw: &str) -> Option<String> {
    let words: Vec<&str> = raw.split_whitespace().collect();
    let text: String = words.join(" ").chars().filter(|c| !c.is_control()).collect();
    if text.is_empty() {
        return None;
    }
    if text.chars().count() <= BUBBLE_TEXT_MAX_CHARS {
        return Some(text);
    }
    let cut: String = text.chars().take(BUBBLE_TEXT_MAX_CHARS - 1).collect();
    Some(format!("{}…", cut.trim_end()))
}

impl Bubbles {
    /// Takes a new bubble. `None` while a sticky one waits and this one
    /// would only pass by, or a toast can say it instead (`toasts`: the
    /// person has them on). With toasts off a newer sticky one replaces the
    /// waiting one, or it would never be shown at all.
    pub fn say(&mut self, say: Say, toasts: bool) -> Option<BubbleSignal> {
        if self.current.as_ref().is_some_and(|(_, s)| s.sticky) && (toasts || !say.sticky) {
            return None;
        }
        let say = Say {
            text: say.text.as_deref().and_then(clean_text),
            action: say.action.filter(|route| crate::notify::valid_route(route)),
            ..say
        };
        self.next_id += 1;
        let signal = BubbleSignal { id: self.next_id, kind: say.kind };
        self.current = Some((self.next_id, say));
        Some(signal)
    }

    pub fn current(&self) -> Option<BubbleView> {
        self.current.as_ref().map(|(id, say)| BubbleView {
            id: *id,
            kind: say.kind,
            text: say.text.clone(),
            minutes: say.minutes,
            action: say.action.is_some(),
            sticky: say.sticky,
        })
    }

    /// Closes bubble `id` (an older id changes nothing) and returns it.
    pub fn dismiss(&mut self, id: u64) -> Option<Say> {
        if self.current.as_ref().is_some_and(|(current, _)| *current == id) {
            self.current.take().map(|(_, say)| say)
        } else {
            None
        }
    }

    /// Closes whatever shows; returns it.
    pub fn clear(&mut self) -> Option<Say> {
        self.current.take().map(|(_, say)| say)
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
    bubbles: Mutex<Bubbles>,
    /// While grown: how far (physical px) Nib sits right of the window's
    /// middle, because the work area's edge kept the window from centering.
    expanded: Mutex<Option<i32>>,
}

impl Default for NibPet {
    fn default() -> Self {
        Self {
            offered: AtomicBool::new(false),
            clock: Mutex::new(IdleClock::new(Instant::now())),
            status: Mutex::new(PetStatus { wander: true, ..PetStatus::default() }),
            last_result: Mutex::new(None),
            bubbles: Mutex::new(Bubbles::default()),
            expanded: Mutex::new(None),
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

    pub fn bubble(&self) -> Option<BubbleView> {
        lock(&self.bubbles).current()
    }

    /// Closes bubble `id`; what it was, if it was the current one.
    pub fn dismiss(&self, id: u64) -> Option<Say> {
        lock(&self.bubbles).dismiss(id)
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

/// Nib's timer changed (`nib_timer.rs`).
pub fn set_nib_timer<R: Runtime>(app: &AppHandle<R>, timer: Option<&NibTimerSnapshot>) {
    let badge = timer_badge(timer);
    update(app, |s| s.timer = badge);
}

/// Nib says something in a bubble. `false` when Nib's window is closed or a
/// waiting bubble keeps its place ([`Bubbles::say`]): the caller says it
/// another way, e.g. a toast.
pub fn say<R: Runtime>(app: &AppHandle<R>, say: Say) -> bool {
    if app.get_webview_window(PET_WINDOW).is_none() {
        return false;
    }
    let Some(state) = app.try_state::<NibPet>() else { return false };
    let toasts = app.try_state::<AppStore>().is_none_or(|store| crate::notify::enabled(&store));
    let Some(signal) = lock(&state.bubbles).say(say, toasts) else { return false };
    // Nothing else: the window must not take the focus from other apps.
    let _ = app.emit_to(PET_WINDOW, BUBBLE_EVENT, Some(signal));
    true
}

/// The bubble's action: shows the main window at its route (kept in the
/// core) and closes the bubble.
pub fn act<R: Runtime>(app: &AppHandle<R>, id: u64) -> Option<Say> {
    let say = app.try_state::<NibPet>()?.dismiss(id)?;
    if let Some(route) = say.action.as_deref() {
        crate::notify::open(app, Some(route));
    }
    Some(say)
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
        lock(&state.bubbles).clear();
    }
    let _ = app.emit_to(PET_WINDOW, BUBBLE_EVENT, None::<BubbleSignal>);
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
        crate::tray::set_nib(&app, app.get_webview_window(PET_WINDOW).is_some());
    });
}

/// The tray's „Zu Nib wechseln“: the one time the window takes the focus,
/// because the person asked for it. Its page puts it on Nib (`NibPet.tsx`).
pub fn focus<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window(PET_WINDOW) {
        let _ = window.set_focus();
    }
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

/// A rectangle in physical pixels.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

/// Where a window at `from` goes when it takes the size of `to` (only
/// `to.width`/`to.height` count), so that the bottom middle (where Nib
/// stands) stays put: centered, then moved inside `area`. Returns the
/// place and how far Nib now sits right of the new window's middle.
/// `shift` is the same answer of the growth before, when shrinking back.
pub fn expanded_place(from: Rect, to: Rect, shift: i32, area: Rect) -> (Rect, i32) {
    let middle = from.x + from.width / 2 + shift;
    let bottom = from.y + from.height;
    let ideal_x = middle - to.width / 2;
    let right = (area.x + area.width - to.width).max(area.x);
    let bottom_most = (area.y + area.height - to.height).max(area.y);
    let x = ideal_x.clamp(area.x, right);
    let y = (bottom - to.height).clamp(area.y, bottom_most);
    (Rect { x, y, width: to.width, height: to.height }, ideal_x - x)
}

/// Grows the window for a bubble or the menu, or shrinks it back. Returns
/// how far (logical px) Nib's stage sits right of the window's middle, so
/// Nib stays on the same spot of the screen.
pub fn expand<R: Runtime>(app: &AppHandle<R>, expanded: bool) -> AppResult<i32> {
    let Some(state) = app.try_state::<NibPet>() else { return Ok(0) };
    let Some(window) = app.get_webview_window(PET_WINDOW) else { return Ok(0) };
    let tauri = |e: tauri::Error| AppError::Internal(e.to_string());
    let mut current = lock(&state.expanded);
    if current.is_some() == expanded {
        let scale = window.scale_factor().map_err(tauri)?;
        return Ok(logical(current.unwrap_or(0), scale));
    }
    let Some(monitor) = window.current_monitor().map_err(tauri)? else { return Ok(0) };
    let scale = monitor.scale_factor();
    let position = window.outer_position().map_err(tauri)?;
    let size = window.outer_size().map_err(tauri)?;
    let work = monitor.work_area();
    let as_i32 = |v: u32| i32::try_from(v).unwrap_or(i32::MAX);
    let from = Rect {
        x: position.x,
        y: position.y,
        width: as_i32(size.width),
        height: as_i32(size.height),
    };
    let area = Rect {
        x: work.position.x,
        y: work.position.y,
        width: as_i32(work.size.width),
        height: as_i32(work.size.height),
    };
    let (width, height) =
        if expanded { (EXPANDED_WIDTH, EXPANDED_HEIGHT) } else { (WIDTH, HEIGHT) };
    #[allow(clippy::cast_possible_truncation)]
    let to = Rect {
        x: 0,
        y: 0,
        width: (width * scale).round() as i32,
        height: (height * scale).round() as i32,
    };
    let (place, shift) = expanded_place(from, to, current.unwrap_or(0), area);
    window.set_size(tauri::LogicalSize::new(width, height)).map_err(tauri)?;
    window.set_position(PhysicalPosition::new(place.x, place.y)).map_err(tauri)?;
    *current = expanded.then_some(shift);
    Ok(if expanded { logical(shift, scale) } else { 0 })
}

fn logical(physical: i32, scale: f64) -> i32 {
    #[allow(clippy::cast_possible_truncation)]
    let value = (f64::from(physical) / scale).round() as i32;
    value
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
    let window =
        WebviewWindowBuilder::new(app, PET_WINDOW, crate::window_titles::page(app, "nib-pet.html"))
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
    if let Some(state) = app.try_state::<NibPet>() {
        *lock(&state.expanded) = None;
    }
    place(&window)?;
    window.show()
}

fn close<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    // What it said is gone with it; a timer's end counts as seen.
    let gone = app.try_state::<NibPet>().and_then(|state| lock(&state.bubbles).clear());
    if gone.is_some_and(|say| say.kind == BubbleKind::TimerDone) {
        if let Some(timer) = app.try_state::<crate::nib_timer::NibTimer>() {
            timer.clear_done();
        }
    }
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
                "timer",
                "unread",
                "wander"
            ]
        );
        Ok(())
    }

    #[test]
    fn a_bubble_reaches_the_window_without_its_text() -> Result<(), serde_json::Error> {
        let mut bubbles = Bubbles::default();
        let signal =
            bubbles.say(Say::reminder("Seminar  Statistik\n", 10, Some("/lernen".into())), true);
        let json = serde_json::to_value(signal)?;
        assert_eq!(
            json,
            serde_json::json!({ "id": 1, "kind": "reminder" }),
            "no title in the event"
        );
        let view = serde_json::to_value(bubbles.current())?;
        assert_eq!(
            view,
            serde_json::json!({
                "id": 1, "kind": "reminder", "text": "Seminar Statistik",
                "minutes": 10, "action": true, "sticky": false
            }),
            "the window learns that there is an action, never the route"
        );
        Ok(())
    }

    #[test]
    fn a_waiting_bubble_is_not_pushed_away_by_a_passing_one() {
        let mut bubbles = Bubbles::default();
        let done = bubbles.say(Say::new(BubbleKind::TimerDone).sticky(), true);
        assert_eq!(done.map(|s| s.id), Some(1));
        assert_eq!(bubbles.say(Say::timer_running(5), true), None);
        assert_eq!(bubbles.current().map(|b| b.kind), Some(BubbleKind::TimerDone));
        assert_eq!(
            bubbles.say(Say::reminder("Sprechstunde", 0, None), true),
            None,
            "another one that waits does not replace it either: the caller says it elsewhere"
        );

        assert_eq!(bubbles.dismiss(2), None, "an old id changes nothing");
        assert_eq!(bubbles.dismiss(1).map(|s| s.kind), Some(BubbleKind::TimerDone));
        assert_eq!(bubbles.current(), None);
        assert_eq!(bubbles.say(Say::timer_running(5), true).map(|s| s.id), Some(2));
        assert_eq!(
            bubbles.say(Say::timer_running(10), true).map(|s| s.id),
            Some(3),
            "the newest passing one wins"
        );

        // Toasts off: the bubble is the only place left to say it.
        bubbles.say(Say::new(BubbleKind::TimerDone).sticky(), false);
        assert_eq!(bubbles.say(Say::timer_running(5), false), None);
        assert!(bubbles.say(Say::reminder("Sprechstunde", 0, None), false).is_some());
        assert_eq!(bubbles.current().map(|b| b.kind), Some(BubbleKind::Reminder));
    }

    #[test]
    fn bubble_texts_and_routes_are_cleaned() {
        assert_eq!(clean_text("  \t "), None);
        assert_eq!(clean_text("a\u{7}b  c").as_deref(), Some("ab c"));
        let long = "x".repeat(300);
        let cut = clean_text(&long).unwrap_or_default();
        assert_eq!(cut.chars().count(), BUBBLE_TEXT_MAX_CHARS);
        assert!(cut.ends_with('…'));

        let mut bubbles = Bubbles::default();
        bubbles.say(Say::reminder("Termin", 5, Some("https://evil.example".into())), true);
        assert_eq!(bubbles.current().map(|b| b.action), Some(false), "only routes inside the app");
        bubbles.say(Say::reminder("Termin", 5, Some("/lernen".into())), true);
        assert_eq!(bubbles.dismiss(2).and_then(|s| s.action).as_deref(), Some("/lernen"));
    }

    #[test]
    fn nib_shows_its_timer_while_it_runs() {
        use crate::nib_timer::NibTimerSnapshot;
        let at = |state, remaining_seconds| NibTimerSnapshot {
            state,
            total_minutes: 5,
            remaining_seconds,
        };
        assert_eq!(timer_badge(None), None);
        assert_eq!(
            timer_badge(Some(&at(TimerState::Running, 299))),
            Some(Focus { paused: false, remaining_seconds: 299 })
        );
        assert_eq!(
            timer_badge(Some(&at(TimerState::Paused, 120))),
            Some(Focus { paused: true, remaining_seconds: 120 })
        );
        assert_eq!(timer_badge(Some(&at(TimerState::Done, 0))), None, "done: the bubble says it");
    }

    #[test]
    fn growing_keeps_nib_in_place_and_inside_the_work_area() {
        let area = Rect { x: 0, y: 0, width: 1920, height: 1040 };
        let small = Rect { x: 800, y: 600, width: 168, height: 176 };
        let big = Rect { x: 0, y: 0, width: 232, height: 368 };
        let (grown, shift) = expanded_place(small, big, 0, area);
        assert_eq!((grown, shift), (Rect { x: 768, y: 408, width: 232, height: 368 }, 0));
        let (back, _) =
            expanded_place(grown, Rect { width: 168, height: 176, ..small }, shift, area);
        assert_eq!(back, small, "and back to the same place");

        // At the right edge: the window stops there, Nib moves right inside it.
        let edge = Rect { x: 1920 - 168, ..small };
        let (grown, shift) = expanded_place(edge, big, 0, area);
        assert_eq!((grown.x, shift), (1920 - 232, 32));
        let (back, _) =
            expanded_place(grown, Rect { width: 168, height: 176, ..small }, shift, area);
        assert_eq!(back.x, edge.x, "Nib's spot is kept");

        // Near the top: the window stays below it (Nib moves down a little).
        let top = Rect { y: 50, ..small };
        assert_eq!(expanded_place(top, big, 0, area).0.y, 0);
        // A monitor left of the primary one.
        let left = Rect { x: -1920, y: 0, width: 1920, height: 1040 };
        let (grown, shift) = expanded_place(Rect { x: -1920, ..small }, big, 0, left);
        assert_eq!((grown.x, shift), (-1920, -32));
    }

    #[test]
    fn reminders_are_off_until_turned_on_with_a_known_lead() -> AppResult<()> {
        let dir = TempDir::new();
        let store = store_in(&dir.0);
        store.bind_account(store.epoch(), "alice", "de");
        assert_eq!(reminder_lead(&store), None);
        store.set(REMINDERS_KEY, &true)?;
        assert_eq!(reminder_lead(&store), Some(REMINDER_MINUTES_DEFAULT));
        store.set(REMINDER_MINUTES_KEY, &15)?;
        assert_eq!(reminder_lead(&store), Some(15));
        store.set(REMINDER_MINUTES_KEY, &7)?;
        assert_eq!(reminder_lead(&store), Some(REMINDER_MINUTES_DEFAULT), "unknown: the default");
        assert!(crate::store::web_may_access(REMINDERS_KEY), "Einstellungen writes them");
        assert!(crate::store::web_may_access(REMINDER_MINUTES_KEY));
        Ok(())
    }
}
