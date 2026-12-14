//! Windows toasts, raised from Rust only (`tauri-plugin-notification`; the
//! web view has no `notification:*` permission and no command to raise
//! one: every toast's text comes from the core or the platform, never from
//! the web view).
//!
//! [`notify`] is the one way to raise a toast, for core modules (the
//! poller, the timer, dictation). It honours the person's
//! switch „Benachrichtigungen“ (`settings.notifications` in the local
//! store; on unless turned off). A toast may carry an in-app route: a click
//! shows the main window and emits [`NAVIGATE_EVENT`], which the UI's router
//! follows (sent to the main window only). Windows reports a click only while the toast is on screen; one
//! clicked later in the Action Center just starts or focuses the app.

use std::collections::VecDeque;
use std::sync::atomic::{AtomicI32, Ordering};
use std::sync::{Mutex, PoisonError};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, Runtime};
use tauri_plugin_notification::NotificationExt;

use crate::error::{AppError, AppResult};
use crate::store::{keys, AppStore};
use crate::tray;

/// Emitted with [`Navigate`] when the person clicks a toast (or a tray entry)
/// that leads to a view.
pub const NAVIGATE_EVENT: &str = "app://navigate";

const MAX_TITLE_CHARS: usize = 120;
const MAX_BODY_CHARS: usize = 300;
const MAX_ROUTE_CHARS: usize = 200;
/// Routes of the most recent toasts kept for their clicks.
const KEPT_ACTIONS: usize = 64;

/// One toast. `action` is an in-app route such as `/inbox`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Toast {
    pub title: String,
    pub body: String,
    pub action: Option<String>,
}

/// The payload of [`NAVIGATE_EVENT`].
#[derive(Clone, Debug, Serialize)]
pub struct Navigate {
    pub route: String,
}

/// Whether `route` is a path inside the app: `/…`, no scheme, no host, no
/// control characters. Anything else is refused, never opened.
pub fn valid_route(route: &str) -> bool {
    route.starts_with('/')
        && !route.starts_with("//")
        && !route.contains('\\')
        && route.chars().count() <= MAX_ROUTE_CHARS
        && !route.chars().any(char::is_control)
}

/// Whether toasts are on for the signed-in account (on by default).
pub fn enabled(store: &AppStore) -> bool {
    store.read::<bool>(keys::NOTIFICATIONS).unwrap_or(true)
}

fn clip(text: &str, max: usize) -> String {
    let text = text.trim();
    if text.chars().count() <= max {
        return text.to_owned();
    }
    let mut clipped: String = text.chars().take(max.saturating_sub(1)).collect();
    clipped.push('…');
    clipped
}

/// Managed state: the routes of recent toasts, by notification id.
#[derive(Default)]
pub struct Notifier {
    next_id: AtomicI32,
    actions: Mutex<VecDeque<(i32, Option<String>)>>,
}

impl Notifier {
    fn remember(&self, action: Option<String>) -> i32 {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed).wrapping_add(1);
        let mut actions = self.actions.lock().unwrap_or_else(PoisonError::into_inner);
        if actions.len() >= KEPT_ACTIONS {
            actions.pop_front();
        }
        actions.push_back((id, action));
        id
    }

    fn route_of(&self, id: i32) -> Option<String> {
        let actions = self.actions.lock().unwrap_or_else(PoisonError::into_inner);
        actions.iter().find(|(known, _)| *known == id).and_then(|(_, route)| route.clone())
    }
}

/// Registers the click handler; call once in setup, after the plugin.
pub fn init<R: Runtime>(app: &AppHandle<R>) -> AppResult<()> {
    let handle = app.clone();
    app.notification()
        .on_action(move |performed| {
            if performed.action_id() != "tap" {
                return;
            }
            let route = performed
                .notification()
                .and_then(|n| handle.try_state::<Notifier>().and_then(|s| s.route_of(n.id())));
            open(&handle, route.as_deref());
        })
        .map_err(|e| AppError::Internal(e.to_string()))
}

/// Shows the main window and, with a route, tells the UI to open it.
pub fn open<R: Runtime>(app: &AppHandle<R>, route: Option<&str>) {
    tray::show_main_window(app);
    if let Some(route) = route.filter(|route| valid_route(route)) {
        if let Err(error) =
            app.emit_to(tray::MAIN_WINDOW, NAVIGATE_EVENT, Navigate { route: route.to_owned() })
        {
            log::warn!("cannot emit the navigation event: {error}");
        }
    }
}

/// Raises `toast` unless the person turned toasts off. `Ok(false)` when it
/// was not shown because of the switch.
pub fn notify<R: Runtime>(app: &AppHandle<R>, toast: &Toast) -> AppResult<bool> {
    if let Some(action) = &toast.action {
        if !valid_route(action) {
            return Err(AppError::InvalidArgument("a toast action is an in-app route".into()));
        }
    }
    let title = clip(&toast.title, MAX_TITLE_CHARS);
    if title.is_empty() {
        return Err(AppError::InvalidArgument("a toast needs a title".into()));
    }
    if !app.try_state::<AppStore>().is_some_and(|store| enabled(&store)) {
        return Ok(false);
    }
    let id = app.try_state::<Notifier>().map_or(0, |n| n.remember(toast.action.clone()));
    let mut builder = app.notification().builder().id(id).title(title);
    let body = clip(&toast.body, MAX_BODY_CHARS);
    if !body.is_empty() {
        builder = builder.body(body);
    }
    builder.show().map_err(|e| AppError::Internal(format!("cannot show a toast: {e}")))?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::folders::tests::TempDir;
    use crate::store::tests::store_in;

    #[test]
    fn only_in_app_routes_are_actions() {
        assert!(valid_route("/inbox"));
        assert!(valid_route("/tools/summary-v1?rerun=3"));
        for bad in ["inbox", "//evil.example", "https://x", "/a\nb", "/a\\b", ""] {
            assert!(!valid_route(bad), "{bad:?}");
        }
        assert!(!valid_route(&format!("/{}", "a".repeat(MAX_ROUTE_CHARS))));
    }

    #[test]
    fn toasts_are_on_until_turned_off() -> AppResult<()> {
        let dir = TempDir::new();
        let store = store_in(&dir.0);
        assert!(enabled(&store), "not signed in: the default");
        store.bind_account(store.epoch(), "alice", "de");
        assert!(enabled(&store));
        store.set(keys::NOTIFICATIONS, &false)?;
        assert!(!enabled(&store));
        Ok(())
    }

    #[test]
    fn long_texts_are_clipped() {
        assert_eq!(clip("  Hallo  ", 10), "Hallo");
        assert_eq!(clip("abcdef", 4), "abc…");
    }

    #[test]
    fn clicks_find_the_route_of_their_toast() {
        let notifier = Notifier::default();
        let first = notifier.remember(Some("/inbox".into()));
        let second = notifier.remember(None);
        assert_eq!(notifier.route_of(first).as_deref(), Some("/inbox"));
        assert_eq!(notifier.route_of(second), None);
        for _ in 0..KEPT_ACTIONS {
            notifier.remember(Some("/x".into()));
        }
        assert_eq!(notifier.route_of(first), None, "old toasts are forgotten");
    }
}
