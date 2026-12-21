//! `"ctrl+shift+s"` as keys to press.
//!
//! Lower case, `+`-joined: up to three modifiers (`ctrl`, `shift`, `alt`)
//! and then exactly one main key. The main key comes from a whitelist:
//! letters, digits, F1–F12, the editing and navigation keys. There is no
//! Windows key (Win+R would start programs) and no way to name any other
//! key code. A letter or digit needs `ctrl` or `alt`: text goes through
//! `type`, so typing key by key cannot slip past the platform's submit
//! gate (the platform's `normalize_keys` refuses the same).
//!
//! [`risky`] mirrors the platform's list of combos that can close, delete
//! or send on their own (`policy._risky_key`); `act.rs` refuses an
//! unconfirmed batch holding one.

use enigo::Key;

use crate::folders::ToolError;

/// At most this many modifiers in one combo.
const MAX_MODIFIERS: usize = 3;

/// The keys of `combo`, modifiers first, the main key last.
pub fn parse(combo: &str) -> Result<Vec<Key>, ToolError> {
    let bad = |what: &str| ToolError::bad_arguments(&format!("`keys`: {what}"));
    let parts: Vec<String> = combo.split('+').map(|p| p.trim().to_ascii_lowercase()).collect();
    if parts.iter().any(String::is_empty) {
        return Err(bad("empty key name"));
    }
    let Some((main, modifiers)) = parts.split_last() else {
        return Err(bad("empty key name"));
    };
    if modifiers.len() > MAX_MODIFIERS {
        return Err(bad("too many modifiers"));
    }
    let mut keys = Vec::with_capacity(parts.len());
    for name in modifiers {
        let key = modifier(name)
            .ok_or_else(|| bad("only ctrl, shift and alt may come before the last key"))?;
        if keys.contains(&key) {
            return Err(bad("a modifier is named twice"));
        }
        keys.push(key);
    }
    let main = main_key(main).ok_or_else(|| bad("unknown key name"))?;
    if matches!(main, Key::Unicode(_)) && !keys.iter().any(|k| matches!(k, Key::Control | Key::Alt))
    {
        return Err(bad("letters and digits need ctrl or alt; type text with `type`"));
    }
    keys.push(main);
    Ok(keys)
}

/// Whether a parsed combo can close, delete or send on its own, so it may
/// run only with the person's yes: Delete with anything, Ctrl/Alt+F4,
/// Ctrl+W/Q/D, Ctrl+Esc, Enter with Ctrl or Alt (Shift+Enter is a line
/// break), Alt with anything but Tab and the arrows (Alt+S sends, an Alt
/// menu can close). The Windows key cannot be named at all.
pub fn risky(keys: &[Key]) -> bool {
    let Some((main, modifiers)) = keys.split_last() else { return false };
    let ctrl = modifiers.contains(&Key::Control);
    let alt = modifiers.contains(&Key::Alt);
    let alt_harmless =
        matches!(main, Key::Tab | Key::UpArrow | Key::DownArrow | Key::LeftArrow | Key::RightArrow);
    match main {
        Key::Delete => true,
        // With Alt every one of these is risky anyway (the last arm).
        Key::F4 | Key::Unicode('w' | 'q' | 'd') | Key::Escape | Key::Return => ctrl || alt,
        _ => alt && !alt_harmless,
    }
}

fn modifier(name: &str) -> Option<Key> {
    match name {
        "ctrl" | "control" => Some(Key::Control),
        "shift" => Some(Key::Shift),
        "alt" => Some(Key::Alt),
        _ => None,
    }
}

fn main_key(name: &str) -> Option<Key> {
    let mut chars = name.chars();
    if let (Some(c), None) = (chars.next(), chars.next()) {
        return (c.is_ascii_lowercase() || c.is_ascii_digit()).then_some(Key::Unicode(c));
    }
    if let Some(number) = name.strip_prefix('f').and_then(|n| n.parse::<u8>().ok()) {
        return function_key(number);
    }
    Some(match name {
        "enter" | "return" => Key::Return,
        "tab" => Key::Tab,
        "space" => Key::Space,
        "escape" | "esc" => Key::Escape,
        "backspace" => Key::Backspace,
        "delete" | "del" => Key::Delete,
        "home" => Key::Home,
        "end" => Key::End,
        "pageup" => Key::PageUp,
        "pagedown" => Key::PageDown,
        "up" => Key::UpArrow,
        "down" => Key::DownArrow,
        "left" => Key::LeftArrow,
        "right" => Key::RightArrow,
        _ => return None,
    })
}

fn function_key(number: u8) -> Option<Key> {
    Some(match number {
        1 => Key::F1,
        2 => Key::F2,
        3 => Key::F3,
        4 => Key::F4,
        5 => Key::F5,
        6 => Key::F6,
        7 => Key::F7,
        8 => Key::F8,
        9 => Key::F9,
        10 => Key::F10,
        11 => Key::F11,
        12 => Key::F12,
        _ => return None,
    })
}

/// Whether the combo presses Escape (the Esc-Esc watcher must not mistake
/// our own key for the person's).
pub fn presses_escape(keys: &[Key]) -> bool {
    keys.contains(&Key::Escape)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_combos() {
        assert_eq!(
            parse("ctrl+shift+s").ok(),
            Some(vec![Key::Control, Key::Shift, Key::Unicode('s')])
        );
        assert_eq!(parse("enter").ok(), Some(vec![Key::Return]));
        assert_eq!(parse("Alt+F4").ok(), Some(vec![Key::Alt, Key::F4]));
        assert_eq!(parse("ctrl + a").ok(), Some(vec![Key::Control, Key::Unicode('a')]));
        assert_eq!(parse("pagedown").ok(), Some(vec![Key::PageDown]));
        assert_eq!(parse("alt+5").ok(), Some(vec![Key::Alt, Key::Unicode('5')]));
        assert_eq!(parse("shift+tab").ok(), Some(vec![Key::Shift, Key::Tab]));
    }

    #[test]
    fn a_letter_or_digit_needs_ctrl_or_alt() {
        for combo in ["a", "5", "shift+a", "shift+7"] {
            assert_eq!(
                parse(combo).err().map(|e| e.code),
                Some(crate::folders::ToolCode::BadArguments),
                "{combo:?}"
            );
        }
        for combo in ["ctrl+a", "alt+a", "ctrl+shift+s", "ctrl+alt+5"] {
            assert!(parse(combo).is_ok(), "{combo:?}");
        }
    }

    #[test]
    fn risky_combos_match_the_platforms_list() {
        let risky_of = |combo: &str| parse(combo).map(|keys| risky(&keys)).ok();
        for combo in [
            "delete",
            "shift+delete",
            "ctrl+alt+delete",
            "alt+f4",
            "ctrl+f4",
            "ctrl+w",
            "ctrl+q",
            "ctrl+d",
            "ctrl+shift+w",
            "ctrl+esc",
            "ctrl+enter",
            "alt+enter",
            "alt+s",
            "alt+space",
            "alt+f",
            "alt+5",
        ] {
            assert_eq!(risky_of(combo), Some(true), "{combo:?}");
        }
        for combo in [
            "enter",
            "shift+enter",
            "esc",
            "tab",
            "alt+tab",
            "alt+shift+tab",
            "alt+left",
            "alt+down",
            "ctrl+s",
            "ctrl+c",
            "ctrl+v",
            "ctrl+z",
            "f4",
            "shift+f4",
            "backspace",
            "pagedown",
        ] {
            assert_eq!(risky_of(combo), Some(false), "{combo:?}");
        }
        assert!(!risky(&[]));
    }

    #[test]
    fn refuses_everything_off_the_whitelist() {
        for combo in [
            "",
            "+",
            "ctrl+",
            "win+r",
            "meta+e",
            "super+d",
            "ctrl",
            "shift+ctrl",
            "ctrl+ctrl+a",
            "ctrl+alt+shift+ctrl+a",
            "ctrl+a+b",
            "f13",
            "f0",
            "ctrl+é",
            "printscreen",
            "capslock",
            "ctrl+alt+delete+x",
            "a",
            "shift+z",
        ] {
            let error = parse(combo).err();
            assert_eq!(
                error.map(|e| e.code),
                Some(crate::folders::ToolCode::BadArguments),
                "{combo:?}"
            );
        }
    }

    #[test]
    fn spots_escape() {
        assert!(presses_escape(&parse("esc").unwrap_or_default()));
        assert!(!presses_escape(&parse("ctrl+s").unwrap_or_default()));
    }
}
