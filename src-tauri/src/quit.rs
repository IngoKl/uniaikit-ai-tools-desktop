//! „Beenden“ in the tray (docs/architecture.md#text-editor).
//!
//! Text the person has not saved lives in the web view alone, so the app
//! does not end under it: the view reports whether something is unsaved,
//! and then „Beenden“ shows the window, where the person saves, discards or
//! stays. A view that does not answer cannot hold the app: „Beenden“ once
//! more ends it.

use std::sync::atomic::{AtomicBool, Ordering};

use tauri::{AppHandle, Emitter, Manager, Runtime};

use crate::tray;

/// Emitted to the main window when the app should end while something is
/// unsaved; carries nothing.
pub const REQUESTED_EVENT: &str = "app://quit-requested";

/// What the core knows about unsaved text: only that there is some.
#[derive(Default)]
pub struct Quit {
    unsaved: AtomicBool,
    /// The view was asked and has not reported since.
    unanswered: AtomicBool,
}

impl Quit {
    /// The view's word on whether something is unsaved. It reports every
    /// change, and again when it is asked, which shows that it is there.
    pub fn report(&self, unsaved: bool) {
        self.unsaved.store(unsaved, Ordering::SeqCst);
        self.unanswered.store(false, Ordering::SeqCst);
    }

    /// Whether the app may end now; if not, the view is to be asked.
    fn at_once(&self) -> bool {
        !self.unsaved.load(Ordering::SeqCst) || self.unanswered.swap(true, Ordering::SeqCst)
    }
}

/// Ends the app, or asks the person first when something is unsaved.
pub fn request<R: Runtime>(app: &AppHandle<R>) {
    if app.state::<Quit>().at_once() {
        app.exit(0);
        return;
    }
    tray::show_main_window(app);
    if let Err(error) = app.emit_to(tray::MAIN_WINDOW, REQUESTED_EVENT, ()) {
        log::warn!("cannot ask about unsaved text: {error}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quits_at_once_while_nothing_is_unsaved() {
        let quit = Quit::default();
        assert!(quit.at_once());
        quit.report(true);
        quit.report(false);
        assert!(quit.at_once());
    }

    #[test]
    fn asks_every_time_while_the_view_answers() {
        let quit = Quit::default();
        quit.report(true);
        for _ in 0..3 {
            assert!(!quit.at_once());
            quit.report(true);
        }
    }

    #[test]
    fn a_view_that_does_not_answer_cannot_hold_the_app() {
        let quit = Quit::default();
        quit.report(true);
        assert!(!quit.at_once());
        assert!(quit.at_once());
    }
}
