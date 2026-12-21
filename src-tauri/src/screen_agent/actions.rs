//! The arguments of a `screen_act` call and their strict validation.
//!
//! The web view hands on what the platform's model asked for, so nothing is
//! trusted. [`ScreenArgs::parse`] reads the JSON (unknown action types and
//! malformed fields are `bad_arguments`), [`ScreenArgs::plan`] checks every
//! limit against the last frame the platform received and returns the
//! executable [`Step`]s. Limits: at most [`MAX_ACTIONS`] actions, coordinates
//! inside the last frame, text at most [`MAX_TEXT_CHARS`] characters, keys
//! from the whitelist (`keys.rs`), a wait at most [`MAX_WAIT_MS`].
//!
//! The ink actions (`point`, `box`, `arrow`, `note`, `say`, `clear`) change
//! nothing on the PC and are not executed with the keyboard and mouse: they
//! become [`Step::Mark`], [`Step::Say`] and [`Step::Clear`] (`ink.rs`). Their
//! texts are model output: control and bidi characters are removed, a label
//! is at most [`MAX_LABEL_CHARS`], a note or a `say` at most
//! [`MAX_INK_TEXT_CHARS`], and a batch holds at most [`MAX_INK_ITEMS`] marks.

use enigo::Key;
use serde::Deserialize;
use serde_json::{Map, Value};

use super::capture::{DEFAULT_MAX_EDGE, DEFAULT_QUALITY, MAX_MAX_EDGE, MIN_MAX_EDGE};
use super::keys;
use super::mapping::Geometry;
use crate::dictation::paste::sanitize;
use crate::folders::ToolError;

pub const MAX_ACTIONS: usize = 5;
pub const MAX_TEXT_CHARS: usize = 2000;
pub const MAX_WAIT_MS: u32 = 3000;
/// Wheel notches in one scroll, either direction.
pub const MAX_SCROLL_NOTCHES: i32 = 50;
/// A mark's `label`, in characters.
pub const MAX_LABEL_CHARS: usize = 120;
/// A note's or a `say`'s `text`, in characters.
pub const MAX_INK_TEXT_CHARS: usize = 400;
/// Marks on the screen at once (and so in one batch).
pub const MAX_INK_ITEMS: usize = 5;

/// A mouse button.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Button {
    #[default]
    Left,
    Right,
    Middle,
}

const fn one() -> u8 {
    1
}

/// One action as the platform sends it (coordinates are frame pixels).
#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Action {
    Click {
        x: f64,
        y: f64,
        #[serde(default)]
        button: Button,
        #[serde(default = "one")]
        count: u8,
        /// The target's name as the model gave it (a hint, `aim.rs`).
        #[serde(default)]
        label: Option<String>,
    },
    Move {
        x: f64,
        y: f64,
    },
    Drag {
        x1: f64,
        y1: f64,
        x2: f64,
        y2: f64,
    },
    Scroll {
        x: f64,
        y: f64,
        #[serde(default)]
        dx: i32,
        #[serde(default)]
        dy: i32,
    },
    Type {
        text: String,
    },
    Key {
        keys: String,
    },
    Wait {
        ms: u32,
    },
    Point {
        x: f64,
        y: f64,
        #[serde(default)]
        label: Option<String>,
    },
    #[serde(rename = "box")]
    Area {
        x: f64,
        y: f64,
        w: f64,
        h: f64,
        #[serde(default)]
        label: Option<String>,
    },
    Arrow {
        x1: f64,
        y1: f64,
        x2: f64,
        y2: f64,
        #[serde(default)]
        label: Option<String>,
    },
    Note {
        x: f64,
        y: f64,
        text: String,
    },
    Say {
        text: String,
    },
    Clear {},
}

/// `capture` of the arguments.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(default)]
pub struct CaptureArgs {
    pub max_edge: u32,
    pub quality: u8,
}

impl Default for CaptureArgs {
    fn default() -> Self {
        Self { max_edge: DEFAULT_MAX_EDGE, quality: DEFAULT_QUALITY }
    }
}

/// The arguments of one `screen_act` call.
#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
pub struct ScreenArgs {
    #[serde(default)]
    pub actions: Vec<Action>,
    #[serde(default)]
    pub capture: CaptureArgs,
    /// `act` (default) or `show`. In `show` only ink, `say` and `wait` run:
    /// anything else is refused before the first action (the platform
    /// enforces this too; a second check here costs nothing).
    #[serde(default)]
    pub mode: Option<String>,
    /// The program the platform expects in front (an `app` this client
    /// reported, e.g. `powerpnt.exe`): it relaxed its confirmation for that
    /// program, so `act.rs` checks it before keys and typing.
    #[serde(default)]
    pub expect_app: Option<String>,
}

/// An action that passed validation, in screen terms where it has a place.
#[derive(Clone, Debug, PartialEq)]
pub enum Step {
    Click {
        x: u32,
        y: u32,
        button: Button,
        count: u8,
        /// The target's name, cleaned and cut ([`hint`]); `aim.rs` may aim
        /// at the one element of that name right next to the point.
        label: Option<String>,
    },
    Move {
        x: u32,
        y: u32,
    },
    Drag {
        from: (u32, u32),
        to: (u32, u32),
    },
    Scroll {
        x: u32,
        y: u32,
        dx: i32,
        dy: i32,
    },
    Type(String),
    Keys(Vec<Key>),
    Wait(u32),
    /// Ink on the screen (`ink.rs`).
    Mark(Mark),
    /// A message for the pill, not for the screen.
    Say(String),
    /// Removes all ink.
    Clear,
}

/// One piece of ink, in pixels of the last frame the platform received.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Mark {
    Point { x: u32, y: u32, label: Option<String> },
    Area { x: u32, y: u32, w: u32, h: u32, label: Option<String> },
    Arrow { from: (u32, u32), to: (u32, u32), label: Option<String> },
    Note { x: u32, y: u32, text: String },
}

impl Action {
    /// Whether the action may run in `show` mode: it changes nothing on the PC.
    const fn is_harmless(&self) -> bool {
        matches!(
            self,
            Self::Wait { .. }
                | Self::Point { .. }
                | Self::Area { .. }
                | Self::Arrow { .. }
                | Self::Note { .. }
                | Self::Say { .. }
                | Self::Clear {}
        )
    }
}

impl Step {
    /// Whether the step is ink or a message (it never touches mouse or keyboard).
    pub fn is_ink(&self) -> bool {
        matches!(self, Self::Mark(_) | Self::Say(_) | Self::Clear)
    }
}

impl ScreenArgs {
    /// Reads the arguments; anything of another shape is `bad_arguments`.
    pub fn parse(args: &Map<String, Value>) -> Result<Self, ToolError> {
        // `confirm` is the request's, not an argument of the tool.
        serde_json::from_value(Value::Object(args.clone()))
            .map_err(|error| ToolError::bad_arguments(&format!("`screen_act` arguments: {error}")))
    }

    /// Checks every limit against `geometry`, the last frame the platform
    /// received (`None` before any), and returns the steps to run.
    pub fn plan(&self, geometry: Option<&Geometry>) -> Result<Vec<Step>, ToolError> {
        let bad = |message: &str| Err(ToolError::bad_arguments(message));
        match self.mode.as_deref() {
            None | Some("act") => {}
            Some("show") => {
                if self.actions.iter().any(|action| !action.is_harmless()) {
                    return bad("in `show` mode only ink, `say` and `wait` are allowed");
                }
            }
            // A newer client's mode must never silently act.
            Some(_) => return bad("`mode` must be `act` or `show`"),
        }
        if self.actions.len() > MAX_ACTIONS {
            return bad("at most 5 actions per call");
        }
        if !(MIN_MAX_EDGE..=MAX_MAX_EDGE).contains(&self.capture.max_edge) {
            return bad("`capture.max_edge` must be 320..4096");
        }
        if !(1..=100).contains(&self.capture.quality) {
            return bad("`capture.quality` must be 1..100");
        }
        if !self.actions.is_empty() && geometry.is_none() {
            return bad("no frame has been sent yet: start with an empty `actions` list");
        }
        let steps: Vec<Step> =
            self.actions.iter().map(|action| step(action, geometry)).collect::<Result<_, _>>()?;
        if steps.iter().filter(|step| matches!(step, Step::Mark(_))).count() > MAX_INK_ITEMS {
            return bad("at most 5 ink items at once");
        }
        Ok(steps)
    }
}

/// A coordinate inside the frame.
fn point(geometry: Option<&Geometry>, x: f64, y: f64) -> Result<(u32, u32), ToolError> {
    let outside = || ToolError::bad_arguments("a coordinate lies outside the last frame");
    let geometry = geometry.ok_or_else(outside)?;
    if !x.is_finite() || !y.is_finite() || x < 0.0 || y < 0.0 {
        return Err(outside());
    }
    // Finite and non-negative; anything beyond the frame is refused below.
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let (px, py) =
        (x.round().min(f64::from(u32::MAX)) as u32, y.round().min(f64::from(u32::MAX)) as u32);
    if geometry.in_frame(px, py) {
        Ok((px, py))
    } else {
        Err(outside())
    }
}

/// Plain text of at most `max` characters; control and bidi characters
/// (and line breaks, for a label) are removed. `None` when nothing is left.
fn plain(raw: &str, max: usize, multiline: bool) -> Result<Option<String>, ToolError> {
    if raw.chars().count() > max {
        return Err(ToolError::bad_arguments(&format!("a text is longer than {max} characters")));
    }
    let cleaned = sanitize(raw);
    let cleaned = if multiline { cleaned } else { cleaned.replace(['\n', '\t'], " ") };
    let cleaned = cleaned.trim().to_owned();
    Ok((!cleaned.is_empty()).then_some(cleaned))
}

/// A click's label: only a hint, so a long or odd one is cut and cleaned,
/// never refused.
fn hint(raw: Option<&str>) -> Option<String> {
    let cut: String = raw?.chars().take(MAX_LABEL_CHARS).collect();
    let cleaned = sanitize(&cut).replace(['\n', '\t'], " ").trim().to_owned();
    (!cleaned.is_empty()).then_some(cleaned)
}

fn label(raw: Option<&String>) -> Result<Option<String>, ToolError> {
    raw.map_or(Ok(None), |text| plain(text, MAX_LABEL_CHARS, false))
}

/// A box's length in whole pixels (at least 1) such that `from + length`
/// stays within `limit`.
fn fit_length(from: u32, length: f64, limit: u32) -> Result<u32, ToolError> {
    let outside = || ToolError::bad_arguments("a box reaches outside the last frame");
    if !length.is_finite() || length < 1.0 || length > f64::from(limit) {
        return Err(outside());
    }
    // Finite, at least 1 and at most `limit`.
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let length = length.round() as u32;
    let edge = from.checked_add(length).filter(|edge| *edge <= limit).ok_or_else(outside)?;
    Ok(edge - from)
}

fn step(action: &Action, geometry: Option<&Geometry>) -> Result<Step, ToolError> {
    Ok(match action {
        Action::Click { x, y, button, count, label } => {
            if !matches!(count, 1 | 2) {
                return Err(ToolError::bad_arguments("`count` must be 1 or 2"));
            }
            let (x, y) = point(geometry, *x, *y)?;
            Step::Click { x, y, button: *button, count: *count, label: hint(label.as_deref()) }
        }
        Action::Move { x, y } => {
            let (x, y) = point(geometry, *x, *y)?;
            Step::Move { x, y }
        }
        Action::Drag { x1, y1, x2, y2 } => {
            Step::Drag { from: point(geometry, *x1, *y1)?, to: point(geometry, *x2, *y2)? }
        }
        Action::Scroll { x, y, dx, dy } => {
            if dx.abs() > MAX_SCROLL_NOTCHES || dy.abs() > MAX_SCROLL_NOTCHES {
                return Err(ToolError::bad_arguments("a scroll is at most 50 notches"));
            }
            let (x, y) = point(geometry, *x, *y)?;
            Step::Scroll { x, y, dx: *dx, dy: *dy }
        }
        Action::Type { text } => {
            if text.chars().count() > MAX_TEXT_CHARS {
                return Err(ToolError::bad_arguments("`text` is longer than 2000 characters"));
            }
            // No line breaks or other control characters: a typed Enter would
            // submit, a typed escape sequence would do more than type.
            if text.chars().any(|c| c.is_control() && c != '\t') {
                return Err(ToolError::bad_arguments(
                    "`text` holds a line break or another control character",
                ));
            }
            let text = sanitize(text);
            if text.is_empty() {
                return Err(ToolError::bad_arguments("`text` is empty"));
            }
            Step::Type(text)
        }
        Action::Key { keys } => Step::Keys(keys::parse(keys)?),
        Action::Wait { ms } => {
            if *ms > MAX_WAIT_MS {
                return Err(ToolError::bad_arguments("`wait` is at most 3000 ms"));
            }
            Step::Wait(*ms)
        }
        Action::Point { x, y, label: text } => {
            let (x, y) = point(geometry, *x, *y)?;
            Step::Mark(Mark::Point { x, y, label: label(text.as_ref())? })
        }
        Action::Area { x, y, w, h, label: text } => {
            let (x, y) = point(geometry, *x, *y)?;
            let frame = geometry.ok_or_else(|| ToolError::bad_arguments("no frame yet"))?;
            let w = fit_length(x, *w, frame.frame_width)?;
            let h = fit_length(y, *h, frame.frame_height)?;
            Step::Mark(Mark::Area { x, y, w, h, label: label(text.as_ref())? })
        }
        Action::Arrow { x1, y1, x2, y2, label: text } => Step::Mark(Mark::Arrow {
            from: point(geometry, *x1, *y1)?,
            to: point(geometry, *x2, *y2)?,
            label: label(text.as_ref())?,
        }),
        Action::Note { x, y, text } => {
            let (x, y) = point(geometry, *x, *y)?;
            let text = plain(text, MAX_INK_TEXT_CHARS, true)?
                .ok_or_else(|| ToolError::bad_arguments("`text` is empty"))?;
            Step::Mark(Mark::Note { x, y, text })
        }
        Action::Say { text } => Step::Say(
            plain(text, MAX_INK_TEXT_CHARS, true)?
                .ok_or_else(|| ToolError::bad_arguments("`text` is empty"))?,
        ),
        Action::Clear {} => Step::Clear,
    })
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::folders::ToolCode;

    fn geometry() -> Geometry {
        Geometry {
            frame_width: 1280,
            frame_height: 720,
            physical_width: 1920,
            physical_height: 1080,
            origin_x: 0,
            origin_y: 0,
        }
    }

    fn plan(value: &Value) -> Result<Vec<Step>, ToolError> {
        let map = value.as_object().cloned().unwrap_or_default();
        ScreenArgs::parse(&map)?.plan(Some(&geometry()))
    }

    fn refused(value: &Value) -> bool {
        plan(value).err().map(|e| e.code) == Some(ToolCode::BadArguments)
    }

    #[test]
    fn an_empty_call_is_a_capture_with_defaults() {
        let args = ScreenArgs::parse(&Map::new());
        assert_eq!(args.as_ref().map(|a| a.actions.len()).ok(), Some(0));
        assert_eq!(args.map(|a| a.capture).ok(), Some(CaptureArgs { max_edge: 1280, quality: 70 }));
        assert_eq!(plan(&json!({})).ok(), Some(vec![]));
        let first = ScreenArgs::default().plan(None);
        assert_eq!(first.ok(), Some(vec![]));
    }

    #[test]
    fn a_click_label_is_a_hint_cleaned_and_cut_never_refused() {
        let long = "x".repeat(MAX_LABEL_CHARS + 50);
        let steps = plan(&json!({
            "actions": [
                {"type": "click", "x": 1, "y": 2, "label": "  Datei-\u{202e}Explorer\n "},
                {"type": "click", "x": 1, "y": 2, "label": long},
                {"type": "click", "x": 1, "y": 2, "label": "   "},
            ]
        }));
        let labels: Vec<Option<usize>> = steps
            .unwrap_or_default()
            .iter()
            .map(|step| match step {
                Step::Click { label, .. } => label.as_ref().map(|l| l.chars().count()),
                _ => None,
            })
            .collect();
        assert_eq!(labels, vec![Some("Datei-Explorer".len()), Some(MAX_LABEL_CHARS), None]);
    }

    #[test]
    fn every_action_type_plans() {
        let steps = plan(&json!({
            "actions": [
                {"type": "click", "x": 10, "y": 20},
                {"type": "click", "x": 10.4, "y": 20.6, "button": "right", "count": 2},
                {"type": "move", "x": 0, "y": 0},
                {"type": "drag", "x1": 1, "y1": 2, "x2": 1279, "y2": 719},
                {"type": "scroll", "x": 5, "y": 5, "dx": 0, "dy": -3},
            ],
            "capture": {"max_edge": 800, "quality": 50}
        }));
        let steps = steps.unwrap_or_default();
        assert_eq!(steps.len(), 5);
        assert_eq!(
            steps[0],
            Step::Click { x: 10, y: 20, button: Button::Left, count: 1, label: None }
        );
        assert_eq!(
            steps[1],
            Step::Click { x: 10, y: 21, button: Button::Right, count: 2, label: None }
        );
        assert_eq!(steps[3], Step::Drag { from: (1, 2), to: (1279, 719) });
        assert_eq!(steps[4], Step::Scroll { x: 5, y: 5, dx: 0, dy: -3 });
        let more = plan(&json!({"actions": [
            {"type": "type", "text": "Hallo\tWelt"},
            {"type": "key", "keys": "ctrl+s"},
            {"type": "wait", "ms": 3000},
        ]}))
        .unwrap_or_default();
        assert_eq!(more[0], Step::Type("Hallo\tWelt".into()));
        assert_eq!(more[1], Step::Keys(vec![Key::Control, Key::Unicode('s')]));
        assert_eq!(more[2], Step::Wait(3000));
    }

    #[test]
    fn show_mode_allows_only_ink_say_and_wait() {
        let ink = json!({"mode": "show", "actions": [
            {"type": "point", "x": 1, "y": 1, "label": "da"},
            {"type": "say", "text": "Hier"},
            {"type": "wait", "ms": 10},
            {"type": "clear"},
        ]});
        assert_eq!(plan(&ink).map(|steps| steps.len()).ok(), Some(4));
        for action in [
            json!({"type": "click", "x": 1, "y": 1}),
            json!({"type": "move", "x": 1, "y": 1}),
            json!({"type": "drag", "x1": 1, "y1": 1, "x2": 2, "y2": 2}),
            json!({"type": "scroll", "x": 1, "y": 1, "dy": 1}),
            json!({"type": "type", "text": "a"}),
            json!({"type": "key", "keys": "ctrl+s"}),
        ] {
            assert!(refused(&json!({"mode": "show", "actions": [action.clone()]})), "{action}");
            assert!(plan(&json!({"mode": "act", "actions": [action]})).is_ok());
        }
        // One real action among ink refuses the whole call.
        assert!(refused(&json!({"mode": "show", "actions": [
            {"type": "say", "text": "x"}, {"type": "key", "keys": "enter"}
        ]})));
        // An unknown mode never acts.
        assert!(refused(&json!({"mode": "autopilot", "actions": []})));
    }

    #[test]
    fn typed_text_has_no_line_breaks_or_control_characters() {
        for text in ["a\nb", "a\r\nb", "a\rb", "a\u{1b}[2Jb", "a\u{0}b", "a\u{7f}b"] {
            assert!(refused(&json!({"actions": [{"type": "type", "text": text}]})), "{text:?}");
        }
        assert!(plan(&json!({"actions": [{"type": "type", "text": "ä\tb"}]})).is_ok());
    }

    #[test]
    fn at_most_five_actions() {
        let waits = vec![json!({"type": "wait", "ms": 1}); 6];
        assert!(refused(&json!({"actions": waits})));
        let waits = vec![json!({"type": "wait", "ms": 1}); 5];
        assert!(plan(&json!({"actions": waits})).is_ok());
    }

    #[test]
    fn coordinates_must_lie_in_the_last_frame() {
        for action in [
            json!({"type": "click", "x": 1280, "y": 0}),
            json!({"type": "click", "x": 0, "y": 720}),
            json!({"type": "click", "x": -1, "y": 5}),
            json!({"type": "move", "x": 1e12, "y": 5}),
            json!({"type": "drag", "x1": 0, "y1": 0, "x2": 1280, "y2": 10}),
            json!({"type": "scroll", "x": 2000, "y": 10, "dy": 1}),
        ] {
            assert!(refused(&json!({"actions": [action.clone()]})), "{action}");
        }
        // The edge pixel is fine; 1279.4 rounds into the frame, 1279.6 does not.
        assert!(plan(&json!({"actions": [{"type": "click", "x": 1279.4, "y": 719}]})).is_ok());
        assert!(refused(&json!({"actions": [{"type": "click", "x": 1279.6, "y": 719}]})));
    }

    #[test]
    fn nothing_but_a_capture_before_the_first_frame() {
        let args = ScreenArgs::parse(
            json!({"actions": [{"type": "click", "x": 1, "y": 1}]})
                .as_object()
                .unwrap_or(&Map::new()),
        );
        let error = args.and_then(|a| a.plan(None)).err();
        assert_eq!(error.map(|e| e.code), Some(ToolCode::BadArguments));
    }

    #[test]
    fn text_keys_and_waits_are_limited() {
        let long = "a".repeat(2001);
        assert!(refused(&json!({"actions": [{"type": "type", "text": long}]})));
        let exact = "ä".repeat(2000);
        assert!(plan(&json!({"actions": [{"type": "type", "text": exact}]})).is_ok());
        assert!(refused(&json!({"actions": [{"type": "type", "text": ""}]})));
        assert!(refused(&json!({"actions": [{"type": "type", "text": "\u{7}\u{1b}"}]})));
        assert!(refused(&json!({"actions": [{"type": "key", "keys": "win+r"}]})));
        assert!(refused(&json!({"actions": [{"type": "wait", "ms": 3001}]})));
        assert!(refused(&json!({"actions": [{"type": "click", "x": 1, "y": 1, "count": 3}]})));
        assert!(refused(&json!({"actions": [{"type": "scroll", "x": 1, "y": 1, "dy": 51}]})));
    }

    #[test]
    fn malformed_arguments_are_bad_arguments() {
        assert!(refused(&json!({"actions": [{"type": "format_disk"}]})));
        assert!(refused(&json!({"actions": [{"type": "click", "x": "1", "y": 2}]})));
        assert!(refused(&json!({"actions": [{"type": "click", "x": 1, "y": 2, "button": "x"}]})));
        assert!(refused(&json!({"actions": "click"})));
        assert!(refused(&json!({"capture": {"max_edge": 100}})));
        assert!(refused(&json!({"capture": {"max_edge": 9000}})));
        assert!(refused(&json!({"capture": {"quality": 0}})));
        assert!(refused(&json!({"capture": {"quality": 101}})));
        assert!(refused(&json!({"capture": {"quality": 300}})));
    }

    #[test]
    fn ink_actions_plan_with_plain_texts() {
        let steps = plan(&json!({"actions": [
            {"type": "point", "x": 10, "y": 20, "label": "Hier\nklicken\u{202E}"},
            {"type": "box", "x": 100, "y": 100, "w": 50.4, "h": 20},
            {"type": "arrow", "x1": 1, "y1": 2, "x2": 1279, "y2": 719, "label": null},
            {"type": "note", "x": 5, "y": 5, "text": "Zeile 1\nZeile 2"},
            {"type": "say", "text": "  Fertig  "},
        ]}))
        .unwrap_or_default();
        assert_eq!(
            steps[0],
            Step::Mark(Mark::Point { x: 10, y: 20, label: Some("Hier klicken".into()) })
        );
        assert_eq!(steps[1], Step::Mark(Mark::Area { x: 100, y: 100, w: 50, h: 20, label: None }));
        assert_eq!(
            steps[2],
            Step::Mark(Mark::Arrow { from: (1, 2), to: (1279, 719), label: None })
        );
        assert_eq!(
            steps[3],
            Step::Mark(Mark::Note { x: 5, y: 5, text: "Zeile 1\nZeile 2".into() })
        );
        assert_eq!(steps[4], Step::Say("Fertig".into()));
        assert_eq!(plan(&json!({"actions": [{"type": "clear"}]})).ok(), Some(vec![Step::Clear]));
        assert!(steps.iter().all(Step::is_ink));
    }

    #[test]
    fn ink_limits_hold() {
        let label = |n: usize| json!({"type": "point", "x": 1, "y": 1, "label": "a".repeat(n)});
        assert!(plan(&json!({"actions": [label(120)]})).is_ok());
        assert!(refused(&json!({"actions": [label(121)]})));
        let text =
            |kind: &str, n: usize| json!({"type": kind, "x": 1, "y": 1, "text": "ä".repeat(n)});
        assert!(plan(&json!({"actions": [text("note", 400), text("say", 400)]})).is_ok());
        assert!(refused(&json!({"actions": [text("note", 401)]})));
        assert!(refused(&json!({"actions": [text("say", 401)]})));
        assert!(refused(&json!({"actions": [text("note", 0)]})), "empty text");
        assert!(refused(&json!({"actions": [{"type": "say", "text": "\u{7}"}]})));
        // Five marks fit, a sixth action does not.
        let marks = vec![json!({"type": "point", "x": 1, "y": 1}); 5];
        assert!(plan(&json!({"actions": marks})).is_ok());
        let marks = vec![json!({"type": "point", "x": 1, "y": 1}); 6];
        assert!(refused(&json!({"actions": marks})));
    }

    #[test]
    fn ink_stays_inside_the_last_frame() {
        for action in [
            json!({"type": "point", "x": 1280, "y": 0}),
            json!({"type": "box", "x": 1200, "y": 0, "w": 81, "h": 10}),
            json!({"type": "box", "x": 0, "y": 0, "w": 0, "h": 10}),
            json!({"type": "box", "x": 0, "y": 0, "w": 10, "h": 1e12}),
            json!({"type": "arrow", "x1": 0, "y1": 0, "x2": 5, "y2": 720}),
            json!({"type": "note", "x": -1, "y": 0, "text": "x"}),
        ] {
            assert!(refused(&json!({"actions": [action.clone()]})), "{action}");
        }
        let full = json!({"type": "box", "x": 0, "y": 0, "w": 1280, "h": 720});
        assert!(plan(&json!({"actions": [full]})).is_ok());
        // Ink needs a frame like every action.
        let args = ScreenArgs::parse(
            json!({"actions": [{"type": "clear"}]}).as_object().unwrap_or(&Map::new()),
        );
        assert!(args.and_then(|a| a.plan(None)).is_err());
    }
}
