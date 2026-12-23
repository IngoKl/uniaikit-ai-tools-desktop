//! The native titles of the small windows, in the signed-in account's
//! language and German while there is none. The task switcher shows them and
//! a screen reader says them.

use tauri::{AppHandle, Manager, Runtime};

use crate::dictation::overlay::OVERLAY_WINDOW;
use crate::mini_timer::MINI_WINDOW;
use crate::quick_bar::QUICK_BAR_WINDOW;
use crate::screen_agent::ink::INK_WINDOW;
use crate::store::AppStore;

/// The windows whose title has words; „Nib“ and „Nibdive“ are names.
const WINDOWS: [&str; 4] = [OVERLAY_WINDOW, MINI_WINDOW, QUICK_BAR_WINDOW, INK_WINDOW];

fn title(window: &str, english: bool) -> &'static str {
    match (window, english) {
        (OVERLAY_WINDOW, false) => "UniAiKit Diktat",
        (OVERLAY_WINDOW, true) => "UniAiKit Dictation",
        (MINI_WINDOW, false) => "Lerneinheit",
        (MINI_WINDOW, true) => "Study Session",
        (QUICK_BAR_WINDOW, false) => "UniAiKit – Schnellleiste",
        (QUICK_BAR_WINDOW, true) => "UniAiKit – Quick Bar",
        (INK_WINDOW, false) => "Nibdive (Markierungen)",
        (INK_WINDOW, true) => "Nibdive (Marks)",
        _ => "UniAiKit",
    }
}

/// The title to build `window` with.
pub fn current<R: Runtime>(app: &AppHandle<R>, window: &str) -> &'static str {
    let english = app
        .try_state::<AppStore>()
        .and_then(|store| store.account())
        .is_some_and(|account| account.locale.starts_with("en"));
    title(window, english)
}

/// Renames the windows that are open (from the poller; German again at
/// sign-out).
pub fn set_language<R: Runtime>(app: &AppHandle<R>, english: bool) {
    for label in WINDOWS {
        let Some(window) = app.get_webview_window(label) else { continue };
        let wanted = title(label, english);
        if window.title().is_ok_and(|shown| shown == wanted) {
            continue;
        }
        if let Err(error) = window.set_title(wanted) {
            log::warn!("cannot rename the window {label}: {error}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_window_has_a_title_of_its_own_in_both_languages() {
        for window in WINDOWS {
            let (german, english) = (title(window, false), title(window, true));
            assert_ne!(german, english, "{window}");
            assert_ne!(german, "UniAiKit", "{window}");
            assert_ne!(english, "UniAiKit", "{window}");
        }
    }
}
