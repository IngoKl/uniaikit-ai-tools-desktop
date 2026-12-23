//! Watching the bound buttons (the dictation button and, optionally,
//! „Diktieren + glätten“).
//!
//! Combos, F13–F24 and the Copilot key go through the global-shortcut
//! plugin (`RegisterHotKey`): Windows reports press and release and keeps
//! the combo from other apps while it is registered. A lone Right Ctrl /
//! Right Alt and the mouse side buttons cannot be registered that way; a
//! thread polls their state every 15 ms (`device_query`, no hook). It
//! compares only the bound button and the fact that some other key is down
//! (to tell Right Ctrl + C from Right Ctrl alone); it never keeps, sends or
//! logs which keys were pressed.

use std::str::FromStr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use device_query::{DeviceQuery, DeviceState, Keycode};
use tauri::{AppHandle, Runtime};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

use super::binding::{Binding, LoneKey, MouseSide, Trigger};
use super::DictationCode;

const POLL_EVERY: Duration = Duration::from_millis(15);

/// Called with every press and release of the bound button.
pub type OnTrigger = Arc<dyn Fn(Trigger) + Send + Sync>;

/// A button that cannot be watched, and why.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Refused {
    pub binding: Binding,
    pub code: DictationCode,
}

enum Active {
    Shortcut(Shortcut),
    Poller(Arc<AtomicBool>),
}

/// The active bindings: the dictation button and, optionally,
/// „Diktieren + glätten“.
#[derive(Default)]
pub struct Hotkeys {
    active: Mutex<Vec<Active>>,
}

impl Hotkeys {
    /// Watches `bindings` instead of whatever was watched before. When one
    /// cannot be watched, none is.
    pub fn activate<R: Runtime>(
        &self,
        app: &AppHandle<R>,
        bindings: Vec<(Binding, OnTrigger)>,
    ) -> Result<(), Refused> {
        self.deactivate(app);
        let mut started = Vec::new();
        for (binding, on) in bindings {
            match watch(app, &binding, on) {
                Ok(active) => started.push(active),
                Err(code) => {
                    for active in started {
                        stop(app, active);
                    }
                    return Err(Refused { binding, code });
                }
            }
        }
        *self.active.lock().unwrap_or_else(PoisonError::into_inner) = started;
        Ok(())
    }

    /// Stops watching (dictation off, capture field open, sign-out).
    pub fn deactivate<R: Runtime>(&self, app: &AppHandle<R>) {
        let previous =
            std::mem::take(&mut *self.active.lock().unwrap_or_else(PoisonError::into_inner));
        for active in previous {
            stop(app, active);
        }
    }
}

fn watch<R: Runtime>(
    app: &AppHandle<R>,
    binding: &Binding,
    on: OnTrigger,
) -> Result<Active, DictationCode> {
    Ok(match binding {
        Binding::Shortcut(combo) => {
            let shortcut = Shortcut::from_str(combo).map_err(|_| DictationCode::BindingInvalid)?;
            app.global_shortcut()
                .on_shortcut(shortcut, move |_, _, event| {
                    on(match event.state() {
                        ShortcutState::Pressed => Trigger::Pressed,
                        ShortcutState::Released => Trigger::Released,
                    });
                })
                .map_err(|error| {
                    // RegisterHotKey fails when another app holds the combo.
                    log::info!("the dictation shortcut cannot be registered: {error}");
                    DictationCode::ShortcutTaken
                })?;
            Active::Shortcut(shortcut)
        }
        Binding::LoneKey(key) => Active::Poller(spawn_poller(Watched::Key(*key), on)?),
        Binding::MouseButton(button) => Active::Poller(spawn_poller(Watched::Mouse(*button), on)?),
    })
}

fn stop<R: Runtime>(app: &AppHandle<R>, active: Active) {
    match active {
        Active::Shortcut(shortcut) => {
            if let Err(error) = app.global_shortcut().unregister(shortcut) {
                log::warn!("cannot unregister the dictation shortcut: {error}");
            }
        }
        Active::Poller(stop) => stop.store(true, Ordering::Relaxed),
    }
}

#[derive(Clone, Copy)]
enum Watched {
    Key(LoneKey),
    Mouse(MouseSide),
}

impl Watched {
    fn keycode(key: LoneKey) -> Keycode {
        match key {
            LoneKey::RightCtrl => Keycode::RControl,
            LoneKey::RightAlt => Keycode::RAlt,
        }
    }

    /// `(bound button down, another key down)`.
    fn read(self, state: &DeviceState) -> (bool, bool) {
        match self {
            Self::Key(key) => {
                let code = Self::keycode(key);
                let keys = state.get_keys();
                let down = keys.contains(&code);
                // Right Alt on German layouts is AltGr: Windows adds a Left Ctrl.
                let other = keys
                    .iter()
                    .any(|k| *k != code && !(key == LoneKey::RightAlt && *k == Keycode::LControl));
                (down, other)
            }
            Self::Mouse(button) => {
                let index = match button {
                    MouseSide::X1 => 4,
                    MouseSide::X2 => 5,
                };
                (state.get_mouse().button_pressed.get(index).copied().unwrap_or(false), false)
            }
        }
    }
}

/// What the poller reports for one reading; pure, for tests.
#[allow(clippy::fn_params_excessive_bools)]
fn step(was_down: bool, canceled: bool, down: bool, other: bool) -> (Option<Trigger>, bool) {
    match (was_down, down) {
        // Pressed together with another key: a combo, not ours.
        (false, true) if other => (None, true),
        (false, true) => (Some(Trigger::Pressed), false),
        (true, true) if other && !canceled => (Some(Trigger::Canceled), true),
        (true, false) if !canceled => (Some(Trigger::Released), false),
        (true, false) => (None, false),
        _ => (None, canceled),
    }
}

fn spawn_poller(watched: Watched, on: OnTrigger) -> Result<Arc<AtomicBool>, DictationCode> {
    let stop = Arc::new(AtomicBool::new(false));
    let stopped = stop.clone();
    std::thread::Builder::new()
        .name("dictation-button".into())
        .spawn(move || {
            let state = DeviceState::new();
            let (mut was_down, mut canceled) = (watched.read(&state).0, true);
            while !stopped.load(Ordering::Relaxed) {
                std::thread::sleep(POLL_EVERY);
                let (down, other) = watched.read(&state);
                let (trigger, now_canceled) = step(was_down, canceled, down, other);
                if let Some(trigger) = trigger {
                    on(trigger);
                }
                was_down = down;
                canceled = now_canceled;
            }
        })
        .map_err(|_| DictationCode::ShortcutTaken)?;
    Ok(stop)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_poller_reports_press_and_release_of_the_button_alone() {
        assert_eq!(step(false, false, true, false), (Some(Trigger::Pressed), false));
        assert_eq!(step(true, false, true, false), (None, false));
        assert_eq!(step(true, false, false, false), (Some(Trigger::Released), false));
        assert_eq!(step(false, false, false, false), (None, false));
    }

    #[test]
    fn a_combo_with_the_button_cancels_or_never_starts() {
        // Right Ctrl, then C: the recording is thrown away, the release is quiet.
        assert_eq!(step(true, false, true, true), (Some(Trigger::Canceled), true));
        assert_eq!(step(true, true, true, true), (None, true));
        assert_eq!(step(true, true, false, false), (None, false));
        // Pressed while another key is already down: nothing at all.
        assert_eq!(step(false, false, true, true), (None, true));
        assert_eq!(step(true, true, false, false), (None, false));
    }
}
