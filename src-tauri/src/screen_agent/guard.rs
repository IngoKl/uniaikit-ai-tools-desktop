//! Keeping the person in charge.
//!
//! Three things watch over a batch:
//!
//! - **Takeover.** Before and after every action (and before the next call)
//!   the real cursor is compared with where the agent put it, and the
//!   keyboard and mouse buttons are looked at: the agent holds no key or
//!   button between actions, so one that is still down after
//!   [`RELEASE_GRACE`] is the person's. Either ends the run with
//!   `user_took_over`.
//! - **Same window after a yes.** The window in front is remembered with
//!   every answer the platform got; a confirmed batch runs only while that
//!   window ([`Front`]) is still in front (`act.rs`).
//! - **Hands off after a yes.** A batch the person just confirmed starts
//!   only once their hands are off: no key or button down (Ctrl+Alt+Y may
//!   still be held, the click on „Ja“ just released) and the cursor resting
//!   for [`HANDS_REST`]. Answering is not a takeover; hands that stay busy
//!   for [`HANDS_WAIT`] are ([`HandsRest`]).
//! - **Esc Esc.** A thread polls Escape every 15 ms for as long as a task
//!   runs: while the model thinks, while a question is open and while a batch
//!   executes ([`EscWatcher`], started and dropped with the pill's state). Two
//!   presses within one second stop the agent. The
//!   agent's own Escape (`key: "esc"`) is masked by a flag the input
//!   driver raises. Only whether Escape is down is looked at; no other key
//!   is read, kept or logged by this thread.
//! - **Sensitive windows.** The foreground process is matched against a deny
//!   list ([`is_sensitive`]); when one is in front nothing is captured and
//!   nothing is sent (`sensitive_window`).
//!
//! The decisions are pure functions and a small state machine, tested below;
//! the polling around them is thin.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use device_query::{DeviceQuery, DeviceState, Keycode};

use crate::folders::{ToolCode, ToolError};

/// How far the real cursor may be from where the agent put it. Windows
/// rounds absolute moves and DPI scaling shifts them by a pixel or two.
pub const CURSOR_TOLERANCE_PX: i32 = 6;
/// How long the cursor must rest, with no key or button down, before a
/// confirmed batch starts.
pub const HANDS_REST: Duration = Duration::from_millis(300);
/// How long a confirmed batch waits for the hands to come off; longer
/// counts as the person taking over.
pub const HANDS_WAIT: Duration = Duration::from_secs(4);
/// Two Escape presses within this long stop the agent.
pub const ESC_WINDOW: Duration = Duration::from_secs(1);
/// How long a key or button that reads as down right after an action may
/// take to come up before it counts as the person's. Windows applies
/// injected input asynchronously, so a key the agent has just released
/// (Ctrl of Ctrl+Z) can still read as down for a moment.
pub const RELEASE_GRACE: Duration = Duration::from_millis(250);
/// How often the Esc watcher looks, like the dictation hotkey poller.
const POLL_EVERY: Duration = Duration::from_millis(15);

/// Whether the cursor is somewhere the agent did not put it.
pub fn cursor_moved(expected: (i32, i32), actual: (i32, i32)) -> bool {
    (expected.0 - actual.0).abs() > CURSOR_TOLERANCE_PX
        || (expected.1 - actual.1).abs() > CURSOR_TOLERANCE_PX
}

/// Whether the keys or buttons that are down are not the agent's. The agent
/// holds nothing between actions. Escape is left to the Esc watcher.
pub fn foreign_input(keys_down: &[Keycode], button_down: bool) -> bool {
    button_down || keys_down.iter().any(|key| *key != Keycode::Escape)
}

/// Whether `busy` (a key or button down) turns false within `grace`,
/// sampled every [`POLL_EVERY`]. `sleep` and `elapsed` are the clock, so
/// tests need no real time.
pub fn clears_within(
    grace: Duration,
    mut busy: impl FnMut() -> bool,
    mut sleep: impl FnMut(Duration),
    mut elapsed: impl FnMut() -> Duration,
) -> bool {
    loop {
        if !busy() {
            return true;
        }
        if elapsed() >= grace {
            return false;
        }
        sleep(POLL_EVERY);
    }
}

/// The two-press Escape detector, fed one sample per poll.
#[derive(Debug, Default)]
pub struct EscDetector {
    was_down: bool,
    last_press: Option<Duration>,
}

impl EscDetector {
    /// `true` on the second press (the transition to down) within
    /// [`ESC_WINDOW`] of the first. `now` is time since some fixed start.
    pub fn feed(&mut self, esc_down: bool, now: Duration) -> bool {
        let pressed = esc_down && !self.was_down;
        self.was_down = esc_down;
        if !pressed {
            return false;
        }
        match self.last_press {
            Some(before) if now.saturating_sub(before) <= ESC_WINDOW => {
                self.last_press = None;
                true
            }
            _ => {
                self.last_press = Some(now);
                false
            }
        }
    }
}

/// Whether the person's hands came off the mouse and keyboard, fed one
/// sample per poll: no key or button down and the cursor within
/// [`CURSOR_TOLERANCE_PX`] of where it was for [`HANDS_REST`].
#[derive(Debug, Default)]
pub struct HandsRest {
    resting_since: Option<(Duration, (i32, i32))>,
}

impl HandsRest {
    /// `true` once the hands rested long enough. `now` is time since some
    /// fixed start; `busy` is any key or button down.
    pub fn feed(&mut self, now: Duration, cursor: (i32, i32), busy: bool) -> bool {
        match self.resting_since {
            Some((since, at)) if !busy && !cursor_moved(at, cursor) => {
                now.saturating_sub(since) >= HANDS_REST
            }
            _ => {
                self.resting_since = (!busy).then_some((now, cursor));
                false
            }
        }
    }
}

/// Process names (without `.exe`) that match when they contain the entry.
const SENSITIVE_CONTAINS: &[&str] = &[
    "keepass",
    "keepassxc",
    "bitwarden",
    "1password",
    "lastpass",
    "dashlane",
    "enpass",
    "nordpass",
    "roboform",
    "protonpass",
    "proton pass",
    "keeper password",
    "keeperpassword",
    "credentialuibroker",
    "windows security",
    "windowssecurity",
];
/// Process names that must match exactly (short names would over-match).
const SENSITIVE_EXACT: &[&str] = &["consent", "logonui", "securityhealthui"];

/// Whether a window of this process / app name is one the agent must not
/// look at: password managers, credential and UAC prompts, Windows Security.
/// Case-insensitive; `.exe` is ignored.
pub fn is_sensitive(process: &str, app_name: &str) -> bool {
    [process, app_name].iter().any(|name| {
        let name = name.trim().to_lowercase();
        let name = name.strip_suffix(".exe").unwrap_or(&name);
        SENSITIVE_EXACT.contains(&name)
            || SENSITIVE_CONTAINS.iter().any(|entry| name.contains(entry))
    })
}

/// Whether the foreground window is sensitive. An unknown foreground
/// (nothing in front, the query failed) is not.
pub fn foreground_is_sensitive() -> bool {
    match active_win_pos_rs::get_active_window() {
        Ok(window) => {
            let process = window
                .process_path
                .file_stem()
                .map(|stem| stem.to_string_lossy().into_owned())
                .unwrap_or_default();
            is_sensitive(&process, &window.app_name)
        }
        Err(()) => false,
    }
}

/// The executable's file name as the platform takes it (`app` of a
/// `screen_act` result): lower case, `^[a-z0-9._+-]{1,64}$`, else `None`.
pub fn app_name(file_name: &str) -> Option<String> {
    let name = file_name.trim().to_lowercase();
    let fits = (1..=64).contains(&name.len())
        && name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b".-_+".contains(&b));
    fits.then_some(name)
}

/// The foreground window's executable (`powerpnt.exe`), `None` when
/// nothing is in front, the query failed or the name does not fit
/// [`app_name`]. Only the file name: never the path or the window title.
pub fn foreground_app() -> Option<String> {
    let window = active_win_pos_rs::get_active_window().ok()?;
    let file_name = window.process_path.file_name()?.to_string_lossy().into_owned();
    app_name(&file_name)
}

/// Which window is in front: its handle and its process. Compared, never
/// sent or logged.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Front {
    pub window: String,
    pub process: u64,
}

/// The window in front now, if the query answers.
pub fn front_window() -> Option<Front> {
    let window = active_win_pos_rs::get_active_window().ok()?;
    Some(Front { window: window.window_id, process: window.process_id })
}

/// The cursor now, in physical desktop pixels.
pub fn cursor() -> (i32, i32) {
    DeviceState::new().get_mouse().coords
}

/// Looks for the person's hands on the mouse and keyboard.
pub struct UserWatch {
    state: DeviceState,
}

impl UserWatch {
    pub fn new() -> Self {
        Self { state: DeviceState::new() }
    }

    /// Waits until the hands are off ([`HandsRest`]) after the person
    /// answered a confirmation; `Err(user_took_over)` when they stay busy
    /// for [`HANDS_WAIT`], `Err(stopped)` when the agent was stopped.
    pub fn wait_for_rest(&self, stop: &AtomicBool) -> Result<(), ToolError> {
        let start = Instant::now();
        let mut rest = HandsRest::default();
        loop {
            if stop.load(Ordering::SeqCst) {
                return Err(stopped());
            }
            let mouse = self.state.get_mouse();
            let button_down = mouse.button_pressed.iter().skip(1).any(|down| *down);
            let busy = foreign_input(&self.state.get_keys(), button_down);
            if rest.feed(start.elapsed(), mouse.coords, busy) {
                return Ok(());
            }
            if start.elapsed() >= HANDS_WAIT {
                return Err(took_over());
            }
            std::thread::sleep(POLL_EVERY);
        }
    }

    /// `Err(user_took_over)` when the cursor is not at `expected` (if the
    /// agent put it anywhere yet) or a key or button is still down after
    /// [`RELEASE_GRACE`].
    pub fn check(&self, expected: Option<(i32, i32)>) -> Result<(), ToolError> {
        let mouse = self.state.get_mouse();
        if expected.is_some_and(|at| cursor_moved(at, mouse.coords)) {
            return Err(took_over());
        }
        let busy = || {
            let button_down =
                self.state.get_mouse().button_pressed.iter().skip(1).any(|down| *down);
            foreign_input(&self.state.get_keys(), button_down)
        };
        let start = Instant::now();
        if !clears_within(RELEASE_GRACE, busy, std::thread::sleep, || start.elapsed()) {
            return Err(took_over());
        }
        Ok(())
    }
}

pub fn took_over() -> ToolError {
    ToolError::new(ToolCode::UserTookOver, "the person used the mouse or keyboard")
}

pub fn stopped() -> ToolError {
    ToolError::new(ToolCode::Stopped, "the person stopped the agent")
}

/// The Esc Esc watcher thread; lives while a task runs.
pub struct EscWatcher {
    done: Arc<AtomicBool>,
}

impl EscWatcher {
    /// Calls `on_stop` on two Escape presses within a second. `own_escape` is
    /// raised by the input driver while the agent itself presses Escape.
    pub fn start(own_escape: Arc<AtomicBool>, on_stop: impl FnMut() + Send + 'static) -> Self {
        let keys = move || {
            let state = DeviceState::new();
            move || {
                !own_escape.load(Ordering::Relaxed) && state.get_keys().contains(&Keycode::Escape)
            }
        };
        Self::watch(keys, on_stop)
    }

    /// The thread around [`EscDetector`]. `keys` makes, on the thread, the
    /// source that says whether Escape is down.
    pub fn watch<K: FnMut() -> bool>(
        keys: impl FnOnce() -> K + Send + 'static,
        mut on_stop: impl FnMut() + Send + 'static,
    ) -> Self {
        let done = Arc::new(AtomicBool::new(false));
        let flag = Arc::clone(&done);
        let spawned =
            std::thread::Builder::new().name("screen-agent-esc".into()).spawn(move || {
                let mut esc_down = keys();
                let start = Instant::now();
                let mut detector = EscDetector::default();
                while !flag.load(Ordering::SeqCst) {
                    if detector.feed(esc_down(), start.elapsed()) && !flag.load(Ordering::SeqCst) {
                        on_stop();
                    }
                    std::thread::sleep(POLL_EVERY);
                }
            });
        if let Err(error) = spawned {
            log::error!("the Esc watcher did not start: {error}");
        }
        Self { done }
    }
}

impl Drop for EscWatcher {
    /// The thread ends within one poll. Not joined: `on_stop` may be waiting
    /// for the thread that drops the watcher.
    fn drop(&mut self) {
        self.done.store(true, Ordering::SeqCst);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ms(n: u64) -> Duration {
        Duration::from_millis(n)
    }

    #[test]
    fn small_cursor_drift_is_ours_a_jump_is_not() {
        assert!(!cursor_moved((100, 100), (100, 100)));
        assert!(!cursor_moved((100, 100), (103, 98)));
        assert!(!cursor_moved((100, 100), (106, 94)));
        assert!(cursor_moved((100, 100), (107, 100)));
        assert!(cursor_moved((100, 100), (100, 80)));
        assert!(cursor_moved((-1900, 5), (400, 5)));
    }

    #[test]
    fn any_key_or_button_the_agent_did_not_send_is_foreign() {
        assert!(!foreign_input(&[], false));
        assert!(foreign_input(&[Keycode::A], false));
        assert!(foreign_input(&[Keycode::LShift], false));
        assert!(foreign_input(&[], true));
        // Escape belongs to the Esc watcher.
        assert!(!foreign_input(&[Keycode::Escape], false));
    }

    #[test]
    fn a_key_that_comes_up_within_the_grace_is_ours() {
        use std::cell::Cell;
        let now = Cell::new(Duration::ZERO);
        let sleep = |d: Duration| now.set(now.get() + d);
        // Our Ctrl reads as down for 45 ms after its release was sent.
        let busy = || now.get() < ms(45);
        assert!(clears_within(RELEASE_GRACE, busy, sleep, || now.get()));
        assert!(now.get() < RELEASE_GRACE);
    }

    #[test]
    fn a_key_held_past_the_grace_is_the_persons() {
        use std::cell::Cell;
        let now = Cell::new(Duration::ZERO);
        let sleep = |d: Duration| now.set(now.get() + d);
        assert!(!clears_within(RELEASE_GRACE, || true, sleep, || now.get()));
        assert!(now.get() >= RELEASE_GRACE);
        assert!(now.get() < RELEASE_GRACE + ms(20), "it gives up soon after the grace");
    }

    #[test]
    fn hands_rest_after_a_quiet_moment_without_keys() {
        let mut rest = HandsRest::default();
        // Ctrl+Alt+Y still held: never rests, however long.
        assert!(!rest.feed(ms(0), (10, 10), true));
        assert!(!rest.feed(ms(500), (10, 10), true));
        // Released: the quiet moment starts now.
        assert!(!rest.feed(ms(600), (10, 10), false));
        assert!(!rest.feed(ms(800), (12, 11), false), "a little drift is still resting");
        assert!(rest.feed(ms(900), (12, 11), false));
    }

    #[test]
    fn a_moving_cursor_restarts_the_quiet_moment() {
        let mut rest = HandsRest::default();
        assert!(!rest.feed(ms(0), (100, 100), false));
        assert!(!rest.feed(ms(250), (180, 140), false), "the hand moved away from „Ja“");
        assert!(!rest.feed(ms(500), (180, 140), false));
        assert!(rest.feed(ms(550), (180, 140), false));
    }

    #[test]
    fn two_escapes_within_a_second_stop() {
        let mut d = EscDetector::default();
        assert!(!d.feed(true, ms(0)));
        assert!(!d.feed(true, ms(15)), "holding is one press");
        assert!(!d.feed(false, ms(100)));
        assert!(d.feed(true, ms(400)));
    }

    #[test]
    fn two_escapes_far_apart_do_not() {
        let mut d = EscDetector::default();
        assert!(!d.feed(true, ms(0)));
        assert!(!d.feed(false, ms(50)));
        assert!(!d.feed(true, ms(1500)), "the second press starts a new pair");
        assert!(!d.feed(false, ms(1550)));
        assert!(d.feed(true, ms(2200)));
    }

    #[test]
    fn the_pair_is_spent_after_it_fires() {
        let mut d = EscDetector::default();
        assert!(!d.feed(true, ms(0)));
        d.feed(false, ms(10));
        assert!(d.feed(true, ms(100)));
        d.feed(false, ms(110));
        assert!(!d.feed(true, ms(200)), "a third press is a first press");
    }

    #[test]
    fn a_held_key_that_never_releases_counts_once() {
        let mut d = EscDetector::default();
        for t in 0..100 {
            assert!(!d.feed(true, ms(t * 15)), "t={t}");
        }
    }

    /// A key source that plays `presses` taps of Escape and then stays up.
    fn taps(presses: u32) -> impl FnOnce() -> Box<dyn FnMut() -> bool> + Send + 'static {
        move || {
            let mut sample = 0;
            Box::new(move || {
                sample += 1;
                sample <= presses * 2 && sample % 2 == 1
            })
        }
    }

    #[test]
    fn the_watcher_reports_two_presses_once() {
        let (stopped, stops) = std::sync::mpsc::channel();
        let watcher = EscWatcher::watch(taps(2), move || {
            stopped.send(()).ok();
        });
        assert!(stops.recv_timeout(Duration::from_secs(10)).is_ok());
        assert!(stops.recv_timeout(ms(100)).is_err());
        drop(watcher);
        // The thread ended and let go of its sender.
        assert!(matches!(
            stops.recv_timeout(Duration::from_secs(10)),
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected)
        ));
    }

    #[test]
    fn the_deny_list_matches_case_insensitively() {
        for (process, app) in [
            ("KeePass", ""),
            ("KeePassXC", "KeePassXC"),
            ("Bitwarden", ""),
            ("1Password", ""),
            ("lastpass", ""),
            ("Dashlane", ""),
            ("Enpass", ""),
            ("NordPass", ""),
            ("RoboForm", ""),
            ("ProtonPass", ""),
            ("", "Proton Pass"),
            ("KeeperPasswordManager", ""),
            ("CredentialUIBroker", ""),
            ("consent", ""),
            ("Consent.exe", ""),
            ("", "Windows Security"),
            ("LogonUI", ""),
        ] {
            assert!(is_sensitive(process, app), "{process:?} {app:?}");
        }
    }

    #[test]
    fn the_app_name_is_a_lower_case_file_name_or_nothing() {
        assert_eq!(app_name("POWERPNT.EXE").as_deref(), Some("powerpnt.exe"));
        assert_eq!(app_name("msedge.exe").as_deref(), Some("msedge.exe"));
        assert_eq!(app_name("notepad++.exe").as_deref(), Some("notepad++.exe"));
        assert_eq!(app_name("my_app-2.exe").as_deref(), Some("my_app-2.exe"));
        assert_eq!(app_name(&"a".repeat(64)).map(|n| n.len()), Some(64));
        for bad in ["", "   ", "Microsoft Edge.exe", "tool\\x.exe", "c:", "ä.exe", "x/y"] {
            assert_eq!(app_name(bad), None, "{bad:?}");
        }
        assert_eq!(app_name(&"a".repeat(65)), None);
    }

    #[test]
    fn ordinary_windows_are_fine() {
        for (process, app) in [
            ("chrome", "Google Chrome"),
            ("notepad", "Notepad"),
            ("explorer", "File Explorer"),
            ("WINWORD", "Word"),
            ("consenter", ""),
            ("", ""),
        ] {
            assert!(!is_sensitive(process, app), "{process:?} {app:?}");
        }
    }
}
