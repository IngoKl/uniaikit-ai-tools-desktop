//! The web view's own profile (docs/architecture.md#local-data).
//!
//! WebView2 keeps cookies, local and session storage, `IndexedDB`, service
//! workers and the HTTP cache of the UI in one profile under the app's local
//! data folder, shared by every window of the app. The app stores nothing in it
//! on purpose, but what the web view cached (images, assets) belongs to the
//! account that was signed in, so sign-out and an instance switch clear it
//! next to the store's wipe. The app's own files (store, grants, recordings)
//! are not part of that profile and are not touched here.

use tauri::{AppHandle, Manager, Runtime};

use crate::tray::MAIN_WINDOW;

/// Which window's handle clears the shared profile: the main window while it
/// exists, otherwise any other one. `None` when no window is open.
fn pick(labels: &[String]) -> Option<&str> {
    labels
        .iter()
        .find(|label| label.as_str() == MAIN_WINDOW)
        .or_else(|| labels.first())
        .map(String::as_str)
}

/// Clears the web view's cookies, storage and cache. Asynchronous in the web
/// view and best effort: a failure (a WebView2 runtime too old for the call,
/// no window yet) is logged and never stops a sign-out. The page that is
/// loaded keeps its in-memory state; the UI keeps nothing in the profile, so
/// nothing breaks.
pub fn clear<R: Runtime>(app: &AppHandle<R>) {
    let windows = app.webview_windows();
    let labels: Vec<String> = windows.keys().cloned().collect();
    let Some(label) = pick(&labels) else {
        return;
    };
    if let Some(window) = windows.get(label) {
        if let Err(error) = window.clear_all_browsing_data() {
            log::warn!("cannot clear the web view's profile: {error}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::pick;

    fn labels(names: &[&str]) -> Vec<String> {
        names.iter().map(|name| (*name).to_string()).collect()
    }

    #[test]
    fn the_main_window_clears_when_it_exists() {
        assert_eq!(pick(&labels(&["quick-bar", "main", "nib-pet"])), Some("main"));
    }

    #[test]
    fn another_window_clears_when_main_is_gone() {
        assert_eq!(pick(&labels(&["quick-bar"])), Some("quick-bar"));
    }

    #[test]
    fn nothing_clears_without_a_window() {
        assert_eq!(pick(&[]), None);
    }
}
