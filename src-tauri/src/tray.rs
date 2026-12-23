//! The tray icon: open the window, the quick bar and quit; the unread
//! count, the credit balance and the running jobs in the tooltip and as
//! menu entries (from the poller: `poller.rs`, `activity.rs`). Its words
//! follow the signed-in account's language, German while there is none.

use std::sync::atomic::{AtomicBool, Ordering};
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
    /// „Aufnahme läuft“ while the meeting recorder records.
    recording: Mutex<Option<String>>,
    timer: Mutex<Option<String>>,
    /// „Posteingang (3)“ while the inbox is on (`poller`).
    inbox: Mutex<Option<String>>,
    /// „Guthaben: 12 Credits“ while the credit system is on (`activity`).
    credits: Mutex<Option<String>>,
    /// „2 Aufträge laufen“ while something runs (`activity`).
    running: Mutex<Option<String>>,
    /// The words are English ([`set_language`]).
    english: AtomicBool,
    /// The count behind the inbox entry, to word it again.
    unread: Mutex<Option<u32>>,
    /// Nib's desktop window is open ([`set_nib`]).
    nib: AtomicBool,
}

/// Menu ids of the entries that come and go; top to bottom as listed.
const RECORDING_ITEM: &str = "recording";
const INBOX_ITEM: &str = "inbox";
const RUNNING_ITEM: &str = "running";
const CREDITS_ITEM: &str = "credits";
const QUICK_BAR_ITEM: &str = "quick_bar";
const NIB_ITEM: &str = "nib";
const OPEN_ITEM: &str = "open";
const QUIT_ITEM: &str = "quit";
/// The route „n Aufträge laufen“ opens.
const HISTORY_ROUTE: &str = "/history";

/// One of the entries that come and go, with its tooltip line.
#[derive(Clone, Copy)]
enum Entry {
    Recording,
    Inbox,
    Running,
    Credits,
    QuickBar,
    Nib,
}

impl Entry {
    const ORDER: [Self; 6] =
        [Self::Recording, Self::Inbox, Self::Running, Self::Credits, Self::QuickBar, Self::Nib];

    fn id(self) -> &'static str {
        match self {
            Self::Recording => RECORDING_ITEM,
            Self::Inbox => INBOX_ITEM,
            Self::Running => RUNNING_ITEM,
            Self::Credits => CREDITS_ITEM,
            Self::QuickBar => QUICK_BAR_ITEM,
            Self::Nib => NIB_ITEM,
        }
    }

    /// The balance is information, not an action.
    fn enabled(self) -> bool {
        !matches!(self, Self::Credits)
    }

    fn line(self, status: &TrayStatus) -> Option<&Mutex<Option<String>>> {
        match self {
            Self::Recording => Some(&status.recording),
            Self::Inbox => Some(&status.inbox),
            Self::Running => Some(&status.running),
            Self::Credits => Some(&status.credits),
            Self::QuickBar | Self::Nib => None,
        }
    }
}

/// The inbox entry's text: „Posteingang“, with the unread count when there is one.
pub fn inbox_label(count: u32, english: bool) -> String {
    let name = if english { "Inbox" } else { "Posteingang" };
    if count == 0 {
        name.to_owned()
    } else {
        format!("{name} ({count})")
    }
}

/// The entry that hands the keyboard to Nib's desktop window.
fn nib_label(english: bool) -> &'static str {
    if english {
        "Go to Nib"
    } else {
        "Zu Nib wechseln"
    }
}

/// The entries that are always there: open the window, and quit.
fn fixed_labels(english: bool) -> [(&'static str, &'static str); 2] {
    if english {
        [(OPEN_ITEM, "Open UniAiKit"), (QUIT_ITEM, "Quit")]
    } else {
        [(OPEN_ITEM, "UniAiKit öffnen"), (QUIT_ITEM, "Beenden")]
    }
}

/// Words the tray's own entries in the account's language (from the poller;
/// German again at sign-out).
pub fn set_language<R: Runtime>(app: &AppHandle<R>, english: bool) {
    let Some(status) = app.try_state::<TrayStatus>() else { return };
    if status.english.swap(english, Ordering::SeqCst) == english {
        return;
    }
    if let Some(menu) = app.try_state::<TrayMenu<R>>() {
        for (id, label) in fixed_labels(english) {
            if let Some(item) = menu.0.get(id) {
                if let Some(item) = item.as_menuitem() {
                    let _ = item.set_text(label);
                }
            }
        }
    }
    let unread = *status.unread.lock().unwrap_or_else(PoisonError::into_inner);
    set_entry(app, Entry::Inbox, unread.map(|count| inbox_label(count, english)));
    set_nib(app, status.nib.load(Ordering::SeqCst));
}

fn compose_tooltip(status: &TrayStatus) -> String {
    // The recording comes first: Windows cuts a long tooltip at its end.
    let lines = [&status.recording, &status.timer, &status.inbox, &status.running, &status.credits]
        .into_iter()
        .filter_map(|line| line.lock().unwrap_or_else(PoisonError::into_inner).clone());
    std::iter::once(BASE_TOOLTIP.to_owned()).chain(lines).collect::<Vec<_>>().join("\n")
}

fn refresh_tooltip<R: Runtime>(app: &AppHandle<R>, status: &TrayStatus) {
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let _ = tray.set_tooltip(Some(compose_tooltip(status)));
    }
}

/// While a recording runs: its state in the tooltip (`line`) and a menu item
/// that ends it (`stop`); `None` removes both.
pub fn set_recording<R: Runtime>(app: &AppHandle<R>, texts: Option<(&str, &str)>) {
    let (line, stop) = texts.unzip();
    set_texts(app, Entry::Recording, line.map(str::to_owned), stop.map(str::to_owned));
}

/// Shows the unread count in the tooltip and the menu („Posteingang (3)“,
/// which opens the inbox); `None` removes both (inbox off, signed out).
pub fn set_unread<R: Runtime>(app: &AppHandle<R>, count: Option<u32>) {
    let Some(status) = app.try_state::<TrayStatus>() else { return };
    *status.unread.lock().unwrap_or_else(PoisonError::into_inner) = count;
    let english = status.english.load(Ordering::SeqCst);
    set_entry(app, Entry::Inbox, count.map(|count| inbox_label(count, english)));
}

/// The balance line („Guthaben: 12 Credits“); `None` removes it.
pub fn set_credits<R: Runtime>(app: &AppHandle<R>, line: Option<String>) {
    set_entry(app, Entry::Credits, line);
}

/// The running jobs („2 Aufträge laufen“, which opens Verlauf); `None` removes it.
pub fn set_running<R: Runtime>(app: &AppHandle<R>, line: Option<String>) {
    set_entry(app, Entry::Running, line);
}

/// „Schnellleiste öffnen“ while the quick bar is offered.
pub fn set_quick_bar<R: Runtime>(app: &AppHandle<R>, label: Option<String>) {
    set_entry(app, Entry::QuickBar, label);
}

/// „Zu Nib wechseln“ while Nib's desktop window is open: that window has no
/// taskbar entry, so this is the way to it without a mouse.
pub fn set_nib<R: Runtime>(app: &AppHandle<R>, open: bool) {
    let Some(status) = app.try_state::<TrayStatus>() else { return };
    status.nib.store(open, Ordering::SeqCst);
    let english = status.english.load(Ordering::SeqCst);
    set_entry(app, Entry::Nib, open.then(|| nib_label(english).to_owned()));
}

/// Sets an entry's tooltip line and menu item; `None` removes both.
fn set_entry<R: Runtime>(app: &AppHandle<R>, entry: Entry, text: Option<String>) {
    set_texts(app, entry, text.clone(), text);
}

/// [`set_entry`] with a menu item that reads differently from the line.
fn set_texts<R: Runtime>(
    app: &AppHandle<R>,
    entry: Entry,
    tooltip: Option<String>,
    text: Option<String>,
) {
    let Some(status) = app.try_state::<TrayStatus>() else { return };
    if let Some(line) = entry.line(&status) {
        {
            let mut current = line.lock().unwrap_or_else(PoisonError::into_inner);
            if *current == tooltip {
                return;
            }
            *current = tooltip;
        }
        refresh_tooltip(app, &status);
    }
    let Some(menu) = app.try_state::<TrayMenu<R>>() else { return };
    let existing = menu.0.get(entry.id());
    match (text, existing) {
        (Some(text), Some(item)) => {
            if let Some(item) = item.as_menuitem() {
                let _ = item.set_text(text);
            }
        }
        (Some(text), None) => {
            match MenuItem::with_id(app, entry.id(), text, entry.enabled(), None::<&str>) {
                Ok(item) => {
                    // Right above the next entry that is there, else above
                    // „UniAiKit öffnen“; the timer's items stay on top.
                    let items = menu.0.items().unwrap_or_default();
                    let index_of = |id: &str| items.iter().position(|i| i.id().as_ref() == id);
                    let position = Entry::ORDER
                        .iter()
                        .skip_while(|other| other.id() != entry.id())
                        .skip(1)
                        .find_map(|other| index_of(other.id()))
                        .or_else(|| index_of(OPEN_ITEM))
                        .unwrap_or(0);
                    let _ = menu.0.insert(&item, position);
                }
                Err(error) => log::warn!("cannot add a tray entry: {error}"),
            }
        }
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

pub fn create(app: &AppHandle) -> tauri::Result<()> {
    let [(open_id, open_label), (quit_id, quit_label)] = fixed_labels(false);
    let open = MenuItem::with_id(app, open_id, open_label, true, None::<&str>)?;
    let quit = MenuItem::with_id(app, quit_id, quit_label, true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &quit])?;

    let mut builder = TrayIconBuilder::with_id("main")
        .tooltip("UniAiKit")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            OPEN_ITEM => show_main_window(app),
            QUIT_ITEM => crate::quit::request(app),
            RECORDING_ITEM => crate::meetings::stop_from_tray(app),
            INBOX_ITEM => crate::notify::open(app, Some(crate::poller::INBOX_ROUTE)),
            RUNNING_ITEM => crate::notify::open(app, Some(HISTORY_ROUTE)),
            QUICK_BAR_ITEM => crate::quick_bar::show(app),
            NIB_ITEM => crate::nib_pet::focus(app),
            CREDITS_ITEM => {}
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_tray_speaks_the_accounts_language() {
        assert_eq!(inbox_label(0, false), "Posteingang");
        assert_eq!(inbox_label(3, false), "Posteingang (3)");
        assert_eq!(inbox_label(0, true), "Inbox");
        assert_eq!(inbox_label(3, true), "Inbox (3)");
        assert_eq!([nib_label(false), nib_label(true)], ["Zu Nib wechseln", "Go to Nib"]);
        assert_eq!(fixed_labels(false).map(|(_, l)| l), ["UniAiKit öffnen", "Beenden"]);
        assert_eq!(fixed_labels(true).map(|(_, l)| l), ["Open UniAiKit", "Quit"]);
    }

    #[test]
    fn a_running_recording_is_the_first_tooltip_line() {
        let status = TrayStatus::default();
        assert_eq!(compose_tooltip(&status), "UniAiKit");
        *status.timer.lock().unwrap_or_else(PoisonError::into_inner) = Some("Timer".into());
        *status.recording.lock().unwrap_or_else(PoisonError::into_inner) =
            Some("Aufnahme läuft".into());
        assert_eq!(compose_tooltip(&status), "UniAiKit\nAufnahme läuft\nTimer");
    }
}
