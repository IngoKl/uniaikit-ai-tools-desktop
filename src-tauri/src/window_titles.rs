//! The native titles of the small windows, in the signed-in account's
//! language and German while there is none. The task switcher shows them and
//! a screen reader says them. The windows without an account of their own
//! (the mini timer, Nib) learn their page's language here too: in the
//! address they open with ([`page`]) and, when it changes, as
//! [`LANGUAGE_EVENT`].

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, Runtime, WebviewUrl};

use crate::dictation::overlay::OVERLAY_WINDOW;
use crate::mini_timer::MINI_WINDOW;
use crate::nib_pet::PET_WINDOW;
use crate::quick_bar::QUICK_BAR_WINDOW;
use crate::screen_agent::ink::INK_WINDOW;
use crate::store::AppStore;

/// The windows whose title has words; „Nib“ and „Nibdive“ are names.
const WINDOWS: [&str; 4] = [OVERLAY_WINDOW, MINI_WINDOW, QUICK_BAR_WINDOW, INK_WINDOW];

/// Emitted to each of [`FOLLOWERS`] with [`Language`].
const LANGUAGE_EVENT: &str = "window://language";
/// The windows whose page is told the language.
const FOLLOWERS: [&str; 2] = [MINI_WINDOW, PET_WINDOW];

/// The payload of [`LANGUAGE_EVENT`].
#[derive(Clone, Copy, Serialize)]
struct Language {
    lang: &'static str,
}

fn lang(english: bool) -> &'static str {
    if english {
        "en"
    } else {
        "de"
    }
}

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

fn english<R: Runtime>(app: &AppHandle<R>) -> bool {
    app.try_state::<AppStore>()
        .and_then(|store| store.account())
        .is_some_and(|account| account.locale.starts_with("en"))
}

/// The title to build `window` with.
pub fn current<R: Runtime>(app: &AppHandle<R>, window: &str) -> &'static str {
    title(window, english(app))
}

fn address(file: &str, english: bool) -> String {
    format!("{file}?lang={}", lang(english))
}

/// The page to build one of [`FOLLOWERS`] with; it reads `lang`.
pub fn page<R: Runtime>(app: &AppHandle<R>, file: &str) -> WebviewUrl {
    WebviewUrl::App(address(file, english(app)).into())
}

/// Renames the windows that are open and tells the [`FOLLOWERS`] (from the
/// poller; German again at sign-out).
pub fn set_language<R: Runtime>(app: &AppHandle<R>, english: bool) {
    for label in FOLLOWERS {
        if app.get_webview_window(label).is_none() {
            continue;
        }
        let payload = Language { lang: lang(english) };
        if let Err(error) = app.emit_to(label, LANGUAGE_EVENT, payload) {
            log::warn!("cannot tell the window {label} its language: {error}");
        }
    }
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
    fn a_page_opens_in_the_language_of_the_account() {
        assert_eq!(address("mini-timer.html", false), "mini-timer.html?lang=de");
        assert_eq!(address("nib-pet.html", true), "nib-pet.html?lang=en");
    }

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
