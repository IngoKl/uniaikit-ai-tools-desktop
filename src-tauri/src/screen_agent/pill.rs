//! The agent pill: Nibdive's small always-on-top window, where
//! the person types the task, watches the agent work, confirms what needs a
//! yes and reads what it says. It is modeled on the dictation overlay
//! (`dictation/overlay.rs`) and the quick bar's shortcut (`quick_bar.rs`).
//!
//! - **Offered** while the platform's switch `features.computer_use` is on
//!   for the person (the poller's `ComputerUseTarget` reports it) and the
//!   person turned the agent on in Einstellungen (`settings.desktop_agent`,
//!   **off** by default). Only then is the shortcut registered.
//! - **The shortcut** is one of [`SHORTCUTS`] (`settings.desktop_agent_shortcut`,
//!   default `Ctrl+Alt+K`); combos only, through the global-shortcut plugin,
//!   so a combo another app holds is refused (`shortcut_taken`). It opens
//!   the pill in the input state, or hides it again while it waits for input.
//! - **The window** (`agent-pill`, `agent-pill.html`) is built when the
//!   agent becomes available (outside any event handler: building one inside
//!   a handler can dead-lock on Windows), shown and hidden afterwards and
//!   placed where `settings.desktop_agent_position` says (the dictation
//!   overlay's positions, bottom center by default) on the monitor under the
//!   cursor. It is transparent, without decorations and taskbar entry,
//!   always on top and excluded from capture (`content_protected`), so the
//!   model never sees it. The window-state plugin must not track it
//!   (`lib.rs`). A sign-out destroys it: its web view holds the person's
//!   tasks and answers.
//! - **States** ([`PillState`]) decide width, least height and focus; the
//!   pill's web view reports how tall its content is and the window grows
//!   to it, up to [`MAX_FIT_HEIGHT`] ([`MAX_CONFIRM_HEIGHT`] for a question;
//!   a longer question scrolls above its buttons, so it is never cut off). States: `input` and `notice`
//!   take the focus (a text field), and so do `done` and `done_details` (the
//!   agent has finished, so taking the focus from the app is harmless and
//!   their buttons and step log must be reachable by keyboard); `working`
//!   and `confirm` are not focusable (`WS_EX_NOACTIVATE`,
//!   `set_focusable(false)`) so a click on their buttons never takes the
//!   focus from the app the agent works on. Resizing keeps the pill's
//!   anchored edges where they were (bottom positions grow upward) and
//!   inside the work area.
//! - **Giving the focus back.** The task field takes the keyboard focus, and
//!   switching the pill to not focusable does not give it away. The pill
//!   remembers the window that was in front before it took the focus and, when
//!   a task starts while the pill still holds it, puts that window in front
//!   again ([`hand_back`]), so the model sees and types into the person's app.
//!   While it waits for a task it keeps looking ([`follow_focus`]): the
//!   window is the last one the person was in.
//! - **Under the pill.** The model does not see the pill, so it may aim at
//!   what lies beneath. For a mouse step on such a point the pill lets the
//!   pointer through, and takes it again right after ([`reaching_under`]);
//!   it stays where it is, and Stopp is clickable between the steps.
//! - **Esc Esc.** While a task runs (`working`, `working_say`, `confirm`) the
//!   core listens for two presses of Escape ([`guard::EscWatcher`]): it stops
//!   the agent, removes the ink and emits the payload-less `agent-pill:stop`,
//!   on which the pill ends the turn. Hiding the pill emits it too. The event
//!   can only stop something, so it needs no answer pulled from the core.
//! - **Confirm keys.** While a confirmation is pending, Ctrl+Alt+Y / N are
//!   registered; the handler records the answer here and emits the
//!   payload-less `agent-pill:confirm-key`; the pill pulls (and clears) the
//!   answer with `agent_pill_confirm_key`. The event alone carries no
//!   authority: any listening window could emit one, none other may pull.
//! - **Its web view** gets the session and the instance's HTTP scope like
//!   the quick bar (`lib.rs`) to start the turn and read its stream, and
//!   from the commands only `screen_execute`, `screen_stop`,
//!   `agent_pill_set_state`, `agent_pill_hide`, `agent_pill_messages`,
//!   `agent_pill_confirm_key`, `agent_pill_notice_seen`,
//!   `agent_pill_mark_notice_seen`, `agent_ink_clear` and `agent_ink_preview`
//!   (capability `agent-pill`); no store access beyond its notice flag. The
//!   events it hears carry nothing: `agent-pill:shown`, `agent-pill:changed`,
//!   `agent-pill:confirm-key` and `agent-pill:stop`.

use std::str::FromStr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, PoisonError};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, Runtime, WebviewUrl,
    WebviewWindowBuilder,
};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

use super::guard::EscWatcher;
use super::ink;
use super::ScreenAgent;
use crate::dictation::overlay::{corner, OverlayPosition};
use crate::error::{AppError, AppResult};
use crate::folders::{ToolCode, ToolError};
use crate::store::{keys, AppStore};

/// The window's label; its capability is `capabilities/agent-pill.json`.
pub const PILL_WINDOW: &str = "agent-pill";
/// Emitted to the pill when the `say` texts or the ink's labels changed.
/// Carries nothing: the pill pulls `agent_pill_messages`.
pub const CHANGED_EVENT: &str = "agent-pill:changed";
/// Emitted to the pill each time the shortcut shows it, so the view can
/// start a new task and focus its field. Carries nothing.
pub const SHOWN_EVENT: &str = "agent-pill:shown";
/// Emitted to the pill when the person pressed [`CONFIRM_YES`] / [`CONFIRM_NO`]
/// while a confirmation is pending. Carries nothing and decides nothing: the
/// pill pulls the recorded answer with `agent_pill_confirm_key`.
pub const CONFIRM_KEY_EVENT: &str = "agent-pill:confirm-key";
/// Emitted to the pill when the core stopped the agent itself: the person
/// pressed Esc twice while a task runs, or the pill was hidden. Carries
/// nothing; the agent is already stopped then.
pub const STOP_EVENT: &str = "agent-pill:stop";
/// The temporary shortcuts while a confirmation is pending: the pill cannot
/// take the focus then, so the keyboard answers through these (`AltGr`+Y/N
/// type nothing on a German layout).
pub const CONFIRM_YES: &str = "Ctrl+Alt+Y";
pub const CONFIRM_NO: &str = "Ctrl+Alt+N";

/// The tallest the pill grows to fit its content (logical px).
pub const MAX_FIT_HEIGHT: f64 = 360.0;
/// The same for a confirmation: the person answers for every action the
/// question names, so it gets room before it has to scroll.
pub const MAX_CONFIRM_HEIGHT: f64 = 480.0;

/// The combos the settings offer; the first is the default. None of them
/// types a character with `AltGr` on a German keyboard or is a Windows shortcut.
pub const SHORTCUTS: [&str; 3] = ["Ctrl+Alt+K", "Ctrl+Alt+J", "Ctrl+Alt+G"];

/// What the pill shows; decides its size and whether it takes the focus.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PillState {
    /// The task field.
    #[default]
    Input,
    /// The task field with the first-use notice (shown once); takes the focus.
    Notice,
    /// The agent works: activity line and Stopp.
    Working,
    /// The agent works and its last `say` text shows above the activity line.
    WorkingSay,
    /// A step needs the person's yes.
    Confirm,
    /// The result, short.
    Done,
    /// The result with its details.
    DoneDetails,
}

impl PillState {
    /// The window's logical width and least height in this state.
    pub const fn size(self) -> (f64, f64) {
        match self {
            Self::Input => (560.0, 56.0),
            Self::Notice => (560.0, 176.0),
            Self::Working => (360.0, 60.0),
            Self::WorkingSay => (360.0, 124.0),
            Self::Confirm => (420.0, 136.0),
            Self::Done => (420.0, 80.0),
            Self::DoneDetails => (420.0, 320.0),
        }
    }

    /// The logical size for content `content` px tall (the pill's own
    /// measure): at least [`Self::size`], at most [`MAX_FIT_HEIGHT`]
    /// ([`MAX_CONFIRM_HEIGHT`] for a confirmation). The
    /// details keep their size; their log scrolls. A missing or unusable
    /// measure keeps the least size.
    pub fn fitted(self, content: Option<f64>) -> (f64, f64) {
        let (width, least) = self.size();
        let most = if self == Self::Confirm { MAX_CONFIRM_HEIGHT } else { MAX_FIT_HEIGHT };
        let height = match content {
            Some(h) if h.is_finite() && self != Self::DoneDetails => {
                h.ceil().clamp(least, most.max(least))
            }
            _ => least,
        };
        (width, height)
    }

    /// Whether the window may take the keyboard focus: the task field and
    /// the finished states (the agent no longer works on another app).
    pub const fn focusable(self) -> bool {
        matches!(self, Self::Input | Self::Notice | Self::Done | Self::DoneDetails)
    }

    /// Whether a task runs: Nibdive works or asks.
    pub const fn acting(self) -> bool {
        matches!(self, Self::Working | Self::WorkingSay | Self::Confirm)
    }

    /// Whether the pill waits for a task (the shortcut then hides it again).
    pub const fn waiting(self) -> bool {
        matches!(self, Self::Input | Self::Notice)
    }
}

/// The windows the pill takes the focus from and gives it back to.
trait Desktop {
    type Window;
    fn foreground(&self) -> Option<Self::Window>;
    fn is_pill(&self, window: &Self::Window) -> bool;
    fn activate(&self, window: &Self::Window);
}

/// Before the pill takes the focus: keeps the window that has it. The pill
/// itself is not one to return to, so the earlier window stays.
fn remember<D: Desktop>(before: &mut Option<D::Window>, desktop: &D) {
    if let Some(front) = desktop.foreground().filter(|front| !desktop.is_pill(front)) {
        *before = Some(front);
    }
}

/// When a task starts, returns the focus the pill still holds. A person who
/// has moved on to another window keeps it.
fn hand_back<D: Desktop>(before: Option<&D::Window>, desktop: &D, from: PillState, to: PillState) {
    let starts = to.acting() && !from.acting();
    if starts && desktop.foreground().is_some_and(|front| desktop.is_pill(&front)) {
        if let Some(window) = before {
            desktop.activate(window);
        }
    }
}

#[cfg(windows)]
type ForeignWindow = winsafe::HWND;
#[cfg(not(windows))]
type ForeignWindow = ();

/// How often a waiting pill looks which window the person is in.
const FOLLOW_EVERY: Duration = Duration::from_millis(200);

/// One look while the pill waits for a task: the person may go to another
/// window and come back before they start. `false` when the pill no longer
/// waits, or is hidden.
fn follow_step<D: Desktop>(
    before: &mut Option<D::Window>,
    desktop: &D,
    state: PillState,
    visible: bool,
) -> bool {
    let waits = visible && state.waiting();
    if waits {
        remember(before, desktop);
    }
    waits
}

/// Keeps the remembered window current on a thread of its own, for as long as
/// the pill waits for a task. Idempotent.
fn follow_focus<R: Runtime>(app: &AppHandle<R>, window: &tauri::WebviewWindow<R>) {
    let Some(pill) = app.try_state::<AgentPill>() else { return };
    let Some(desktop) = PillDesktop::of(window) else { return };
    if pill.following.swap(true, Ordering::SeqCst) {
        return;
    }
    let (app, window) = (app.clone(), window.clone());
    let spawned = std::thread::Builder::new().name("agent-pill-focus".into()).spawn(move || {
        let pill = app.state::<AgentPill>();
        loop {
            // Asked before the lock: the answer comes from the main thread.
            let visible = window.is_visible().unwrap_or(false);
            let state = pill.state();
            if !follow_step(&mut pill.before(), &desktop, state, visible) {
                break;
            }
            std::thread::sleep(FOLLOW_EVERY);
        }
        pill.following.store(false, Ordering::SeqCst);
    });
    if let Err(error) = spawned {
        pill.following.store(false, Ordering::SeqCst);
        log::warn!("agent pill: the focus is not followed: {error}");
    }
}

/// The real desktop, seen from the pill's window.
struct PillDesktop {
    #[cfg(windows)]
    pill: isize,
}

impl PillDesktop {
    #[cfg(windows)]
    fn of<R: Runtime>(window: &tauri::WebviewWindow<R>) -> Option<Self> {
        Some(Self { pill: window.hwnd().ok()?.0 as isize })
    }

    #[cfg(not(windows))]
    fn of<R: Runtime>(_window: &tauri::WebviewWindow<R>) -> Option<Self> {
        None
    }
}

#[cfg(windows)]
impl Desktop for PillDesktop {
    type Window = ForeignWindow;

    fn foreground(&self) -> Option<ForeignWindow> {
        winsafe::HWND::GetForegroundWindow()
    }

    fn is_pill(&self, window: &ForeignWindow) -> bool {
        window.ptr() as isize == self.pill
    }

    fn activate(&self, window: &ForeignWindow) {
        if window.IsWindow() && !window.SetForegroundWindow() {
            log::info!("agent pill: the focus could not be given back");
        }
    }
}

#[cfg(not(windows))]
impl Desktop for PillDesktop {
    type Window = ForeignWindow;

    fn foreground(&self) -> Option<ForeignWindow> {
        None
    }

    fn is_pill(&self, _window: &ForeignWindow) -> bool {
        false
    }

    fn activate(&self, _window: &ForeignWindow) {}
}

/// How long the pill's click-through state gets to take effect before input
/// is sent, and the sent input gets to arrive before the pill takes the
/// pointer again (Windows applies both asynchronously).
const THROUGH_BEFORE: Duration = Duration::from_millis(30);
const THROUGH_AFTER: Duration = Duration::from_millis(150);

/// A window of ours that lies above what the agent operates.
pub trait Cover {
    /// Position and size in physical desktop pixels, if it is on screen.
    fn rect(&self) -> Option<((i32, i32), (u32, u32))>;
    /// Lets the pointer through (`true`) or takes it again; whether that worked.
    fn click_through(&self, on: bool) -> bool;
}

impl<R: Runtime> Cover for tauri::WebviewWindow<R> {
    fn rect(&self) -> Option<((i32, i32), (u32, u32))> {
        if !self.is_visible().unwrap_or(true) {
            return None;
        }
        let at = self.outer_position().ok()?;
        let size = self.outer_size().ok()?;
        Some(((at.x, at.y), (size.width, size.height)))
    }

    fn click_through(&self, on: bool) -> bool {
        self.set_ignore_cursor_events(on)
            .map_err(|error| log::warn!("agent pill: click-through: {error}"))
            .is_ok()
    }
}

/// Whether `point` lies within `margin` pixels of the rectangle.
fn near(rect: ((i32, i32), (u32, u32)), point: (i32, i32), margin: i32) -> bool {
    let ((x, y), (w, h)) = rect;
    let inside = |at: i32, from: i32, size: u32| {
        let low = i64::from(from) - i64::from(margin);
        let high = i64::from(from) + i64::from(size) + i64::from(margin);
        (low..high).contains(&i64::from(at))
    };
    inside(point.0, x, w) && inside(point.1, y, h)
}

/// Takes the pointer again when dropped.
struct TakeBack<'a>(&'a dyn Cover);

impl Drop for TakeBack<'_> {
    fn drop(&mut self) {
        self.0.click_through(false);
    }
}

/// Runs `act`, which sends mouse input to `points`, so that it reaches what
/// lies under `cover`: when a point is within `margin` of the cover, the
/// cover lets the pointer through for that long. `Err` without running `act`
/// when it cannot: the input would hit the cover.
pub fn reaching_under(
    cover: Option<&dyn Cover>,
    points: &[(i32, i32)],
    margin: i32,
    act: impl FnOnce() -> Result<(), ToolError>,
) -> Result<(), ToolError> {
    let under = cover.filter(|cover| {
        cover.rect().is_some_and(|rect| points.iter().any(|point| near(rect, *point, margin)))
    });
    let Some(cover) = under else { return act() };
    // Taken back however `act` ends.
    let _take_back = TakeBack(cover);
    if !cover.click_through(true) {
        return Err(ToolError::new(
            ToolCode::IoError,
            "the target lies under Nibdive's own window, which could not be moved out of the way",
        ));
    }
    std::thread::sleep(THROUGH_BEFORE);
    let result = act();
    std::thread::sleep(THROUGH_AFTER);
    result
}

/// Managed state: whether the platform offers the agent, the registered
/// shortcut and the pill's current state.
#[derive(Default)]
pub struct AgentPill {
    offered: AtomicBool,
    registered: Mutex<Option<(&'static str, Shortcut)>>,
    /// The Ja/Nein shortcuts, registered only while a confirmation is pending.
    confirm_keys: Mutex<Option<(Shortcut, Shortcut)>>,
    /// The answer the person gave with a confirm shortcut, until the pill pulls it.
    confirm_answer: Mutex<Option<bool>>,
    state: Mutex<PillState>,
    /// The Esc Esc watcher, only while a task runs.
    esc: Mutex<Option<EscWatcher>>,
    /// The window that had the focus before the pill took it.
    before: Mutex<Option<ForeignWindow>>,
    /// Whether [`follow_focus`] runs.
    following: AtomicBool,
}

impl AgentPill {
    fn registered(&self) -> std::sync::MutexGuard<'_, Option<(&'static str, Shortcut)>> {
        self.registered.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn state(&self) -> PillState {
        *self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn esc(&self) -> std::sync::MutexGuard<'_, Option<EscWatcher>> {
        self.esc.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn before(&self) -> std::sync::MutexGuard<'_, Option<ForeignWindow>> {
        self.before.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn set(&self, state: PillState) {
        *self.state.lock().unwrap_or_else(PoisonError::into_inner) = state;
        if !state.acting() {
            *self.esc() = None;
        }
    }

    /// Takes over the pill's new state. A task that begins clears an earlier
    /// stop and gets a watcher from `watcher`, which lives until the pill no
    /// longer works or asks. `false`, with nothing changed, when a hidden
    /// pill reports a running task: hiding it stopped that task, and its web
    /// view may not have heard yet.
    fn enter(
        &self,
        state: PillState,
        visible: bool,
        agent: &ScreenAgent,
        watcher: impl FnOnce() -> EscWatcher,
    ) -> bool {
        if state.acting() {
            if !visible {
                return false;
            }
            if !self.state().acting() {
                agent.new_turn();
            }
            self.esc().get_or_insert_with(watcher);
        }
        self.set(state);
        true
    }

    /// Records a confirm shortcut's answer, only while a confirmation is
    /// pending. `true` when it was recorded.
    pub fn record_answer(&self, yes: bool) -> bool {
        if self.state() != PillState::Confirm {
            return false;
        }
        *self.confirm_answer.lock().unwrap_or_else(PoisonError::into_inner) = Some(yes);
        true
    }

    /// The recorded answer, cleared on the way out (`None` when there is
    /// none, or the pill no longer asks).
    pub fn take_answer(&self) -> Option<bool> {
        let answer = self.confirm_answer.lock().unwrap_or_else(PoisonError::into_inner).take();
        answer.filter(|_| self.state() == PillState::Confirm)
    }

    fn clear_answer(&self) {
        *self.confirm_answer.lock().unwrap_or_else(PoisonError::into_inner) = None;
    }
}

/// Whether the person turned the agent on (off by default).
pub fn enabled(store: &AppStore) -> bool {
    store.read::<bool>(keys::DESKTOP_AGENT).unwrap_or(false)
}

/// The shortcut the person chose, or `None` while the agent is off. An
/// unknown stored value falls back to the default.
pub fn chosen(store: &AppStore) -> Option<&'static str> {
    if !enabled(store) {
        return None;
    }
    let stored = store.read::<String>(keys::DESKTOP_AGENT_SHORTCUT);
    Some(
        stored
            .and_then(|value| SHORTCUTS.into_iter().find(|known| *known == value))
            .unwrap_or(SHORTCUTS[0]),
    )
}

/// Where the pill sits (the dictation overlay's choices).
fn position(store: Option<&AppStore>) -> OverlayPosition {
    store
        .and_then(|store| store.read::<OverlayPosition>(keys::DESKTOP_AGENT_POSITION))
        .unwrap_or_default()
}

fn failed(error: &tauri::Error) -> AppError {
    AppError::Internal(format!("agent pill: {error}"))
}

/// A logical size in physical pixels at `scale`.
#[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
fn physical_size((w, h): (f64, f64), scale: f64) -> (u32, u32) {
    ((w * scale).round() as u32, (h * scale).round() as u32)
}

/// Where the top-left corner goes when the window changes from `old` to
/// `new_size` (physical pixels, `old` = position and size) inside `area`
/// (the work area): the edges the position anchors to stay (bottom
/// positions keep their bottom edge, so the pill grows upward; centered
/// ones keep their middle), then the window is pushed inside the area.
pub fn resized_corner(
    anchor: OverlayPosition,
    old: ((i32, i32), (u32, u32)),
    new_size: (u32, u32),
    area: Option<((i32, i32), (u32, u32))>,
) -> (i32, i32) {
    let ((x, y), (w, h)) = (old.0, old.1);
    let (nw, nh) = new_size;
    let (dw, dh) = (i64::from(w) - i64::from(nw), i64::from(h) - i64::from(nh));
    let dx = match anchor {
        OverlayPosition::BottomLeft | OverlayPosition::TopLeft => 0,
        OverlayPosition::BottomRight | OverlayPosition::TopRight => dw,
        OverlayPosition::BottomCenter | OverlayPosition::TopCenter => dw / 2,
    };
    let dy = match anchor {
        OverlayPosition::TopCenter | OverlayPosition::TopLeft | OverlayPosition::TopRight => 0,
        _ => dh,
    };
    let (mut nx, mut ny) = (i64::from(x) + dx, i64::from(y) + dy);
    if let Some(((ax, ay), (aw, ah))) = area {
        let fit = |v: i64, from: i32, room: u32, size: u32| {
            let low = i64::from(from);
            let high = (low + i64::from(room) - i64::from(size)).max(low);
            v.clamp(low, high)
        };
        nx = fit(nx, ax, aw, nw);
        ny = fit(ny, ay, ah, nh);
    }
    (i32::try_from(nx).unwrap_or(x), i32::try_from(ny).unwrap_or(y))
}

fn window<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<tauri::WebviewWindow<R>> {
    if let Some(existing) = app.get_webview_window(PILL_WINDOW) {
        return Ok(existing);
    }
    let (width, height) = PillState::Input.size();
    WebviewWindowBuilder::new(app, PILL_WINDOW, WebviewUrl::App("agent-pill.html".into()))
        .title("Nibdive")
        .inner_size(width, height)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .content_protected(true)
        .focusable(true)
        .visible(false)
        .build()
}

/// Creates the (hidden) window ahead of the first use, outside any event
/// handler: creating a window inside one can dead-lock on Windows.
pub fn prepare<R: Runtime>(app: &AppHandle<R>) {
    if let Err(error) = window(app) {
        log::warn!("agent pill: {error}");
    }
}

/// Moves a freshly shown pill to `anchor` on the monitor under the cursor
/// (else the primary one), sized for `state` at that monitor's scale.
fn place<R: Runtime>(
    window: &tauri::WebviewWindow<R>,
    anchor: OverlayPosition,
    state: PillState,
) -> tauri::Result<()> {
    let monitor = match window
        .cursor_position()
        .ok()
        .and_then(|p| window.monitor_from_point(p.x, p.y).ok().flatten())
    {
        Some(monitor) => Some(monitor),
        None => window.primary_monitor()?,
    };
    let Some(monitor) = monitor else { return Ok(()) };
    let area = monitor.work_area();
    let scale = monitor.scale_factor();
    let size = physical_size(state.size(), scale);
    let (x, y) = corner(
        anchor,
        (area.position.x, area.position.y),
        (area.size.width, area.size.height),
        (f64::from(size.0), f64::from(size.1)),
        scale,
    );
    // Moving onto a monitor with another scale makes Windows resize the
    // window: position, size for that scale, position again.
    window.set_position(PhysicalPosition::new(x, y))?;
    window.set_size(PhysicalSize::new(size.0, size.1))?;
    window.set_position(PhysicalPosition::new(x, y))
}

/// Gives the window the size (fitted to `content`, see [`PillState::fitted`])
/// and focusability of `state`, keeping the anchored edges where they are.
fn reshape<R: Runtime>(
    window: &tauri::WebviewWindow<R>,
    anchor: OverlayPosition,
    state: PillState,
    content: Option<f64>,
) -> tauri::Result<()> {
    let size = physical_size(state.fitted(content), window.scale_factor()?);
    let at = window.outer_position()?;
    let old = window.outer_size()?;
    let area = window.current_monitor()?.map(|monitor| {
        let area = monitor.work_area();
        ((area.position.x, area.position.y), (area.size.width, area.size.height))
    });
    let (x, y) = resized_corner(anchor, ((at.x, at.y), (old.width, old.height)), size, area);
    // `WS_EX_NOACTIVATE` for every state but the input.
    window.set_focusable(state.focusable())?;
    window.set_size(PhysicalSize::new(size.0, size.1))?;
    window.set_position(PhysicalPosition::new(x, y))
}

/// The watcher of a running task: Esc twice stops the agent and tells the pill.
fn esc_watcher<R: Runtime>(app: &AppHandle<R>) -> EscWatcher {
    let own_escape = app.state::<ScreenAgent>().own_escape();
    let app = app.clone();
    EscWatcher::start(own_escape, move || {
        app.state::<ScreenAgent>().stop();
        ink::clear_all(&app);
        let _ = app.emit_to(PILL_WINDOW, STOP_EVENT, ());
    })
}

/// Switches the pill to `state` (size and focusability), `content` px tall
/// as the web view measured it. Called by the pill's web view as its own
/// state or content changes.
pub fn set_state<R: Runtime>(
    app: &AppHandle<R>,
    state: PillState,
    content: Option<f64>,
) -> AppResult<()> {
    let window = window(app).map_err(|e| failed(&e))?;
    let store = app.try_state::<AppStore>();
    reshape(&window, position(store.as_deref()), state, content).map_err(|e| failed(&e))?;
    let desktop = PillDesktop::of(&window);
    if let Some(pill) = app.try_state::<AgentPill>() {
        let from = pill.state();
        if let Some(desktop) = &desktop {
            // A finished task's pill takes the focus below.
            if state.focusable() {
                remember(&mut pill.before(), desktop);
            }
            hand_back(pill.before().as_ref(), desktop, from, state);
        }
        // A new confirmation never sees an answer given to an earlier one.
        if pill.state() != state {
            pill.clear_answer();
        }
        if let Some(agent) = app.try_state::<ScreenAgent>() {
            let visible = window.is_visible().unwrap_or(true);
            if !pill.enter(state, visible, &agent, || esc_watcher(app)) {
                return Ok(());
            }
        }
    }
    confirm_keys(app, state == PillState::Confirm);
    if state.focusable() && window.is_visible().unwrap_or(false) {
        window.set_focus().map_err(|e| failed(&e))?;
    }
    if state.waiting() {
        follow_focus(app, &window);
    }
    Ok(())
}

/// Tells the pill that its messages changed (no payload).
pub fn notify<R: Runtime>(app: &AppHandle<R>) {
    let _ = app.emit_to(PILL_WINDOW, CHANGED_EVENT, ());
}

/// Hides the pill and, with it, the ink; a run that is still going is
/// stopped (an invisible agent must not keep acting).
pub fn hide<R: Runtime>(app: &AppHandle<R>) -> AppResult<()> {
    if let Some(agent) = app.try_state::<ScreenAgent>() {
        agent.stop();
    }
    ink::clear_all(app);
    if let Some(voice) = app.try_state::<super::voice::Voice>() {
        voice.cancel();
    }
    confirm_keys(app, false);
    if let Some(pill) = app.try_state::<AgentPill>() {
        pill.clear_answer();
        pill.set(PillState::Input);
    }
    // A turn that still runs ends too, on the platform as well.
    let _ = app.emit_to(PILL_WINDOW, STOP_EVENT, ());
    match app.get_webview_window(PILL_WINDOW) {
        Some(window) => window.hide().map_err(|e| failed(&e)),
        None => Ok(()),
    }
}

/// Registers (`on`) or drops the Ja/Nein shortcuts of a pending confirmation.
/// Idempotent; a combo another app holds is only logged (the buttons still work).
fn confirm_keys<R: Runtime>(app: &AppHandle<R>, on: bool) {
    let Some(state) = app.try_state::<AgentPill>() else { return };
    let mut keys = state.confirm_keys.lock().unwrap_or_else(PoisonError::into_inner);
    if on == keys.is_some() {
        return;
    }
    if let Some((yes, no)) = keys.take() {
        for shortcut in [yes, no] {
            if let Err(error) = app.global_shortcut().unregister(shortcut) {
                log::warn!("cannot unregister a confirm shortcut: {error}");
            }
        }
        return;
    }
    let register = |name: &str, yes: bool| -> Option<Shortcut> {
        let shortcut = Shortcut::from_str(name).ok()?;
        app.global_shortcut()
            .on_shortcut(shortcut, move |app, _, pressed| {
                if !matches!(pressed.state(), ShortcutState::Pressed) {
                    return;
                }
                // The answer stays in the core; the event only says "look".
                let recorded =
                    app.try_state::<AgentPill>().is_some_and(|pill| pill.record_answer(yes));
                if recorded {
                    let _ = app.emit_to(PILL_WINDOW, CONFIRM_KEY_EVENT, ());
                }
            })
            .map_err(|error| log::info!("the confirm shortcut {name}: {error}"))
            .ok()?;
        Some(shortcut)
    };
    if let (Some(yes), Some(no)) = (register(CONFIRM_YES, true), register(CONFIRM_NO, false)) {
        *keys = Some((yes, no));
    } else {
        // One of them is taken: drop what was registered, keep the buttons.
        for name in [CONFIRM_YES, CONFIRM_NO] {
            if let Ok(shortcut) = Shortcut::from_str(name) {
                let _ = app.global_shortcut().unregister(shortcut);
            }
        }
    }
}

/// The platform's switch, from the poller. Registers or drops the shortcut.
pub fn set_offered<R: Runtime>(app: &AppHandle<R>, offered: bool) {
    let Some(state) = app.try_state::<AgentPill>() else { return };
    if state.offered.swap(offered, Ordering::SeqCst) == offered {
        return;
    }
    if let Err(error) = sync(app) {
        log::info!("the agent pill's shortcut: {error}");
    }
    if !offered {
        if let Err(error) = hide(app) {
            log::warn!("agent pill: {error}");
        }
    }
}

/// Registers the shortcut the settings ask for, or none. Called when the
/// platform's switch changes and when the person changes the settings.
/// `shortcut_taken` when another app holds the combo; nothing is
/// registered then. A window is prepared as soon as the agent is available.
pub fn sync<R: Runtime>(app: &AppHandle<R>) -> AppResult<()> {
    let Some(state) = app.try_state::<AgentPill>() else { return Ok(()) };
    let store = app.try_state::<AppStore>();
    let wanted = if state.offered.load(Ordering::SeqCst) {
        store.as_ref().and_then(|store| chosen(store))
    } else {
        None
    };
    if wanted.is_none()
        && app
            .get_webview_window(PILL_WINDOW)
            .is_some_and(|window| window.is_visible().unwrap_or(false))
    {
        // Turned off while it was showing (or working).
        if let Err(error) = hide(app) {
            log::warn!("agent pill: {error}");
        }
    }
    let mut registered = state.registered();
    if registered.as_ref().map(|(name, _)| *name) == wanted {
        return Ok(());
    }
    if let Some((_, shortcut)) = registered.take() {
        if let Err(error) = app.global_shortcut().unregister(shortcut) {
            log::warn!("cannot unregister the agent's shortcut: {error}");
        }
    }
    let Some(name) = wanted else { return Ok(()) };
    let shortcut = Shortcut::from_str(name)
        .map_err(|_| AppError::Internal(format!("not a shortcut: {name}")))?;
    app.global_shortcut()
        .on_shortcut(shortcut, |app, _, event| {
            if matches!(event.state(), ShortcutState::Pressed) {
                toggle(app);
            }
        })
        .map_err(|error| {
            log::info!("the agent's shortcut cannot be registered: {error}");
            AppError::ShortcutTaken
        })?;
    *registered = Some((name, shortcut));
    drop(registered);
    // Ready before the first press: the handler must not have to build it.
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || prepare(&handle));
    Ok(())
}

/// Sign-out: no shortcut, no window, no ink, until the poller offers the
/// agent again. On a blocking thread: destroying the window waits for the
/// main thread.
pub fn shutdown<R: Runtime>(app: &AppHandle<R>) {
    set_offered(app, false);
    if let Some(ink) = app.try_state::<ink::Ink>() {
        ink.reset();
    }
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(window) = app.get_webview_window(PILL_WINDOW) {
            if let Err(error) = window.destroy() {
                log::warn!("cannot close the agent pill: {error}");
            }
        }
    });
}

/// Shows the pill in the input state, or hides it while it waits for input.
/// On a blocking thread: building a window waits for the main thread's
/// event loop, which runs the shortcut's handler.
fn toggle<R: Runtime>(app: &AppHandle<R>) {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if let Err(error) = toggle_now(&app) {
            log::warn!("agent pill window: {error}");
        }
    });
}

fn toggle_now<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    let waiting = app.try_state::<AgentPill>().is_some_and(|p| p.state().waiting());
    if let Some(window) = app.get_webview_window(PILL_WINDOW) {
        if waiting && window.is_visible()? && window.is_focused()? {
            return window.hide();
        }
    }
    open(app)
}

/// Opens the pill for a new task from the main window (not a toggle).
/// `false` when the platform does not offer the agent. Call it off the
/// main thread: building the window waits for the event loop.
pub fn open_for_task<R: Runtime>(app: &AppHandle<R>) -> AppResult<bool> {
    let offered =
        app.try_state::<AgentPill>().is_some_and(|state| state.offered.load(Ordering::SeqCst));
    if !offered {
        return Ok(false);
    }
    open(app).map_err(|e| failed(&e))?;
    Ok(true)
}

fn open<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    let Some(state) = app.try_state::<AgentPill>() else { return Ok(()) };
    if !state.offered.load(Ordering::SeqCst) {
        return Ok(());
    }
    let window = window(app)?;
    let store = app.try_state::<AppStore>();
    let anchor = position(store.as_deref());
    if let Some(desktop) = PillDesktop::of(&window) {
        remember(&mut state.before(), &desktop);
    }
    if !window.is_visible()? {
        state.set(PillState::Input);
        place(&window, anchor, PillState::Input)?;
        window.set_focusable(true)?;
        window.show()?;
    } else if !state.state().acting() {
        // Back to a new task.
        state.set(PillState::Input);
        reshape(&window, anchor, PillState::Input, None)?;
    }
    if state.state() == PillState::Input {
        window.set_focus()?;
        follow_focus(app, &window);
    }
    window.emit_to(PILL_WINDOW, SHOWN_EVENT, ())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::folders::tests::TempDir;
    use crate::store::tests::store_in;

    fn guard_stopped() -> ToolError {
        crate::screen_agent::guard::stopped()
    }

    #[test]
    fn every_state_has_the_planned_size_and_only_a_working_pill_refuses_focus() {
        assert_eq!(PillState::Input.size(), (560.0, 56.0));
        assert_eq!(PillState::Notice.size(), (560.0, 176.0));
        assert_eq!(PillState::Working.size(), (360.0, 60.0));
        assert_eq!(PillState::WorkingSay.size(), (360.0, 124.0));
        assert_eq!(PillState::Confirm.size(), (420.0, 136.0));
        assert_eq!(PillState::Done.size(), (420.0, 80.0));
        assert_eq!(PillState::DoneDetails.size(), (420.0, 320.0));
        for state in [PillState::Input, PillState::Notice, PillState::Done, PillState::DoneDetails]
        {
            assert!(state.focusable(), "{state:?}");
        }
        for state in [PillState::Working, PillState::WorkingSay, PillState::Confirm] {
            assert!(!state.focusable(), "{state:?}");
        }
        // Only the task field makes the shortcut hide the pill again.
        assert!(PillState::Input.waiting() && PillState::Notice.waiting());
        assert!(!PillState::Done.waiting() && !PillState::Confirm.waiting());
    }

    #[test]
    fn a_confirm_key_counts_only_while_the_pill_asks_and_only_once() {
        let pill = AgentPill::default();
        assert!(!pill.record_answer(true), "no confirmation pending");
        assert_eq!(pill.take_answer(), None);
        pill.set(PillState::Confirm);
        assert!(pill.record_answer(true));
        assert_eq!(pill.take_answer(), Some(true));
        assert_eq!(pill.take_answer(), None, "pulled once, then gone");
        assert!(pill.record_answer(false));
        assert_eq!(pill.take_answer(), Some(false));
        // An answer the pill did not pull before the confirmation ended is void.
        assert!(pill.record_answer(true));
        pill.set(PillState::Working);
        assert_eq!(pill.take_answer(), None);
        pill.set(PillState::Confirm);
        assert!(pill.record_answer(true));
        pill.clear_answer();
        assert_eq!(pill.take_answer(), None);
    }

    /// A pill at the bottom center of a 1920×1080 screen that logs.
    #[derive(Default)]
    struct FakeCover {
        log: std::cell::RefCell<Vec<&'static str>>,
        stuck: bool,
    }

    impl Cover for FakeCover {
        fn rect(&self) -> Option<((i32, i32), (u32, u32))> {
            Some(((780, 900), (360, 60)))
        }
        fn click_through(&self, on: bool) -> bool {
            self.log.borrow_mut().push(if on { "through" } else { "solid" });
            !self.stuck
        }
    }

    fn reach(cover: &FakeCover, points: &[(i32, i32)], margin: i32) -> Result<(), ToolError> {
        reaching_under(Some(cover), points, margin, || {
            cover.log.borrow_mut().push("input");
            Ok(())
        })
    }

    #[test]
    fn input_under_the_pill_passes_through_it() {
        let cover = FakeCover::default();
        assert!(reach(&cover, &[(960, 930)], 0).is_ok());
        assert_eq!(*cover.log.borrow(), ["through", "input", "solid"]);
        // A drag that only ends under it, and a click right next to it that
        // may be aimed into it.
        for (points, margin) in [(vec![(10, 10), (800, 910)], 0), (vec![(960, 890)], 24)] {
            cover.log.borrow_mut().clear();
            assert!(reach(&cover, &points, margin).is_ok());
            assert_eq!(*cover.log.borrow(), ["through", "input", "solid"], "{points:?}");
        }
    }

    #[test]
    fn input_elsewhere_leaves_the_pill_alone() {
        let cover = FakeCover::default();
        for point in [(960, 890), (779, 930), (1140, 930), (-960, 930)] {
            assert!(reach(&cover, &[point], 0).is_ok());
        }
        assert_eq!(*cover.log.borrow(), ["input"; 4]);
    }

    #[test]
    fn nothing_is_sent_when_the_pill_cannot_get_out_of_the_way() {
        let cover = FakeCover { stuck: true, ..FakeCover::default() };
        let error = reach(&cover, &[(960, 930)], 0).err();
        assert_eq!(error.map(|e| e.code), Some(ToolCode::IoError));
        assert_eq!(*cover.log.borrow(), ["through", "solid"]);
    }

    #[test]
    fn the_pill_takes_the_pointer_again_after_a_failed_step() {
        let cover = FakeCover::default();
        let failed = reaching_under(Some(&cover), &[(960, 930)], 0, || Err(guard_stopped()));
        assert!(failed.is_err());
        assert_eq!(*cover.log.borrow(), ["through", "solid"]);
    }

    /// Window 1 is the pill; the others are the person's.
    struct FakeDesktop {
        front: std::cell::Cell<u8>,
    }

    impl Desktop for FakeDesktop {
        type Window = u8;
        fn foreground(&self) -> Option<u8> {
            Some(self.front.get())
        }
        fn is_pill(&self, window: &u8) -> bool {
            *window == 1
        }
        fn activate(&self, window: &u8) {
            self.front.set(*window);
        }
    }

    #[test]
    fn starting_a_task_gives_the_focus_back_to_the_persons_window() {
        let desktop = FakeDesktop { front: std::cell::Cell::new(2) };
        let mut before = None;
        remember(&mut before, &desktop);
        // The pill takes the focus for the task field; asked again, the person's
        // window stays remembered.
        desktop.front.set(1);
        remember(&mut before, &desktop);
        assert_eq!(before, Some(2));
        for from in [PillState::Input, PillState::Notice] {
            desktop.front.set(1);
            hand_back(before.as_ref(), &desktop, from, PillState::Working);
            assert_eq!(desktop.front.get(), 2, "{from:?}");
        }
    }

    #[test]
    fn the_window_to_go_back_to_is_the_last_one_the_person_was_in() {
        let desktop = FakeDesktop { front: std::cell::Cell::new(2) };
        let mut before = None;
        remember(&mut before, &desktop);
        // Opened over one window, the person goes to another and comes back.
        for front in [1, 3, 1] {
            desktop.front.set(front);
            assert!(follow_step(&mut before, &desktop, PillState::Input, true));
        }
        hand_back(before.as_ref(), &desktop, PillState::Input, PillState::Working);
        assert_eq!(desktop.front.get(), 3);
        // A pill that works or is hidden does not look.
        desktop.front.set(4);
        assert!(!follow_step(&mut before, &desktop, PillState::Working, true));
        assert!(!follow_step(&mut before, &desktop, PillState::Input, false));
        assert_eq!(before, Some(3));
    }

    #[test]
    fn the_focus_moves_only_as_a_task_starts_and_only_from_the_pill() {
        let desktop = FakeDesktop { front: std::cell::Cell::new(1) };
        for (from, to) in [
            (PillState::Input, PillState::Notice),
            (PillState::Working, PillState::Confirm),
            (PillState::Confirm, PillState::Working),
            (PillState::Working, PillState::Done),
        ] {
            hand_back(Some(&2), &desktop, from, to);
            assert_eq!(desktop.front.get(), 1, "{from:?} to {to:?}");
        }
        // The person already clicked into another window.
        desktop.front.set(3);
        hand_back(Some(&2), &desktop, PillState::Input, PillState::Working);
        assert_eq!(desktop.front.get(), 3);
    }

    #[test]
    fn esc_is_watched_for_the_whole_task_and_only_then() {
        let pill = AgentPill::default();
        let agent = ScreenAgent::default();
        let started = std::cell::Cell::new(0);
        let enter = |state| {
            pill.enter(state, true, &agent, || {
                started.set(started.get() + 1);
                EscWatcher::watch(|| || false, || {})
            })
        };
        enter(PillState::Input);
        assert!(pill.esc().is_none());
        // Waiting for the model, asking, acting: one watcher throughout.
        for state in [PillState::Working, PillState::Confirm, PillState::WorkingSay] {
            enter(state);
            assert!(pill.esc().is_some(), "{state:?}");
        }
        assert_eq!(started.get(), 1);
        // A stop holds while the task runs; the next task clears it.
        agent.stop();
        enter(PillState::Confirm);
        assert!(agent.begin("r1", || (0, 0), false).is_err());
        enter(PillState::Done);
        assert!(pill.esc().is_none());
        enter(PillState::Working);
        assert_eq!(started.get(), 2);
        assert!(agent.begin("r2", || (0, 0), false).is_ok());
        // Hiding the pill goes through `set`.
        pill.set(PillState::Input);
        assert!(pill.esc().is_none());
    }

    #[test]
    fn a_hidden_pill_cannot_bring_a_stopped_task_back() {
        let pill = AgentPill::default();
        let agent = ScreenAgent::default();
        // Hidden while the task ran: stopped, and back to the task field.
        agent.stop();
        for state in [PillState::Working, PillState::Confirm, PillState::WorkingSay] {
            let taken = pill.enter(state, false, &agent, || EscWatcher::watch(|| || false, || {}));
            assert!(!taken, "{state:?}");
        }
        assert_eq!(pill.state(), PillState::Input);
        assert!(pill.esc().is_none());
        assert!(agent.begin("r1", || (0, 0), false).is_err());
    }

    #[test]
    fn states_read_as_snake_case_from_the_web_view() {
        let read = |text: &str| serde_json::from_str::<PillState>(text).ok();
        assert_eq!(read("\"input\""), Some(PillState::Input));
        assert_eq!(read("\"done_details\""), Some(PillState::DoneDetails));
        assert_eq!(read("\"notice\""), Some(PillState::Notice));
        assert_eq!(read("\"fullscreen\""), None);
        assert_eq!(PillState::default(), PillState::Input);
    }

    #[test]
    fn sizes_follow_the_monitor_scale() {
        assert_eq!(physical_size(PillState::Input.size(), 1.0), (560, 56));
        assert_eq!(physical_size(PillState::Confirm.size(), 1.5), (630, 204));
        assert_eq!(physical_size(PillState::Done.size(), 1.25), (525, 100));
        assert_eq!(physical_size(PillState::DoneDetails.size(), 2.0), (840, 640));
    }

    #[test]
    fn the_pill_grows_to_its_content_within_bounds() {
        // Taller content grows the window; shorter never shrinks it below the state's size.
        assert_eq!(PillState::Notice.fitted(Some(230.4)), (560.0, 231.0));
        assert_eq!(PillState::Done.fitted(Some(40.0)), (420.0, 80.0));
        assert_eq!(PillState::Confirm.fitted(Some(9000.0)), (420.0, MAX_CONFIRM_HEIGHT));
        assert_eq!(PillState::Notice.fitted(Some(9000.0)), (560.0, MAX_FIT_HEIGHT));
        assert_eq!(PillState::Done.fitted(None), PillState::Done.size());
        assert_eq!(PillState::Done.fitted(Some(f64::NAN)), PillState::Done.size());
        // The details keep their size; their log scrolls.
        assert_eq!(PillState::DoneDetails.fitted(Some(900.0)), PillState::DoneDetails.size());
    }

    #[test]
    fn a_bottom_center_pill_grows_upward_around_its_middle() {
        // 1920x1040 work area, 100 %: the input pill sits at the bottom.
        let area = Some(((0, 0), (1920, 1040)));
        let input = ((720, 912), (480, 56));
        let confirm = resized_corner(OverlayPosition::BottomCenter, input, (420, 120), area);
        assert_eq!(confirm, (750, 848), "same middle (960), same bottom (968)");
        let back = resized_corner(
            OverlayPosition::BottomCenter,
            ((750, 848), (420, 120)),
            (480, 56),
            area,
        );
        assert_eq!(back, (720, 912));
    }

    #[test]
    fn the_other_corners_keep_their_own_edges() {
        let area = Some(((0, 0), (1920, 1040)));
        let old = ((1000, 700), (400, 100));
        let new = (500, 200);
        assert_eq!(resized_corner(OverlayPosition::BottomRight, old, new, area), (900, 600));
        assert_eq!(resized_corner(OverlayPosition::BottomLeft, old, new, area), (1000, 600));
        assert_eq!(resized_corner(OverlayPosition::TopLeft, old, new, area), (1000, 700));
        assert_eq!(resized_corner(OverlayPosition::TopRight, old, new, area), (900, 700));
        assert_eq!(resized_corner(OverlayPosition::TopCenter, old, new, area), (950, 700));
    }

    #[test]
    fn the_pill_never_leaves_the_work_area() {
        // A monitor left of the primary one, the pill at its right edge.
        let area = Some(((-1920, 0), (1920, 1040)));
        let old = ((-480, 950), (400, 60));
        let grown = resized_corner(OverlayPosition::BottomRight, old, (420, 320), area);
        assert_eq!(grown, (-500, 690), "right edge kept: -80 -> -80");
        // Anchored low but taller than the room above it: pushed down to the top edge.
        let tall =
            resized_corner(OverlayPosition::TopLeft, ((-1920, 900), (400, 60)), (420, 320), area);
        assert_eq!(tall, (-1920, 720));
        // Without a work area the corner is just anchored.
        assert_eq!(
            resized_corner(OverlayPosition::BottomCenter, ((0, 100), (400, 60)), (500, 100), None),
            (-50, 60)
        );
    }

    #[test]
    fn off_by_default_with_the_first_shortcut_when_on() -> AppResult<()> {
        let dir = TempDir::new();
        let store = store_in(&dir.0);
        store.bind_account(store.epoch(), "alice", "de");
        assert_eq!(chosen(&store), None, "the agent is off until the person turns it on");
        store.set(keys::DESKTOP_AGENT, &true)?;
        assert_eq!(chosen(&store), Some("Ctrl+Alt+K"));
        store.set(keys::DESKTOP_AGENT_SHORTCUT, &"Ctrl+Alt+G")?;
        assert_eq!(chosen(&store), Some("Ctrl+Alt+G"));
        store.set(keys::DESKTOP_AGENT_SHORTCUT, &"Alt+F4")?;
        assert_eq!(chosen(&store), Some("Ctrl+Alt+K"), "only offered combos");
        store.set(keys::DESKTOP_AGENT, &false)?;
        assert_eq!(chosen(&store), None);
        Ok(())
    }

    #[test]
    fn the_settings_view_may_write_the_keys_and_the_position_defaults() -> AppResult<()> {
        for key in [keys::DESKTOP_AGENT, keys::DESKTOP_AGENT_SHORTCUT, keys::DESKTOP_AGENT_POSITION]
        {
            assert!(crate::store::web_may_access(key), "{key}");
        }
        let dir = TempDir::new();
        let store = store_in(&dir.0);
        store.bind_account(store.epoch(), "alice", "de");
        assert_eq!(position(Some(&store)), OverlayPosition::BottomCenter);
        store.set(keys::DESKTOP_AGENT_POSITION, &"top_right")?;
        assert_eq!(position(Some(&store)), OverlayPosition::TopRight);
        store.set(keys::DESKTOP_AGENT_POSITION, &"middle")?;
        assert_eq!(position(Some(&store)), OverlayPosition::BottomCenter, "unknown: default");
        Ok(())
    }

    #[test]
    fn every_offered_combo_parses() {
        for name in SHORTCUTS {
            assert!(Shortcut::from_str(name).is_ok(), "{name}");
        }
    }
}
