//! Pasting the text where the cursor was.
//!
//! At the press the core notes the foreground window (`active-win-pos-rs`).
//! When the text is ready and the same window is still in front, it saves
//! the clipboard's text, puts the dictation there, waits until the bound
//! modifiers are physically up, sends Ctrl+V (`enigo`, `SendInput`) and puts
//! the old text back shortly after. If the window changed, or Windows
//! refused the input (an elevated window: UIPI), the text stays on the
//! clipboard and the person is told.
//!
//! The window is checked again right before the keystrokes go out, so a
//! switch while the modifiers were still held never pastes into the wrong
//! window. The text is cleaned first ([`sanitize`]: no control characters
//! but line breaks and tabs, `\n` line ends, at most [`MAX_PASTE_CHARS`]),
//! and the dictation is put on the clipboard with Windows' flags that keep
//! it out of the clipboard history and the cloud clipboard.
//!
//! Limits (docs/architecture.md#dictation): only text on the clipboard is restored (an image
//! there is replaced); password fields are not detected (no UI Automation
//! without `unsafe`), so dictating into one pastes like any field.

use std::thread::sleep;
use std::time::{Duration, Instant};

#[cfg(windows)]
use arboard::SetExtWindows;
use device_query::{DeviceQuery, DeviceState, Keycode};
use enigo::{Direction, Enigo, Key, Keyboard, Settings};
use serde::Serialize;

/// The longest dictation pasted; anything beyond is cut off.
pub const MAX_PASTE_CHARS: usize = 20_000;

/// Whether `c` is a bidirectional override or isolate, which could make the
/// pasted text read differently from what it is.
fn is_bidi_control(c: char) -> bool {
    matches!(c, '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}')
}

/// A character no shown or pasted text keeps: a control character or a
/// bidi override (also used for toast texts, `learning.rs`).
pub fn is_hidden_control(c: char) -> bool {
    c.is_control() || is_bidi_control(c)
}

/// The text as it may be pasted (and sent to the cleanup): line ends as
/// `\n`, no control characters but `\n` and `\t`, no bidi overrides, at
/// most [`MAX_PASTE_CHARS`] characters.
pub fn sanitize(text: &str) -> String {
    let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
    normalized
        .chars()
        .filter(|&c| c == '\n' || c == '\t' || !is_hidden_control(c))
        .take(MAX_PASTE_CHARS)
        .collect()
}

/// Puts `text` on the clipboard, kept out of Windows' clipboard history and
/// cloud clipboard.
fn put_text(clipboard: &mut arboard::Clipboard, text: &str) -> Result<(), arboard::Error> {
    let set = clipboard.set();
    #[cfg(windows)]
    let set = set.exclude_from_history().exclude_from_cloud();
    set.text(text)
}

/// How the text arrived.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PasteOutcome {
    Pasted,
    /// Another window is in front now; the text is on the clipboard.
    FocusChanged,
    /// Windows refused the keystrokes (e.g. an admin window); the text is on the clipboard.
    Blocked,
    /// Not even the clipboard could be written.
    Failed,
}

/// An opaque id of the foreground window, to compare later.
pub fn foreground_window() -> Option<String> {
    active_win_pos_rs::get_active_window().ok().map(|window| window.window_id)
}

/// Whether the text may go into the window that is in front now.
pub fn same_window(at_press: Option<&str>, now: Option<&str>) -> bool {
    match (at_press, now) {
        (Some(before), Some(after)) => before == after,
        // Unknown on either side: paste into the current focus.
        _ => true,
    }
}

const MODIFIERS: [Keycode; 8] = [
    Keycode::LControl,
    Keycode::RControl,
    Keycode::LShift,
    Keycode::RShift,
    Keycode::LAlt,
    Keycode::RAlt,
    Keycode::LMeta,
    Keycode::RMeta,
];

/// Waits (up to 1.5 s) until no modifier is held: a held Alt or Win would
/// turn Ctrl+V into another shortcut. Only the modifiers are looked at.
fn wait_for_modifiers_up() {
    let state = DeviceState::new();
    let deadline = Instant::now() + Duration::from_millis(1500);
    while Instant::now() < deadline {
        let held = state.get_keys().iter().any(|key| MODIFIERS.contains(key));
        if !held {
            return;
        }
        sleep(Duration::from_millis(15));
    }
}

fn send_ctrl_v(enigo: &mut Enigo) -> enigo::InputResult<()> {
    enigo.key(Key::Control, Direction::Press)?;
    let pasted = enigo.key(Key::Unicode('v'), Direction::Click);
    // Always let go of Ctrl, even when V failed.
    let released = enigo.key(Key::Control, Direction::Release);
    pasted.and(released)
}

/// Pastes `text` (blocking; call it off the main thread). The text is
/// [`sanitize`]d first.
pub fn paste(text: &str, window_at_press: Option<&str>) -> PasteOutcome {
    let text = sanitize(text);
    let text = text.as_str();
    let Ok(mut clipboard) = arboard::Clipboard::new() else { return PasteOutcome::Failed };
    let on_clipboard = |clipboard: &mut arboard::Clipboard| {
        if put_text(clipboard, text).is_ok() {
            PasteOutcome::FocusChanged
        } else {
            PasteOutcome::Failed
        }
    };
    if !same_window(window_at_press, foreground_window().as_deref()) {
        return on_clipboard(&mut clipboard);
    }
    let previous = clipboard.get_text().ok();
    if put_text(&mut clipboard, text).is_err() {
        return PasteOutcome::Failed;
    }
    wait_for_modifiers_up();
    // Give the clipboard owner change a moment to settle.
    sleep(Duration::from_millis(40));
    // The person may have switched windows while the keys were held: check
    // again right before the keystrokes; the text then stays on the clipboard.
    if !same_window(window_at_press, foreground_window().as_deref()) {
        return PasteOutcome::FocusChanged;
    }
    let sent = Enigo::new(&Settings::default()).map_err(|_| ()).and_then(|mut enigo| {
        send_ctrl_v(&mut enigo).map_err(|_| ()).or_else(|()| {
            // Some apps ignore synthetic Ctrl+V; type the text instead,
            // but only into the window of the press.
            if same_window(window_at_press, foreground_window().as_deref()) {
                enigo.text(text).map_err(|_| ())
            } else {
                Err(())
            }
        })
    });
    if sent.is_err() {
        return if same_window(window_at_press, foreground_window().as_deref()) {
            PasteOutcome::Blocked
        } else {
            PasteOutcome::FocusChanged
        };
    }
    // Restore the old text once the target has read the clipboard, unless
    // the person copied something else meanwhile.
    sleep(Duration::from_millis(400));
    if let Some(previous) = previous {
        if clipboard.get_text().ok().as_deref() == Some(text) {
            let _ = put_text(&mut clipboard, &previous);
        }
    }
    PasteOutcome::Pasted
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pastes_only_into_the_window_of_the_press() {
        assert!(same_window(Some("42"), Some("42")));
        assert!(!same_window(Some("42"), Some("7")));
        assert!(same_window(None, Some("7")), "unknown at the press: current focus");
        assert!(same_window(Some("42"), None));
    }

    #[test]
    fn pasted_text_is_sanitized() {
        assert_eq!(sanitize("Hallo\r\nWelt\rzwei"), "Hallo\nWelt\nzwei");
        assert_eq!(sanitize("a\tb\nc"), "a\tb\nc");
        assert_eq!(sanitize("a\u{1b}[2Jb\u{0}c\u{7f}d\u{85}e"), "a[2Jbcde");
        assert_eq!(sanitize("abc\u{202E}fdp.exe\u{2066}x\u{2069}"), "abcfdp.exex");
        assert_eq!(sanitize("Grüße, 你好 🙂"), "Grüße, 你好 🙂");
        let long = "ä".repeat(MAX_PASTE_CHARS + 50);
        assert_eq!(sanitize(&long).chars().count(), MAX_PASTE_CHARS);
        assert_eq!(sanitize(&sanitize("x\r\ny")), sanitize("x\r\ny"), "idempotent");
    }

    #[test]
    fn outcomes_serialize_for_the_ui() {
        assert_eq!(
            serde_json::to_value(PasteOutcome::FocusChanged).unwrap_or_default(),
            "focus_changed"
        );
    }
}
