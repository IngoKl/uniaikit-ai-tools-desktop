//! The quick bar: a small always-on-top window that a global shortcut
//! brings up over any app — pick a tool, fill its form, run it, copy or save
//! the result — without going to the main window.
//!
//! - It is offered while the platform's switch `features.quick_bar` is on
//!   for the person (the poller's `QuickBarTarget` reports it) and the
//!   person has not turned it off in Einstellungen (`settings.quick_bar`,
//!   on by default). Only then is the shortcut registered.
//! - The shortcut is one of [`SHORTCUTS`] (`settings.quick_bar_shortcut`);
//!   combos only, through the global-shortcut plugin (`RegisterHotKey`), so
//!   a combo another app holds is refused (`shortcut_taken`).
//! - The window (`quick-bar.html`) is built the first time it is asked for
//!   and then only hidden and shown again, so a run keeps going while it is
//!   out of sight. Closing it hides it too; sign-out destroys it.
//! - Its web view gets the session and the instance's HTTP scope like the
//!   main window (`lib.rs`), and from the commands only what a tool run
//!   needs (capability `quick-bar`): app info, the access token, opening
//!   links, saving a result. No folders, no store writes, no timer, no
//!   dictation, no sign-in or sign-out.

use std::str::FromStr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, PoisonError};

use tauri::{AppHandle, Emitter, Manager, Runtime, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

use crate::error::{AppError, AppResult};
use crate::store::AppStore;

/// The window's label; its capability is `capabilities/quick-bar.json`.
pub const QUICK_BAR_WINDOW: &str = "quick-bar";
/// `bool` in the local store: the quick bar on (default) or off.
pub const ENABLED_KEY: &str = "settings.quick_bar";
/// `String` in the local store: one of [`SHORTCUTS`].
pub const SHORTCUT_KEY: &str = "settings.quick_bar_shortcut";
/// Emitted to the quick bar's window each time it is shown, so the view
/// can put the focus into its search field. Carries nothing.
pub const SHOWN_EVENT: &str = "quickbar://shown";

/// The combos the settings offer; the first is the default. None of them
/// types a character with `AltGr` on a German keyboard or is a Windows shortcut.
pub const SHORTCUTS: [&str; 3] = ["Ctrl+Alt+Space", "Ctrl+Shift+Space", "Ctrl+Shift+U"];

const WIDTH: f64 = 680.0;
const HEIGHT: f64 = 560.0;

/// The shortcut the person chose, or `None` while they turned the quick
/// bar off. An unknown stored value falls back to the default.
pub fn chosen(store: &AppStore) -> Option<&'static str> {
    if !store.read::<bool>(ENABLED_KEY).unwrap_or(true) {
        return None;
    }
    let stored = store.read::<String>(SHORTCUT_KEY);
    Some(
        stored
            .and_then(|value| SHORTCUTS.into_iter().find(|known| *known == value))
            .unwrap_or(SHORTCUTS[0]),
    )
}

/// A combo as Windows names its keys: „Strg+Alt+Leertaste“.
pub fn display_name(shortcut: &str, english: bool) -> String {
    if english {
        return shortcut.to_owned();
    }
    shortcut
        .split('+')
        .map(|key| match key {
            "Ctrl" => "Strg",
            "Shift" => "Umschalt",
            "Space" => "Leertaste",
            other => other,
        })
        .collect::<Vec<_>>()
        .join("+")
}

/// The tray's entry: „Schnellleiste öffnen (Strg+Alt+Leertaste)“.
fn tray_label(shortcut: &str, english: bool) -> String {
    let keys = display_name(shortcut, english);
    if english {
        format!("Open quick bar ({keys})")
    } else {
        format!("Schnellleiste öffnen ({keys})")
    }
}

/// Managed state: whether the platform offers the quick bar and which
/// shortcut is registered.
#[derive(Default)]
pub struct QuickBar {
    offered: AtomicBool,
    registered: Mutex<Option<(&'static str, Shortcut)>>,
}

impl QuickBar {
    fn registered(&self) -> std::sync::MutexGuard<'_, Option<(&'static str, Shortcut)>> {
        self.registered.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// The platform's switch, from the poller. Registers or drops the shortcut.
pub fn set_offered<R: Runtime>(app: &AppHandle<R>, offered: bool) {
    let Some(state) = app.try_state::<QuickBar>() else { return };
    if state.offered.swap(offered, Ordering::SeqCst) == offered {
        return;
    }
    if let Err(error) = sync(app) {
        log::info!("the quick bar's shortcut: {error}");
    }
    if !offered {
        close(app);
    }
}

/// Registers the shortcut the settings ask for, or none. Called when the
/// platform's switch changes and when the person changes the settings.
/// `shortcut_taken` when another app holds the combo; nothing is
/// registered then.
pub fn sync<R: Runtime>(app: &AppHandle<R>) -> AppResult<()> {
    let Some(state) = app.try_state::<QuickBar>() else { return Ok(()) };
    let store = app.try_state::<AppStore>();
    let wanted = if state.offered.load(Ordering::SeqCst) {
        store.as_ref().and_then(|store| chosen(store))
    } else {
        None
    };
    let english = store
        .as_ref()
        .and_then(|store| store.account())
        .is_some_and(|account| account.locale.starts_with("en"));
    crate::tray::set_quick_bar(app, wanted.map(|name| tray_label(name, english)));
    let mut registered = state.registered();
    if registered.as_ref().map(|(name, _)| *name) == wanted {
        return Ok(());
    }
    if let Some((_, shortcut)) = registered.take() {
        if let Err(error) = app.global_shortcut().unregister(shortcut) {
            log::warn!("cannot unregister the quick bar's shortcut: {error}");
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
            log::info!("the quick bar's shortcut cannot be registered: {error}");
            AppError::ShortcutTaken
        })?;
    *registered = Some((name, shortcut));
    Ok(())
}

/// Sign-out: no shortcut, no window, until the poller offers it again.
pub fn shutdown<R: Runtime>(app: &AppHandle<R>) {
    set_offered(app, false);
}

/// Shows the quick bar, or hides it when it is in front. Builds the window
/// on a blocking thread: building waits for the main thread's event loop,
/// which runs this handler.
pub fn toggle<R: Runtime>(app: &AppHandle<R>) {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if let Err(error) = toggle_now(&app) {
            log::warn!("quick bar window: {error}");
        }
    });
}

/// Shows the quick bar (from the tray); never hides it.
pub fn show<R: Runtime>(app: &AppHandle<R>) {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if let Err(error) = open(&app) {
            log::warn!("quick bar window: {error}");
        }
    });
}

fn toggle_now<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    if let Some(window) = app.get_webview_window(QUICK_BAR_WINDOW) {
        if window.is_visible()? && window.is_focused()? {
            return window.hide();
        }
    }
    open(app)
}

fn open<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    let offered = app.try_state::<QuickBar>().is_some_and(|s| s.offered.load(Ordering::SeqCst));
    if !offered {
        return Ok(());
    }
    let window = if let Some(window) = app.get_webview_window(QUICK_BAR_WINDOW) {
        window
    } else {
        WebviewWindowBuilder::new(app, QUICK_BAR_WINDOW, WebviewUrl::App("quick-bar.html".into()))
            .title("UniAiKit – Schnellleiste")
            .inner_size(WIDTH, HEIGHT)
            .resizable(false)
            .maximizable(false)
            .minimizable(false)
            .decorations(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .visible(false)
            .build()?
    };
    if !window.is_visible()? {
        window.center()?;
    }
    window.show()?;
    window.set_focus()?;
    window.emit_to(QUICK_BAR_WINDOW, SHOWN_EVENT, ())
}

/// Destroys the window (switch off, sign-out); on a blocking thread, as
/// destroying waits for the main thread.
fn close<R: Runtime>(app: &AppHandle<R>) {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(window) = app.get_webview_window(QUICK_BAR_WINDOW) {
            if let Err(error) = window.destroy() {
                log::warn!("cannot close the quick bar: {error}");
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::folders::tests::TempDir;
    use crate::store::tests::store_in;

    #[test]
    fn on_by_default_with_the_first_shortcut() {
        let dir = TempDir::new();
        let store = store_in(&dir.0);
        store.bind_account(store.epoch(), "alice", "de");
        assert_eq!(chosen(&store), Some("Ctrl+Alt+Space"));
        assert!(crate::store::web_may_access(ENABLED_KEY), "the settings view writes it");
        assert!(crate::store::web_may_access(SHORTCUT_KEY), "the settings view writes it");
    }

    #[test]
    fn the_settings_choose_or_turn_it_off() -> AppResult<()> {
        let dir = TempDir::new();
        let store = store_in(&dir.0);
        store.bind_account(store.epoch(), "alice", "de");
        store.set(SHORTCUT_KEY, &"Ctrl+Shift+U")?;
        assert_eq!(chosen(&store), Some("Ctrl+Shift+U"));
        store.set(SHORTCUT_KEY, &"Alt+F4")?;
        assert_eq!(chosen(&store), Some("Ctrl+Alt+Space"), "only offered combos");
        store.set(ENABLED_KEY, &false)?;
        assert_eq!(chosen(&store), None);
        Ok(())
    }

    #[test]
    fn combos_read_as_windows_names_them() {
        assert_eq!(display_name("Ctrl+Alt+Space", false), "Strg+Alt+Leertaste");
        assert_eq!(display_name("Ctrl+Shift+U", false), "Strg+Umschalt+U");
        assert_eq!(display_name("Ctrl+Shift+Space", true), "Ctrl+Shift+Space");
        assert_eq!(
            tray_label("Ctrl+Alt+Space", false),
            "Schnellleiste öffnen (Strg+Alt+Leertaste)"
        );
    }

    #[test]
    fn every_offered_combo_parses() {
        for name in SHORTCUTS {
            assert!(Shortcut::from_str(name).is_ok(), "{name}");
        }
    }
}
