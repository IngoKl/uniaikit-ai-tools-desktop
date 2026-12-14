//! The dictation button („Diktiertaste“): what the person bound and how it
//! behaves when pressed and released.
//!
//! A binding is `{kind, value}` on the wire and in the store:
//! - `shortcut`: a key combo, a lone F13–F24/Pause/Scroll Lock or the
//!   Copilot key (`Shift+Super+F23`), registered with `RegisterHotKey`
//!   through the global-shortcut plugin (press and release, no hook);
//! - `lone_key`: Right Ctrl or Right Alt alone, polled (`device_query`);
//! - `mouse_button`: the side buttons X1/X2, polled.
//!
//! Polled buttons keep their normal action (X1 still means „Zurück“ in the
//! browser, Right Ctrl still acts as Ctrl); the UI says so next to them.
//! The UI records the binding (the capture field reads the next key in its
//! own window); the core only checks and normalises it here.

use std::time::Duration;

use serde::{Deserialize, Serialize};

use super::DictationCode;

/// The Copilot key on new laptops sends this combo.
pub const COPILOT_SHORTCUT: &str = "Shift+Super+F23";
/// A press shorter than this is an accidental tap and is ignored.
pub const MIN_HOLD: Duration = Duration::from_millis(300);

/// A modifier key alone, watched by polling.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LoneKey {
    RightCtrl,
    RightAlt,
}

/// A mouse side button, watched by polling.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MouseSide {
    X1,
    X2,
}

/// The bound button.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", content = "value", rename_all = "snake_case")]
pub enum Binding {
    /// A canonical combo such as `Ctrl+Alt+D` (see [`normalize_shortcut`]).
    Shortcut(String),
    LoneKey(LoneKey),
    MouseButton(MouseSide),
}

impl Default for Binding {
    /// Right Ctrl: on every keyboard. The UI offers the Copilot key as a
    /// one-click choice (whether a PC has one cannot be read safely).
    fn default() -> Self {
        Self::LoneKey(LoneKey::RightCtrl)
    }
}

impl Binding {
    /// Checks and normalises a binding that came from the web view.
    pub fn validated(self) -> Result<Self, DictationCode> {
        match self {
            Self::Shortcut(raw) => normalize_shortcut(&raw).map(Self::Shortcut),
            other => Ok(other),
        }
    }

    /// The Copilot key may send only a tap; a short press then starts a
    /// recording that the next press stops (toggle), instead of being ignored.
    pub fn taps_toggle(&self) -> bool {
        matches!(self, Self::Shortcut(s) if s == COPILOT_SHORTCUT)
    }
}

const MODIFIERS: [&str; 4] = ["Ctrl", "Alt", "Shift", "Super"];

/// The canonical name of a main key, or `None` when it cannot be bound.
fn canonical_key(token: &str) -> Option<String> {
    let upper = token.trim().to_ascii_uppercase();
    let named = match upper.as_str() {
        "PAUSE" | "PAUSEBREAK" => Some("Pause"),
        "SCROLLLOCK" => Some("ScrollLock"),
        "SPACE" => Some("Space"),
        "INSERT" => Some("Insert"),
        "HOME" => Some("Home"),
        "END" => Some("End"),
        "PAGEUP" => Some("PageUp"),
        "PAGEDOWN" => Some("PageDown"),
        _ => None,
    };
    if let Some(name) = named {
        return Some(name.to_owned());
    }
    if let Some(number) = upper.strip_prefix('F').and_then(|n| n.parse::<u8>().ok()) {
        return (1..=24).contains(&number).then(|| format!("F{number}"));
    }
    let single =
        upper.strip_prefix("KEY").or_else(|| upper.strip_prefix("DIGIT")).unwrap_or(&upper);
    let mut chars = single.chars();
    match (chars.next(), chars.next()) {
        (Some(c), None) if c.is_ascii_alphanumeric() => Some(c.to_string()),
        _ => None,
    }
}

fn canonical_modifier(token: &str) -> Option<&'static str> {
    match token.trim().to_ascii_uppercase().as_str() {
        "CTRL" | "CONTROL" | "STRG" => Some("Ctrl"),
        "ALT" | "OPTION" => Some("Alt"),
        "SHIFT" | "UMSCHALT" => Some("Shift"),
        "SUPER" | "WIN" | "META" | "CMD" | "COMMAND" => Some("Super"),
        _ => None,
    }
}

/// `F<n>` for a function key, else `None`.
fn function_number(key: &str) -> Option<u8> {
    key.strip_prefix('F').and_then(|n| n.parse().ok())
}

/// Checks a combo and writes it canonically: modifiers in the order
/// Ctrl, Alt, Shift, Super, then one main key (`Ctrl+Alt+D`).
///
/// Refused with `binding_invalid`: no or two main keys, unknown names, a
/// letter, digit or navigation key with fewer than two modifiers (it would
/// take the key from every app), F1–F12 alone. Refused with
/// `shortcut_reserved`: combos Windows keeps for itself (Win + letter,
/// Alt+F4, Alt+Space, Ctrl+F4).
pub fn normalize_shortcut(raw: &str) -> Result<String, DictationCode> {
    let mut mods = [false; 4];
    let mut key: Option<String> = None;
    for token in raw.split('+') {
        if token.trim().is_empty() {
            return Err(DictationCode::BindingInvalid);
        }
        if let Some(modifier) = canonical_modifier(token) {
            let index = MODIFIERS.iter().position(|m| *m == modifier).unwrap_or_default();
            mods[index] = true;
            continue;
        }
        if key.is_some() {
            return Err(DictationCode::BindingInvalid);
        }
        key = Some(canonical_key(token).ok_or(DictationCode::BindingInvalid)?);
    }
    let key = key.ok_or(DictationCode::BindingInvalid)?;
    let [ctrl, alt, shift, sup] = mods;
    let count = mods.iter().filter(|m| **m).count();
    let function = function_number(&key);

    let lone_ok = matches!(function, Some(13..=24)) || key == "Pause" || key == "ScrollLock";
    let needs_two = function.is_none() && !lone_ok;
    if count == 0 && !lone_ok {
        return Err(DictationCode::BindingInvalid);
    }
    let letter_like = key.len() == 1;
    // Windows keeps Win + letter/digit (and with Shift) for itself.
    if sup && letter_like && !ctrl && !alt {
        return Err(DictationCode::ShortcutReserved);
    }
    if (alt && !ctrl && !shift && !sup && (key == "F4" || key == "Space"))
        || (ctrl && !alt && !shift && !sup && key == "F4")
    {
        return Err(DictationCode::ShortcutReserved);
    }
    if needs_two && count < 2 {
        return Err(DictationCode::BindingInvalid);
    }
    let mut parts: Vec<&str> = MODIFIERS
        .iter()
        .zip([ctrl, alt, shift, sup])
        .filter(|(_, on)| *on)
        .map(|(m, _)| *m)
        .collect();
    parts.push(&key);
    Ok(parts.join("+"))
}

/// Hold („Halten“) or toggle („Antippen“).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TriggerMode {
    #[default]
    Hold,
    Toggle,
}

/// What the button did.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Trigger {
    Pressed,
    Released,
    /// A polled lone key turned out to be part of a combo (Right Ctrl + C).
    Cancelled,
}

/// What the dictation should do after a [`Trigger`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Action {
    None,
    Start,
    /// Stop and recognise.
    Stop,
    /// Stop and throw the audio away.
    Discard,
}

/// Turns presses and releases into start/stop, for hold and toggle mode.
/// Times are passed in, so the rules are testable without a clock.
#[derive(Debug, Default)]
pub struct PressLogic {
    recording: bool,
    /// When the current recording's press happened.
    pressed_at: Option<Duration>,
    /// A tap started a toggle-style recording in hold mode (Copilot key).
    latched: bool,
}

impl PressLogic {
    pub fn is_recording(&self) -> bool {
        self.recording
    }

    /// Forgets the current recording (it ended for another reason).
    pub fn reset(&mut self) {
        *self = Self::default();
    }

    /// `now` is any monotonic time (e.g. since app start).
    pub fn on(
        &mut self,
        trigger: Trigger,
        now: Duration,
        mode: TriggerMode,
        taps_toggle: bool,
    ) -> Action {
        match (trigger, self.recording) {
            (Trigger::Cancelled, true) => {
                self.reset();
                Action::Discard
            }
            (Trigger::Pressed, false) => {
                self.recording = true;
                self.pressed_at = Some(now);
                self.latched = false;
                Action::Start
            }
            (Trigger::Pressed, true) if mode == TriggerMode::Toggle || self.latched => {
                self.reset();
                Action::Stop
            }
            (Trigger::Released, true) if mode == TriggerMode::Hold && !self.latched => {
                let held = now.saturating_sub(self.pressed_at.unwrap_or(now));
                if held >= MIN_HOLD {
                    self.reset();
                    Action::Stop
                } else if taps_toggle {
                    self.latched = true;
                    Action::None
                } else {
                    self.reset();
                    Action::Discard
                }
            }
            _ => Action::None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ok(raw: &str) -> String {
        normalize_shortcut(raw).unwrap_or_else(|code| format!("ERR {code:?}"))
    }

    #[test]
    fn combos_are_written_canonically() {
        assert_eq!(ok("ctrl+alt+d"), "Ctrl+Alt+D");
        assert_eq!(ok("Alt+Control+KeyD"), "Ctrl+Alt+D");
        assert_eq!(ok("Win+Shift+F23"), COPILOT_SHORTCUT);
        assert_eq!(ok("F13"), "F13");
        assert_eq!(ok("f24"), "F24");
        assert_eq!(ok("Pause"), "Pause");
        assert_eq!(ok("Ctrl+Shift+Space"), "Ctrl+Shift+Space");
        assert_eq!(ok("Ctrl+F9"), "Ctrl+F9");
        assert_eq!(ok("Strg+Alt+Digit5"), "Ctrl+Alt+5");
    }

    #[test]
    fn combos_that_would_take_keys_from_other_apps_are_refused() {
        for bad in [
            "D",
            "Ctrl+D",
            "Alt+D",
            "Shift+D",
            "F5",
            "Space",
            "Ctrl+Space",
            "",
            "Ctrl+",
            "Ctrl+Alt",
        ] {
            assert_eq!(normalize_shortcut(bad), Err(DictationCode::BindingInvalid), "{bad:?}");
        }
        assert_eq!(normalize_shortcut("Ctrl+A+B"), Err(DictationCode::BindingInvalid));
        assert_eq!(normalize_shortcut("Ctrl+Alt+Ä"), Err(DictationCode::BindingInvalid));
        assert_eq!(normalize_shortcut("F25"), Err(DictationCode::BindingInvalid));
    }

    #[test]
    fn combos_windows_keeps_are_reserved() {
        for reserved in ["Super+L", "Super+Shift+S", "Alt+F4", "Alt+Space", "Ctrl+F4"] {
            assert_eq!(
                normalize_shortcut(reserved),
                Err(DictationCode::ShortcutReserved),
                "{reserved}"
            );
        }
    }

    #[test]
    fn every_canonical_combo_registers_with_the_plugin() {
        use std::str::FromStr;
        use tauri_plugin_global_shortcut::Shortcut;
        for combo in [
            "Ctrl+Alt+D",
            COPILOT_SHORTCUT,
            "F13",
            "F24",
            "Pause",
            "ScrollLock",
            "Ctrl+Shift+Space",
            "Ctrl+Alt+5",
            "Ctrl+Alt+PageUp",
        ] {
            let canonical = ok(combo);
            assert!(Shortcut::from_str(&canonical).is_ok(), "{canonical}");
        }
    }

    #[test]
    fn bindings_serialise_as_kind_and_value() {
        let json = serde_json::to_value(Binding::Shortcut("Ctrl+Alt+D".into())).unwrap_or_default();
        assert_eq!(json, serde_json::json!({"kind": "shortcut", "value": "Ctrl+Alt+D"}));
        let json = serde_json::to_value(Binding::LoneKey(LoneKey::RightCtrl)).unwrap_or_default();
        assert_eq!(json, serde_json::json!({"kind": "lone_key", "value": "right_ctrl"}));
        let parsed: Binding =
            serde_json::from_value(serde_json::json!({"kind": "mouse_button", "value": "x2"}))
                .unwrap_or_default();
        assert_eq!(parsed, Binding::MouseButton(MouseSide::X2));
        assert!(serde_json::from_value::<Binding>(
            serde_json::json!({"kind": "lone_key", "value": "left_shift"})
        )
        .is_err());
    }

    #[test]
    fn validation_normalises_shortcuts_only() {
        assert_eq!(
            Binding::Shortcut("alt+ctrl+d".into()).validated(),
            Ok(Binding::Shortcut("Ctrl+Alt+D".into()))
        );
        assert_eq!(
            Binding::MouseButton(MouseSide::X1).validated(),
            Ok(Binding::MouseButton(MouseSide::X1))
        );
        assert!(Binding::Shortcut(COPILOT_SHORTCUT.into()).taps_toggle());
    }

    const MS: fn(u64) -> Duration = Duration::from_millis;

    #[test]
    fn hold_mode_records_while_held_and_ignores_taps() {
        let mut logic = PressLogic::default();
        assert_eq!(logic.on(Trigger::Pressed, MS(0), TriggerMode::Hold, false), Action::Start);
        assert_eq!(
            logic.on(Trigger::Pressed, MS(100), TriggerMode::Hold, false),
            Action::None,
            "key repeat"
        );
        assert_eq!(logic.on(Trigger::Released, MS(2000), TriggerMode::Hold, false), Action::Stop);
        assert_eq!(logic.on(Trigger::Pressed, MS(3000), TriggerMode::Hold, false), Action::Start);
        assert_eq!(
            logic.on(Trigger::Released, MS(3100), TriggerMode::Hold, false),
            Action::Discard
        );
        assert!(!logic.is_recording());
        assert_eq!(logic.on(Trigger::Released, MS(3200), TriggerMode::Hold, false), Action::None);
    }

    #[test]
    fn toggle_mode_starts_and_stops_on_presses() {
        let mut logic = PressLogic::default();
        assert_eq!(logic.on(Trigger::Pressed, MS(0), TriggerMode::Toggle, false), Action::Start);
        assert_eq!(logic.on(Trigger::Released, MS(50), TriggerMode::Toggle, false), Action::None);
        assert_eq!(logic.on(Trigger::Pressed, MS(5000), TriggerMode::Toggle, false), Action::Stop);
    }

    #[test]
    fn a_tapping_copilot_key_falls_back_to_toggle() {
        let mut logic = PressLogic::default();
        assert_eq!(logic.on(Trigger::Pressed, MS(0), TriggerMode::Hold, true), Action::Start);
        assert_eq!(logic.on(Trigger::Released, MS(20), TriggerMode::Hold, true), Action::None);
        assert!(logic.is_recording());
        assert_eq!(logic.on(Trigger::Released, MS(900), TriggerMode::Hold, true), Action::None);
        assert_eq!(logic.on(Trigger::Pressed, MS(4000), TriggerMode::Hold, true), Action::Stop);
        // Held long enough, it behaves like any held button.
        assert_eq!(logic.on(Trigger::Pressed, MS(5000), TriggerMode::Hold, true), Action::Start);
        assert_eq!(logic.on(Trigger::Released, MS(6000), TriggerMode::Hold, true), Action::Stop);
    }

    #[test]
    fn a_cancelled_lone_key_discards() {
        let mut logic = PressLogic::default();
        assert_eq!(logic.on(Trigger::Cancelled, MS(0), TriggerMode::Hold, false), Action::None);
        logic.on(Trigger::Pressed, MS(0), TriggerMode::Hold, false);
        assert_eq!(
            logic.on(Trigger::Cancelled, MS(500), TriggerMode::Hold, false),
            Action::Discard
        );
        assert!(!logic.is_recording());
    }
}
