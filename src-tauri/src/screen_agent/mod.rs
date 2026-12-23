//! Nibdive's hands and eyes (capability `computer_use`).
//!
//! The loop (what to do next) runs on the platform. It sends `screen_act`
//! tool requests: a few mouse and keyboard actions and how the screenshot
//! should look. This module executes them on the PC and answers with
//! whether the screen changed and, only if it did, one JPEG.
//!
//! Rules:
//!
//! - **Frames never reach the web view.** They are captured, fingerprinted,
//!   encoded and posted to the platform from Rust (`act.rs`, like
//!   `folders/execute.rs`); the web view gets `{ok, code}` only. No frame is
//!   written to disk, logged or emitted in an event.
//! - **Only on change.** A frame is encoded and sent when it differs from
//!   the last one the platform got in this run ([`change`]); the first one
//!   of a run is always sent. Coordinates refer to that last sent frame.
//! - **A deny list.** When a password manager or a credential prompt is the
//!   foreground window, nothing is captured and the call fails with
//!   `sensitive_window` ([`guard::is_sensitive`]).
//! - **Stop paths.** The pill's Stopp button (`screen_stop`) and Esc Esc stop
//!   the task in every phase: waiting for the model, asking and acting. Any
//!   use of mouse or keyboard by the person (`user_took_over`) ends a batch.
//!   A batch ends at the next action boundary; after a stop nothing runs until
//!   the person starts the next task.
//! - **Keys are released.** Whatever ends a batch, every key and button the
//!   agent holds is let go ([`input::Driver::release_all`]).
//! - **Strict input.** Arguments are validated against limits in
//!   `actions.rs`; key names come from a whitelist (`keys.rs`).
//!
//! - **Ink.** The agent can also talk back on the screen: `point`, `box`,
//!   `arrow` and `note` marks and `say` messages arrive in the same batch
//!   (`ink.rs`). They are not executed with the mouse or keyboard and need
//!   no confirmation. A batch with any mark replaces the previous set (at
//!   most 5 marks), `clear` empties it, and it is all removed on
//!   `screen_stop`, on a takeover, when the pill hides and when the UI
//!   calls `agent_ink_clear` (the done state faded). Rust keeps the set in
//!   the ink window's CSS pixels and shows it in the separate, click-through,
//!   capture-excluded `agent-ink` window; `say` texts go to the pill.
//!   Ink text is model output, shown as plain text, and **never travels in
//!   an event payload** (events are not isolated between windows): the
//!   windows get payload-less `agent-ink:changed` / `agent-pill:changed` and
//!   pull with `agent_ink_get` / `agent_pill_messages`. An ink-only batch
//!   still runs the change gate (normally `changed: false`).
//! - **The pill** (`pill.rs`) is the agent's window: shortcut, states with
//!   their sizes and focusability, position setting. The cursor is placed
//!   through the pill window (the main window is often hidden in the tray).
//!
//! - **Web panes.** A web pane inside an Office window (add-in, Copilot)
//!   counts as another program than the document, so `expect_app` fails
//!   and `app` says `web-pane` (`pane.rs`, UI Automation, Windows only;
//!   when it cannot tell, the plain foreground program is used).
//! - **Aimed clicks.** A click's `label` (the target's name) may move it to
//!   the one element of that name within a small radius in the same
//!   window (`aim.rs`, UI Automation); none, several or another window
//!   leave the point as it is.
//! - **Named controls.** A new frame goes with the named controls of the
//!   window in front and the taskbar (`controls.rs`, UI Automation, at most
//!   400 ms), so the model can click a control's middle; every result says
//!   how long the call took on the PC (`timing`).
//!
//! Files: `actions` (arguments), `keys`, `mapping` (frame → screen pixels),
//! `change` (the gate), `capture`, `input`, `guard`, `pane`, `aim`, `controls`, `act` (the whole call),
//! `ink` (marks, their window and state), `pill` (the pill's window and shortcut).

pub mod act;
pub mod actions;
pub mod aim;
pub mod capture;
pub mod change;
pub mod controls;
pub mod guard;
pub mod ink;
pub mod input;
pub mod keys;
pub mod mapping;
pub mod pane;
pub mod pill;
pub mod voice;

pub use act::{execute, ScreenRequest};
pub use guard::cursor as guard_cursor;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};

use change::{LastSent, Sent};
use guard::Front;

use crate::folders::ToolError;

/// What a call needs to know about its run.
pub struct Ticket {
    /// A point on the monitor the run works on (fixed at the run's first call).
    pub anchor: (i32, i32),
    /// Where the agent last put the cursor, if it has.
    pub cursor: Option<(i32, i32)>,
    /// What the platform last received in this run.
    pub last: Option<Sent>,
    /// The window in front when the platform last got an answer: the one the
    /// model knows of.
    pub front: Option<Front>,
}

#[derive(Default)]
struct Run {
    id: Option<String>,
    anchor: (i32, i32),
    cursor: Option<(i32, i32)>,
    last: LastSent,
    front: Option<Front>,
}

/// Managed state: the current run, the stop flag and the mask for the agent's
/// own Escape.
#[derive(Default)]
pub struct ScreenAgent {
    stop: Arc<AtomicBool>,
    own_escape: Arc<AtomicBool>,
    run: Mutex<Run>,
}

impl ScreenAgent {
    /// The flag the watchers and the driver poll.
    pub fn stop_flag(&self) -> Arc<AtomicBool> {
        Arc::clone(&self.stop)
    }

    /// Raised by the input driver while the agent presses Escape itself, so
    /// that the Esc watcher does not count it.
    pub fn own_escape(&self) -> Arc<AtomicBool> {
        Arc::clone(&self.own_escape)
    }

    /// The person started a task (the pill went to work): an earlier stop no
    /// longer holds. Only this clears it, so a stop pressed while the model
    /// still thinks about its first step holds too.
    pub fn new_turn(&self) {
        self.stop.store(false, Ordering::SeqCst);
    }

    /// Starts or continues `run_id`. A new run resets everything (`anchor`
    /// picks its monitor); nothing starts while the agent is stopped. With
    /// `fresh_hands` (the person just answered a confirmation with the
    /// mouse) the cursor is not compared with where the agent left it.
    pub fn begin(
        &self,
        run_id: &str,
        anchor: impl FnOnce() -> (i32, i32),
        fresh_hands: bool,
    ) -> Result<Ticket, ToolError> {
        let mut run = self.run.lock().unwrap_or_else(PoisonError::into_inner);
        if self.stop.load(Ordering::SeqCst) {
            return Err(guard::stopped());
        }
        if run.id.as_deref() != Some(run_id) {
            *run = Run { id: Some(run_id.to_owned()), anchor: anchor(), ..Run::default() };
        }
        if fresh_hands {
            run.cursor = None;
        }
        Ok(Ticket {
            anchor: run.anchor,
            cursor: run.cursor,
            last: run.last.get(run_id).cloned(),
            front: run.front.clone(),
        })
    }

    /// Remembers the window that was in front when the platform got an
    /// answer, whether or not a new frame went with it.
    pub fn saw(&self, run_id: &str, front: Option<Front>) {
        let mut run = self.run.lock().unwrap_or_else(PoisonError::into_inner);
        if run.id.as_deref() == Some(run_id) {
            run.front = front;
        }
    }

    /// Remembers the outcome of a call: the frame the platform now has (if
    /// a new one was delivered) and where the cursor is.
    pub fn commit(&self, run_id: &str, sent: Option<Sent>, cursor: Option<(i32, i32)>) {
        let mut run = self.run.lock().unwrap_or_else(PoisonError::into_inner);
        if run.id.as_deref() != Some(run_id) {
            return;
        }
        if let Some(sent) = sent {
            run.last.set(run_id, sent);
        }
        if cursor.is_some() {
            run.cursor = cursor;
        }
    }

    /// The geometry of the last frame the platform received in the current
    /// run, `None` before any or after a stop.
    pub fn last_geometry(&self) -> Option<mapping::Geometry> {
        let run = self.run.lock().unwrap_or_else(PoisonError::into_inner);
        let id = run.id.clone()?;
        run.last.get(&id).map(|sent| sent.geometry)
    }

    /// Stops the current batch and the run: the flag is raised (the batch
    /// lets go of its keys at the next boundary) and the last frame is forgotten.
    pub fn stop(&self) {
        self.stop.store(true, Ordering::SeqCst);
        let mut run = self.run.lock().unwrap_or_else(PoisonError::into_inner);
        run.last.clear();
        run.cursor = None;
    }
}

#[cfg(test)]
mod tests {
    use super::change::{Fingerprint, Sent};
    use super::mapping::Geometry;
    use super::*;
    use crate::folders::ToolCode;

    fn sent() -> Sent {
        Sent {
            fingerprint: Fingerprint::of(&image::RgbaImage::new(8, 8)),
            geometry: Geometry {
                frame_width: 8,
                frame_height: 8,
                physical_width: 8,
                physical_height: 8,
                origin_x: 0,
                origin_y: 0,
            },
        }
    }

    #[test]
    fn a_run_remembers_its_frame_and_anchor() {
        let agent = ScreenAgent::default();
        let first = agent.begin("r1", || (5, 6), false);
        assert_eq!(first.as_ref().map(|t| t.anchor).ok(), Some((5, 6)));
        assert!(first.is_ok_and(|t| t.last.is_none()));
        agent.commit("r1", Some(sent()), Some((10, 10)));
        let second = agent.begin("r1", || (99, 99), false).ok();
        assert_eq!(second.as_ref().map(|t| t.anchor), Some((5, 6)));
        assert_eq!(second.as_ref().map(|t| t.cursor), Some(Some((10, 10))));
        assert!(second.is_some_and(|t| t.last.is_some()));
    }

    #[test]
    fn a_new_run_starts_clean() {
        let agent = ScreenAgent::default();
        agent.begin("r1", || (1, 1), false).ok();
        agent.commit("r1", Some(sent()), Some((3, 3)));
        let next = agent.begin("r2", || (2, 2), false).ok();
        assert!(next.is_some_and(|t| t.last.is_none() && t.cursor.is_none() && t.anchor == (2, 2)));
    }

    #[test]
    fn the_window_the_platform_last_heard_of_is_kept_for_its_run() {
        let agent = ScreenAgent::default();
        agent.begin("r1", || (1, 1), false).ok();
        let front = Front { window: "HWND(1)".into(), process: 7 };
        agent.saw("r1", Some(front.clone()));
        agent.saw("r0", None);
        assert!(agent.begin("r1", || (1, 1), true).is_ok_and(|t| t.front == Some(front)));
        assert!(agent.begin("r2", || (1, 1), false).is_ok_and(|t| t.front.is_none()));
    }

    #[test]
    fn a_confirmation_click_does_not_look_like_a_takeover() {
        let agent = ScreenAgent::default();
        agent.begin("r1", || (1, 1), false).ok();
        agent.commit("r1", None, Some((3, 3)));
        assert!(agent.begin("r1", || (1, 1), true).is_ok_and(|t| t.cursor.is_none()));
    }

    #[test]
    fn stop_clears_the_frame_and_keeps_the_run_stopped() {
        let agent = ScreenAgent::default();
        agent.begin("r1", || (1, 1), false).ok();
        agent.commit("r1", Some(sent()), None);
        agent.stop();
        assert!(agent.stop_flag().load(Ordering::SeqCst));
        let again = agent.begin("r1", || (1, 1), false).err();
        assert_eq!(again.map(|e| e.code), Some(ToolCode::Stopped));
        // Another run stays refused too, until the person starts a task.
        let unasked = agent.begin("r2", || (1, 1), false).err();
        assert_eq!(unasked.map(|e| e.code), Some(ToolCode::Stopped));
        agent.new_turn();
        let next = agent.begin("r2", || (1, 1), false).ok();
        assert!(next.is_some_and(|t| t.last.is_none()));
        assert!(!agent.stop_flag().load(Ordering::SeqCst));
    }

    #[test]
    fn a_late_commit_for_an_old_run_is_ignored() {
        let agent = ScreenAgent::default();
        agent.begin("r1", || (1, 1), false).ok();
        agent.begin("r2", || (1, 1), false).ok();
        agent.commit("r1", Some(sent()), Some((9, 9)));
        assert!(agent
            .begin("r2", || (1, 1), false)
            .is_ok_and(|t| t.last.is_none() && t.cursor.is_none()));
    }
}
