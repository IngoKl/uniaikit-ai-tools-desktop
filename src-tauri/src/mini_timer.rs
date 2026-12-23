//! The mini timer: a small always-on-top window with the Lerneinheit's
//! countdown and pause, resume and stop, for people who want the clock in
//! view while they work in other apps.
//!
//! Off by default; the person turns it on in the Lernbegleitung's settings
//! (`settings.learning_mini_timer` in the local store, written by the web
//! view). While it is on, the window shows whenever a timer runs or is
//! paused and closes when the timer ends or is cleared (the wrap-up belongs
//! to the main window and its toast). It opens at the top right of the work
//! area without taking the focus and has no taskbar entry.
//!
//! Its web view (`mini-timer.html`) gets only what it shows and does
//! (capability `learning-timer`): listening to `timer://tick` and
//! `timer://state` (emitted to this window by name, as to `main`) and the
//! commands `timer_state`, `timer_pause`, `timer_resume` and `timer_stop`,
//! which run the core's one timer exactly as the card and the tray do. No
//! HTTP, no store, no other command, no window control. (Its listen
//! permission could also hear events emitted to `main`; they carry nothing
//! sensitive, see `.claude/rules/rust-core.md`.)

use tauri::{AppHandle, Manager, PhysicalPosition, Runtime, WebviewUrl, WebviewWindowBuilder};

use crate::store::AppStore;
use crate::timer::{TimerSnapshot, TimerState, Timers};

/// The window's label; its capability is `capabilities/learning-timer.json`.
pub const MINI_WINDOW: &str = "learning-timer";
/// `bool` in the local store, off unless the person turned it on.
pub const SETTING_KEY: &str = "settings.learning_mini_timer";

const WIDTH: f64 = 232.0;
const HEIGHT: f64 = 112.0;
/// Distance from the work area's top right corner, in logical pixels.
const MARGIN: f64 = 16.0;

/// Whether the person turned the mini timer on (off by default and while
/// nobody is signed in).
pub fn enabled(store: &AppStore) -> bool {
    store.read::<bool>(SETTING_KEY).unwrap_or(false)
}

/// Whether the window should be open: turned on and a timer running or
/// paused.
pub fn wanted(enabled: bool, timer: Option<&TimerSnapshot>) -> bool {
    enabled && timer.is_some_and(|t| matches!(t.state, TimerState::Running | TimerState::Paused))
}

/// Top right of the primary monitor's work area.
fn place<R: Runtime>(window: &tauri::WebviewWindow<R>) -> tauri::Result<()> {
    let Some(monitor) = window.primary_monitor()? else { return Ok(()) };
    let area = monitor.work_area();
    let scale = monitor.scale_factor();
    let x = f64::from(area.position.x) + f64::from(area.size.width) - (WIDTH + MARGIN) * scale;
    let y = f64::from(area.position.y) + MARGIN * scale;
    #[allow(clippy::cast_possible_truncation)]
    window.set_position(PhysicalPosition::new(x.round() as i32, y.round() as i32))
}

fn open<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    if app.get_webview_window(MINI_WINDOW).is_some() {
        return Ok(());
    }
    let window =
        WebviewWindowBuilder::new(app, MINI_WINDOW, WebviewUrl::App("mini-timer.html".into()))
            .title(crate::window_titles::current(app, MINI_WINDOW))
            .inner_size(WIDTH, HEIGHT)
            .resizable(false)
            .maximizable(false)
            .minimizable(false)
            .decorations(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .focused(false)
            .visible(false)
            .build()?;
    place(&window)?;
    window.show()
}

fn close<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    match app.get_webview_window(MINI_WINDOW) {
        Some(window) => window.destroy(),
        None => Ok(()),
    }
}

/// Opens or closes the window for `timer`. Called on every change of the
/// timer (with the timer's lock held, so changes keep their order) and when
/// the setting changes. Failures are logged: the timer works without it.
///
/// Never call this (nor `TimerSink::changed`, which calls it) on the main
/// thread: building or destroying a window waits for the main thread's
/// event loop, so it would dead-lock there, and with the timer's lock held
/// it would also stall every other timer call. Timer commands and the tray
/// items run the timer on `spawn_blocking` for that reason.
pub fn sync<R: Runtime>(app: &AppHandle<R>, timer: Option<&TimerSnapshot>) {
    let on = app.try_state::<AppStore>().is_some_and(|store| enabled(&store));
    let result = if wanted(on, timer) { open(app) } else { close(app) };
    if let Err(error) = result {
        log::warn!("mini timer window: {error}");
    }
}

/// After the setting changed: shows or closes the window for the timer as
/// it is now. Blocks on the timer (and the window), so call it off the
/// main thread.
pub fn refresh<R: Runtime>(app: &AppHandle<R>) {
    let Some(timers) = app.try_state::<Timers>() else { return };
    let timer = timers.state();
    sync(app, timer.as_ref());
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::folders::tests::TempDir;
    use crate::store::tests::store_in;

    fn timer(state: TimerState) -> TimerSnapshot {
        TimerSnapshot {
            label: String::new(),
            project: None,
            total_minutes: 25,
            remaining_seconds: 600,
            worked_seconds: 900,
            state,
            started_at_ms: 0,
        }
    }

    #[test]
    fn the_setting_is_off_until_turned_on() -> crate::error::AppResult<()> {
        let dir = TempDir::new();
        let store = store_in(&dir.0);
        assert!(!enabled(&store), "signed out: off");
        store.bind_account(store.epoch(), "alice", "de");
        assert!(!enabled(&store), "off by default");
        store.set(SETTING_KEY, &true)?;
        assert!(enabled(&store));
        store.set(SETTING_KEY, &false)?;
        assert!(!enabled(&store));
        assert!(crate::store::web_may_access(SETTING_KEY), "the settings view writes it");
        Ok(())
    }

    #[test]
    fn the_window_shows_only_for_a_live_timer_when_turned_on() {
        assert!(wanted(true, Some(&timer(TimerState::Running))));
        assert!(wanted(true, Some(&timer(TimerState::Paused))));
        assert!(!wanted(true, Some(&timer(TimerState::Done))), "the wrap-up is the main window's");
        assert!(!wanted(true, None));
        assert!(!wanted(false, Some(&timer(TimerState::Running))));
    }
}
