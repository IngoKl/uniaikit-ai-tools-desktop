//! The tray icon. Milestone 2 keeps it small:
//! open the window and quit. Credits and running jobs follow in milestone 4.

use std::sync::{Mutex, PoisonError};

use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, Runtime};

pub const MAIN_WINDOW: &str = "main";
const TRAY_ID: &str = "main";
const BASE_TOOLTIP: &str = "UniAiKit";

/// The tray's menu, kept so modules can add their items (`Menu::insert`).
pub struct TrayMenu<R: Runtime>(pub Menu<R>);

/// Lines the tooltip shows under „UniAiKit“, one per module that has
/// something to say (e.g. the Lerneinheit's timer).
#[derive(Default)]
pub struct TrayStatus {
    timer: Mutex<Option<String>>,
    /// „Nachrichten (3)“ while the inbox is on (`poller`).
    inbox: Mutex<Option<String>>,
}

/// Menu id of the inbox entry; it exists only while the inbox is on.
const INBOX_ITEM: &str = "inbox";

/// The inbox entry's text: „Nachrichten“, with the unread count when there is one.
pub fn inbox_label(count: u32) -> String {
    if count == 0 {
        "Nachrichten".to_owned()
    } else {
        format!("Nachrichten ({count})")
    }
}

fn compose_tooltip(status: &TrayStatus) -> String {
    let lines = [&status.timer, &status.inbox]
        .into_iter()
        .filter_map(|line| line.lock().unwrap_or_else(PoisonError::into_inner).clone());
    std::iter::once(BASE_TOOLTIP.to_owned()).chain(lines).collect::<Vec<_>>().join("\n")
}

fn refresh_tooltip<R: Runtime>(app: &AppHandle<R>, status: &TrayStatus) {
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let _ = tray.set_tooltip(Some(compose_tooltip(status)));
    }
}

/// Shows the unread count in the tooltip and the menu („Nachrichten (3)“,
/// which opens the inbox); `None` removes both (inbox off, signed out).
pub fn set_unread<R: Runtime>(app: &AppHandle<R>, count: Option<u32>) {
    let Some(status) = app.try_state::<TrayStatus>() else { return };
    let line = count.map(inbox_label);
    {
        let mut inbox = status.inbox.lock().unwrap_or_else(PoisonError::into_inner);
        if *inbox == line {
            return;
        }
        inbox.clone_from(&line);
    }
    refresh_tooltip(app, &status);
    let Some(menu) = app.try_state::<TrayMenu<R>>() else { return };
    let existing = menu.0.get(INBOX_ITEM);
    match (line, existing) {
        (Some(text), Some(item)) => {
            if let Some(item) = item.as_menuitem() {
                let _ = item.set_text(text);
            }
        }
        (Some(text), None) => match MenuItem::with_id(app, INBOX_ITEM, text, true, None::<&str>) {
            Ok(item) => {
                let _ = menu.0.insert(&item, 0);
            }
            Err(error) => log::warn!("cannot add the inbox entry to the tray: {error}"),
        },
        (None, Some(item)) => {
            let _ = menu.0.remove(&item);
        }
        (None, None) => {}
    }
}

/// Sets the timer's tooltip line (`None` removes it) and shows the tooltip.
pub fn set_timer_line<R: Runtime>(app: &AppHandle<R>, line: Option<String>) {
    let Some(status) = app.try_state::<TrayStatus>() else { return };
    let mut timer = status.timer.lock().unwrap_or_else(PoisonError::into_inner);
    if *timer == line {
        return;
    }
    *timer = line;
    drop(timer);
    refresh_tooltip(app, &status);
}

/// Brings the main window to the front, restoring it from the tray.
pub fn show_main_window<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

pub fn create<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "UniAiKit öffnen", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Beenden", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &quit])?;

    let mut builder = TrayIconBuilder::with_id("main")
        .tooltip("UniAiKit")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => show_main_window(app),
            "quit" => app.exit(0),
            INBOX_ITEM => crate::notify::open(app, Some(crate::poller::INBOX_ROUTE)),
            other => crate::timer::on_tray_menu(app, other),
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?;
    app.manage(TrayMenu(menu));
    app.manage(TrayStatus::default());
    Ok(())
}
