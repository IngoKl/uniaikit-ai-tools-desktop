//! On-screen ink: the agent points, frames, draws arrows and writes short
//! notes on the screen to talk to the person (like Skydive's Guide mode),
//! and speaks through the pill (`say`).
//!
//! - **Rust keeps the ink.** The current set ([`InkSet`]) lives in the
//!   managed [`Ink`] state, in the *ink window's CSS pixels*: a frame pixel
//!   becomes a desktop pixel (`mapping.rs`), minus the monitor's origin,
//!   divided by the monitor's scale.
//! - **Replace, not accumulate.** A batch that contains any mark replaces
//!   the previous set (its first mark empties it); `clear` empties it; at
//!   most [`MAX_INK_ITEMS`] marks stand at once. Ink never needs a
//!   confirmation, it changes nothing.
//! - **Plain text only.** Labels and notes are model output; they are
//!   cleaned in `actions.rs` and the window draws them as text (never
//!   Markdown, HTML or links).
//! - **No ink in events.** Tauri events are not isolated between windows, so
//!   [`INK_EVENT`] (to the ink window) and `agent-pill:changed` (to the pill)
//!   carry nothing. The ink window pulls the set with `agent_ink_get`, the
//!   pill pulls the `say` texts and the marks' labels (for its polite live
//!   region, so screen readers hear them) with `agent_pill_messages`; each
//!   command is granted to its own window only.
//! - **The window** (`agent-ink`, `agent-ink.html`) covers the run's monitor
//!   exactly (physical position and size), is transparent, always on top,
//!   without a taskbar entry, not focusable and click-through
//!   (`set_ignore_cursor_events(true)`), and excluded from capture
//!   (`content_protected(true)`), so the model never sees its own ink. It is
//!   built on the first mark, hidden when the ink is gone and reused.
//! - **Gone when it should be:** on `screen_stop`, on a takeover (`act.rs`),
//!   when the pill hides, and when the UI calls `agent_ink_clear` after the
//!   done state fades.

use std::sync::{Mutex, MutexGuard, PoisonError};

use serde::Serialize;
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, Runtime, WebviewUrl,
    WebviewWindowBuilder,
};

use super::actions::{Mark, Step, MAX_INK_ITEMS};
use super::mapping::Geometry;
use super::pill;

/// The window's label; its capability is `capabilities/agent-ink.json`.
pub const INK_WINDOW: &str = "agent-ink";
/// Emitted to the ink window only, without a payload: pull `agent_ink_get`.
pub const INK_EVENT: &str = "agent-ink:changed";
/// `say` texts waiting for the pill; older ones are dropped.
const MAX_QUEUED_SAYS: usize = 20;

/// One piece of ink in the ink window's CSS pixels. Texts are plain text.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum InkItem {
    Point {
        x: f64,
        y: f64,
        #[serde(skip_serializing_if = "Option::is_none")]
        label: Option<String>,
    },
    #[serde(rename = "box")]
    Area {
        x: f64,
        y: f64,
        w: f64,
        h: f64,
        #[serde(skip_serializing_if = "Option::is_none")]
        label: Option<String>,
    },
    Arrow {
        x1: f64,
        y1: f64,
        x2: f64,
        y2: f64,
        #[serde(skip_serializing_if = "Option::is_none")]
        label: Option<String>,
    },
    Note {
        x: f64,
        y: f64,
        text: String,
    },
    /// Where a call that waits for the person's yes would act: a numbered
    /// crosshair (the preview of a confirmation, never model text).
    Target {
        x: f64,
        y: f64,
        n: usize,
    },
    /// A drag's start and end in the same style.
    TargetArrow {
        x1: f64,
        y1: f64,
        x2: f64,
        y2: f64,
        n: usize,
    },
}

impl InkItem {
    /// The item's text for the pill's live region, if it has one.
    fn line(&self) -> Option<InkLine> {
        let (kind, text) = match self {
            Self::Point { label, .. } => ("point", label.as_ref()),
            Self::Area { label, .. } => ("box", label.as_ref()),
            Self::Arrow { label, .. } => ("arrow", label.as_ref()),
            Self::Note { text, .. } => ("note", Some(text)),
            Self::Target { .. } | Self::TargetArrow { .. } => return None,
        };
        text.map(|text| InkLine { kind, text: text.clone() })
    }
}

/// What the ink window draws.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct InkSet {
    pub items: Vec<InkItem>,
}

/// The text of one mark, for screen readers.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct InkLine {
    /// `point`, `box`, `arrow` or `note`.
    pub kind: &'static str,
    pub text: String,
}

/// What the pill pulls with `agent_pill_messages`.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct Messages {
    /// The `say` texts since the last pull, oldest first.
    pub says: Vec<String>,
    /// The texts of the marks standing now.
    pub ink: Vec<InkLine>,
}

/// A frame pixel in the ink window's CSS pixels, to 0.01 px.
fn css(geometry: &Geometry, scale: f64, x: f64, y: f64) -> (f64, f64) {
    let scale = if scale.is_finite() && scale > 0.0 { scale } else { 1.0 };
    let (dx, dy) = geometry.desktop_point(x, y);
    let tidy = |v: f64| (v * 100.0).round() / 100.0;
    (
        tidy((dx - f64::from(geometry.origin_x)) / scale),
        tidy((dy - f64::from(geometry.origin_y)) / scale),
    )
}

/// A mark (frame pixels) as ink for the window on a monitor of `scale`.
/// Points, arrow ends and notes sit on the middle of their frame pixel; a
/// box spans from the top-left edge of its first pixel to the far edge of
/// its last.
pub fn to_css(mark: &Mark, geometry: &Geometry, scale: f64) -> InkItem {
    let middle = |x: u32, y: u32| css(geometry, scale, f64::from(x) + 0.5, f64::from(y) + 0.5);
    match mark {
        Mark::Point { x, y, label } => {
            let (x, y) = middle(*x, *y);
            InkItem::Point { x, y, label: label.clone() }
        }
        Mark::Area { x, y, w, h, label } => {
            let (left, top) = css(geometry, scale, f64::from(*x), f64::from(*y));
            let (right, bottom) = css(
                geometry,
                scale,
                f64::from(x.saturating_add(*w)),
                f64::from(y.saturating_add(*h)),
            );
            InkItem::Area {
                x: left,
                y: top,
                w: right - left,
                h: bottom - top,
                label: label.clone(),
            }
        }
        Mark::Arrow { from, to, label } => {
            let (x1, y1) = middle(from.0, from.1);
            let (x2, y2) = middle(to.0, to.1);
            InkItem::Arrow { x1, y1, x2, y2, label: label.clone() }
        }
        Mark::Note { x, y, text } => {
            let (x, y) = middle(*x, *y);
            InkItem::Note { x, y, text: text.clone() }
        }
    }
}

/// The numbered targets of `steps` for the ink window: where every click,
/// move, scroll and drag would land (`n` counts the call's actions from 1).
/// A `type` has no place of its own: it is shown where the pointer was last
/// put in the call, if it was.
pub fn preview_items(steps: &[Step], geometry: &Geometry, scale: f64) -> Vec<InkItem> {
    let middle = |x: u32, y: u32| css(geometry, scale, f64::from(x) + 0.5, f64::from(y) + 0.5);
    let mut last = None;
    let mut items = Vec::new();
    for (index, step) in steps.iter().enumerate() {
        let n = index + 1;
        match step {
            Step::Click { x, y, .. } | Step::Move { x, y } | Step::Scroll { x, y, .. } => {
                last = Some((*x, *y));
                let (x, y) = middle(*x, *y);
                items.push(InkItem::Target { x, y, n });
            }
            Step::Drag { from, to } => {
                last = Some(*to);
                let (x1, y1) = middle(from.0, from.1);
                let (x2, y2) = middle(to.0, to.1);
                items.push(InkItem::TargetArrow { x1, y1, x2, y2, n });
            }
            Step::Type(_) => {
                if let Some((x, y)) = last {
                    let (x, y) = middle(x, y);
                    items.push(InkItem::Target { x, y, n });
                }
            }
            _ => {}
        }
    }
    items
}

/// Shows (`Some`) or removes (`None`) the confirmation's preview over the
/// monitor of `geometry`. The ink window shows while any mark or preview
/// stands and hides when none does.
pub fn show_preview<R: Runtime>(
    app: &AppHandle<R>,
    geometry: Option<&Geometry>,
    steps: Option<&[Step]>,
) {
    let Some(ink) = app.try_state::<Ink>() else { return };
    let items = match (geometry, steps) {
        (Some(geometry), Some(steps)) => {
            preview_items(steps, geometry, monitor_scale(app, geometry))
        }
        _ => Vec::new(),
    };
    if !ink.set_preview(items) {
        return;
    }
    let standing = !ink.set().items.is_empty();
    let shown = match (standing, geometry) {
        (true, Some(geometry)) => show_over(app, geometry),
        _ => hide(app),
    };
    if let Err(error) = shown {
        log::warn!("agent ink window: {error}");
    }
    let _ = app.emit_to(INK_WINDOW, INK_EVENT, ());
}

/// One ink instruction of a batch.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum InkOp {
    /// `first`: the first mark of its batch, which replaces the old set.
    Mark {
        mark: Mark,
        first: bool,
    },
    Say(String),
    Clear,
}

/// What an operation changed.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Effect {
    /// The set of marks is different now.
    pub ink: bool,
    /// A `say` text is waiting, or the live region's lines changed.
    pub pill: bool,
}

#[derive(Default)]
struct Board {
    items: Vec<InkItem>,
    /// The targets of the call that waits for a yes; drawn with the marks.
    preview: Vec<InkItem>,
    says: Vec<String>,
}

/// Managed state: the marks standing now and the `say` texts not yet pulled.
#[derive(Default)]
pub struct Ink {
    board: Mutex<Board>,
}

impl Ink {
    fn board(&self) -> MutexGuard<'_, Board> {
        self.board.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Applies one instruction; marks are converted for a monitor of `scale`.
    pub fn apply(&self, op: InkOp, geometry: &Geometry, scale: f64) -> Effect {
        let mut board = self.board();
        match op {
            InkOp::Mark { mark, first } => {
                let before = board.items.iter().any(|item| item.line().is_some());
                if first {
                    board.items.clear();
                }
                if board.items.len() < MAX_INK_ITEMS {
                    board.items.push(to_css(&mark, geometry, scale));
                }
                let after = board.items.iter().any(|item| item.line().is_some());
                Effect { ink: true, pill: before || after }
            }
            InkOp::Say(text) => {
                board.says.push(text);
                if board.says.len() > MAX_QUEUED_SAYS {
                    board.says.remove(0);
                }
                Effect { ink: false, pill: true }
            }
            InkOp::Clear => {
                let had = !board.items.is_empty();
                let before = board.items.iter().any(|item| item.line().is_some());
                board.items.clear();
                Effect { ink: had, pill: before }
            }
        }
    }

    /// Empties the ink and the preview (the `say` texts stay for the pill to pull).
    pub fn clear(&self) -> Effect {
        let mut board = self.board();
        let had = !board.items.is_empty() || !board.preview.is_empty();
        let before = board.items.iter().any(|item| item.line().is_some());
        board.items.clear();
        board.preview.clear();
        Effect { ink: had, pill: before }
    }

    /// Forgets everything of a run, the `say` texts too (sign-out).
    pub fn reset(&self) {
        let mut board = self.board();
        board.items.clear();
        board.preview.clear();
        board.says.clear();
    }

    /// The marks standing now, then the confirmation's preview.
    pub fn set(&self) -> InkSet {
        let board = self.board();
        InkSet { items: board.items.iter().chain(&board.preview).cloned().collect() }
    }

    /// Replaces the preview (empty: removes it); whether anything changed.
    pub fn set_preview(&self, items: Vec<InkItem>) -> bool {
        let mut board = self.board();
        let changed = board.preview != items;
        board.preview = items;
        changed
    }

    /// The `say` texts since the last call (drained) and the marks' texts.
    pub fn messages(&self) -> Messages {
        let mut board = self.board();
        Messages {
            says: std::mem::take(&mut board.says),
            ink: board.items.iter().filter_map(InkItem::line).collect(),
        }
    }
}

/// Where a batch puts its ink; the real one is [`AppInk`].
pub trait InkTarget: Send + Sync {
    /// `geometry` is the last frame the platform got (the marks' coordinates).
    fn apply(&self, op: InkOp, geometry: &Geometry);
    /// Removes all ink (stop, takeover).
    fn clear(&self);
}

/// The ink in the app: state, window and the payload-less events.
pub struct AppInk<R: Runtime = tauri::Wry> {
    pub app: AppHandle<R>,
}

impl<R: Runtime> InkTarget for AppInk<R> {
    fn apply(&self, op: InkOp, geometry: &Geometry) {
        let Some(ink) = self.app.try_state::<Ink>() else { return };
        let scale = monitor_scale(&self.app, geometry);
        let effect = ink.apply(op, geometry, scale);
        let standing = !ink.set().items.is_empty();
        if effect.ink {
            let shown = if standing { show_over(&self.app, geometry) } else { hide(&self.app) };
            if let Err(error) = shown {
                log::warn!("agent ink window: {error}");
            }
            let _ = self.app.emit_to(INK_WINDOW, INK_EVENT, ());
        }
        if effect.pill {
            pill::notify(&self.app);
        }
    }

    fn clear(&self) {
        clear_all(&self.app);
    }
}

/// Removes all ink, hides the window and tells both windows.
pub fn clear_all<R: Runtime>(app: &AppHandle<R>) {
    let effect = app.try_state::<Ink>().map(|ink| ink.clear()).unwrap_or_default();
    if let Err(error) = hide(app) {
        log::warn!("agent ink window: {error}");
    }
    if effect.ink {
        let _ = app.emit_to(INK_WINDOW, INK_EVENT, ());
    }
    if effect.pill {
        pill::notify(app);
    }
}

/// The scale of the monitor the run works on (that of its top-left corner).
fn monitor_scale<R: Runtime>(app: &AppHandle<R>, geometry: &Geometry) -> f64 {
    app.monitor_from_point(f64::from(geometry.origin_x) + 1.0, f64::from(geometry.origin_y) + 1.0)
        .ok()
        .flatten()
        .map_or(1.0, |monitor| monitor.scale_factor())
}

fn window<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<tauri::WebviewWindow<R>> {
    if let Some(existing) = app.get_webview_window(INK_WINDOW) {
        return Ok(existing);
    }
    let built =
        WebviewWindowBuilder::new(app, INK_WINDOW, WebviewUrl::App("agent-ink.html".into()))
            .title(crate::window_titles::current(app, INK_WINDOW))
            .inner_size(800.0, 600.0)
            .resizable(false)
            .decorations(false)
            .transparent(true)
            .shadow(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .focused(false)
            .focusable(false)
            .content_protected(true)
            .visible(false)
            .build();
    // Another thread may have built it meanwhile.
    let window = match built {
        Ok(window) => window,
        Err(error) => app.get_webview_window(INK_WINDOW).ok_or(error)?,
    };
    window.set_ignore_cursor_events(true)?;
    Ok(window)
}

/// Covers the monitor of `geometry` exactly and shows the window without
/// taking the focus; the pill stays above it.
fn show_over<R: Runtime>(app: &AppHandle<R>, geometry: &Geometry) -> tauri::Result<()> {
    let window = window(app)?;
    let position = PhysicalPosition::new(geometry.origin_x, geometry.origin_y);
    let size = PhysicalSize::new(geometry.physical_width, geometry.physical_height);
    let same = window.is_visible().unwrap_or(false)
        && window.outer_position().ok() == Some(position)
        && window.outer_size().ok() == Some(size);
    if !same {
        // Another scale makes Windows resize on a move: position, size, position.
        window.set_position(position)?;
        window.set_size(size)?;
        window.set_position(position)?;
    }
    window.set_ignore_cursor_events(true)?;
    window.show()?;
    if let Some(pill) = app.get_webview_window(pill::PILL_WINDOW) {
        if pill.is_visible().unwrap_or(false) {
            pill.set_always_on_top(true)?;
        }
    }
    Ok(())
}

fn hide<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    match app.get_webview_window(INK_WINDOW) {
        Some(window) => window.hide(),
        None => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::screen_agent::capture::fit_size;

    fn monitor(w: u32, h: u32, origin: (i32, i32)) -> Geometry {
        let (frame_width, frame_height) = fit_size(w, h, 1280);
        Geometry {
            frame_width,
            frame_height,
            physical_width: w,
            physical_height: h,
            origin_x: origin.0,
            origin_y: origin.1,
        }
    }

    fn point(x: u32, y: u32, label: Option<&str>) -> Mark {
        Mark::Point { x, y, label: label.map(str::to_owned) }
    }

    fn near(a: f64, b: f64) -> bool {
        (a - b).abs() < 0.011
    }

    #[test]
    fn the_preview_numbers_every_target_and_stays_out_of_the_live_region() {
        let geometry = monitor(1280, 720, (0, 0));
        let steps = vec![
            Step::Click {
                x: 10,
                y: 20,
                button: crate::screen_agent::actions::Button::Left,
                count: 1,
                label: None,
            },
            Step::Type("abc".into()),
            Step::Drag { from: (1, 2), to: (30, 40) },
            Step::Wait(5),
        ];
        let items = preview_items(&steps, &geometry, 1.0);
        assert_eq!(items.len(), 3);
        assert!(matches!(items[0], InkItem::Target { n: 1, .. }));
        assert!(matches!(items[1], InkItem::Target { n: 2, .. }));
        assert!(matches!(items[2], InkItem::TargetArrow { n: 3, .. }));
        let ink = Ink::default();
        assert!(ink.set_preview(items));
        assert_eq!(ink.set().items.len(), 3);
        assert!(ink.messages().ink.is_empty());
        assert!(ink.clear().ink);
        assert!(ink.set().items.is_empty());
    }

    #[test]
    fn css_pixels_at_100_150_and_200_percent() {
        // The same logical 1920x1080 desktop; the frame is 1280x720 each time.
        for (percent, w, h, scale) in
            [(100, 1920, 1080, 1.0), (150, 2880, 1620, 1.5), (200, 3840, 2160, 2.0)]
        {
            let geometry = monitor(w, h, (0, 0));
            // The frame's middle is the middle of the window: 960 x 540 CSS px.
            let item = to_css(&point(640, 360, None), &geometry, scale);
            let InkItem::Point { x, y, .. } = item else { unreachable!() };
            let factor = f64::from(w) / 1280.0 / scale;
            assert!(near(x, 640.5 * factor) && near(y, 360.5 * factor), "{percent}%: {x},{y}");
            assert!((x - 960.0).abs() < 1.5 && (y - 540.0).abs() < 1.5, "{percent}%: {x},{y}");
        }
    }

    #[test]
    fn a_box_spans_its_pixels_and_an_arrow_its_ends() {
        let geometry = monitor(2880, 1620, (0, 0));
        let area =
            to_css(&Mark::Area { x: 100, y: 200, w: 300, h: 100, label: None }, &geometry, 1.5);
        let InkItem::Area { x, y, w, h, .. } = area else { unreachable!() };
        // 2880 / 1280 = 2.25 physical px per frame px, / 1.5 = 1.5 CSS px.
        assert!(near(x, 150.0) && near(y, 300.0) && near(w, 450.0) && near(h, 150.0));
        let arrow =
            to_css(&Mark::Arrow { from: (0, 0), to: (1279, 719), label: None }, &geometry, 1.5);
        let InkItem::Arrow { x1, y1, x2, y2, .. } = arrow else { unreachable!() };
        assert!(near(x1, 0.75) && near(y1, 0.75));
        assert!(near(x2, 1919.25) && near(y2, 1079.25), "{x2},{y2}");
    }

    #[test]
    fn a_monitor_left_of_and_above_the_primary_is_measured_from_its_own_corner() {
        let geometry = monitor(1920, 1080, (-1920, -1080));
        let note = to_css(&Mark::Note { x: 0, y: 0, text: "Hier".into() }, &geometry, 1.0);
        let InkItem::Note { x, y, .. } = note else { unreachable!() };
        assert!(near(x, 0.75) && near(y, 0.75), "{x},{y}");
        // At 200 % with the origin far negative the result is the same.
        let geometry = monitor(3840, 2160, (-3840, -2000));
        let item = to_css(&point(1279, 719, None), &geometry, 2.0);
        let InkItem::Point { x, y, .. } = item else { unreachable!() };
        assert!((x - 1919.25).abs() < 1.5 && (y - 1079.25).abs() < 1.5, "{x},{y}");
    }

    #[test]
    fn a_bad_scale_counts_as_one() {
        let geometry = monitor(1280, 720, (0, 0));
        for scale in [0.0, -2.0, f64::NAN] {
            let InkItem::Point { x, .. } = to_css(&point(9, 0, None), &geometry, scale) else {
                unreachable!()
            };
            assert!(near(x, 9.5));
        }
    }

    #[test]
    fn items_serialize_for_the_window_without_empty_labels() {
        let geometry = monitor(1280, 720, (0, 0));
        let item = to_css(&point(10, 20, Some("Speichern")), &geometry, 1.0);
        assert_eq!(
            serde_json::to_value(&item).unwrap_or_default(),
            serde_json::json!({"kind": "point", "x": 10.5, "y": 20.5, "label": "Speichern"})
        );
        let area = to_css(&Mark::Area { x: 0, y: 0, w: 10, h: 5, label: None }, &geometry, 1.0);
        assert_eq!(
            serde_json::to_value(&area).unwrap_or_default(),
            serde_json::json!({"kind": "box", "x": 0.0, "y": 0.0, "w": 10.0, "h": 5.0})
        );
        assert_eq!(
            serde_json::to_value(InkSet { items: vec![item] }).unwrap_or_default()["items"][0]
                ["kind"],
            "point"
        );
    }

    #[test]
    fn a_batch_with_marks_replaces_the_old_set() {
        let ink = Ink::default();
        let geometry = monitor(1280, 720, (0, 0));
        let mark = |x, first| InkOp::Mark { mark: point(x, 0, Some("a")), first };
        ink.apply(mark(1, true), &geometry, 1.0);
        ink.apply(mark(2, false), &geometry, 1.0);
        assert_eq!(ink.set().items.len(), 2);
        // The next batch: its first mark empties the set, the second adds.
        ink.apply(mark(3, true), &geometry, 1.0);
        assert_eq!(ink.set().items.len(), 1);
        ink.apply(mark(4, false), &geometry, 1.0);
        assert_eq!(ink.set().items.len(), 2);
        // A batch without marks (only `say`) leaves it alone.
        ink.apply(InkOp::Say("Hallo".into()), &geometry, 1.0);
        assert_eq!(ink.set().items.len(), 2);
    }

    #[test]
    fn clear_empties_and_reports_what_changed() {
        let ink = Ink::default();
        let geometry = monitor(1280, 720, (0, 0));
        assert_eq!(ink.apply(InkOp::Clear, &geometry, 1.0), Effect { ink: false, pill: false });
        let effect =
            ink.apply(InkOp::Mark { mark: point(1, 1, Some("x")), first: true }, &geometry, 1.0);
        assert_eq!(effect, Effect { ink: true, pill: true });
        assert_eq!(ink.apply(InkOp::Clear, &geometry, 1.0), Effect { ink: true, pill: true });
        assert!(ink.set().items.is_empty());
        // Unlabelled ink does not touch the live region.
        let effect =
            ink.apply(InkOp::Mark { mark: point(1, 1, None), first: true }, &geometry, 1.0);
        assert_eq!(effect, Effect { ink: true, pill: false });
        assert_eq!(ink.clear(), Effect { ink: true, pill: false });
        assert_eq!(ink.clear(), Effect::default());
    }

    #[test]
    fn at_most_five_marks_stand() {
        let ink = Ink::default();
        let geometry = monitor(1280, 720, (0, 0));
        for x in 0..8 {
            ink.apply(InkOp::Mark { mark: point(x, 0, None), first: x == 0 }, &geometry, 1.0);
        }
        assert_eq!(ink.set().items.len(), MAX_INK_ITEMS);
    }

    #[test]
    fn the_pill_pulls_says_once_and_the_labels_always() {
        let ink = Ink::default();
        let geometry = monitor(1280, 720, (0, 0));
        ink.apply(InkOp::Say("Eins".into()), &geometry, 1.0);
        ink.apply(InkOp::Say("Zwei".into()), &geometry, 1.0);
        ink.apply(InkOp::Mark { mark: point(1, 1, Some("Hier")), first: true }, &geometry, 1.0);
        ink.apply(
            InkOp::Mark { mark: Mark::Note { x: 2, y: 2, text: "Notiz".into() }, first: false },
            &geometry,
            1.0,
        );
        ink.apply(InkOp::Mark { mark: point(3, 3, None), first: false }, &geometry, 1.0);
        let first = ink.messages();
        assert_eq!(first.says, ["Eins", "Zwei"]);
        assert_eq!(
            first.ink,
            [
                InkLine { kind: "point", text: "Hier".into() },
                InkLine { kind: "note", text: "Notiz".into() }
            ]
        );
        let second = ink.messages();
        assert!(second.says.is_empty(), "drained");
        assert_eq!(second.ink.len(), 2, "the labels stay while the ink stands");
    }

    #[test]
    fn the_say_queue_is_capped_and_reset_forgets_it() {
        let ink = Ink::default();
        let geometry = monitor(1280, 720, (0, 0));
        for n in 0..(MAX_QUEUED_SAYS + 5) {
            ink.apply(InkOp::Say(n.to_string()), &geometry, 1.0);
        }
        let says = ink.messages().says;
        assert_eq!(says.len(), MAX_QUEUED_SAYS);
        assert_eq!(says[0], "5", "the oldest were dropped");
        ink.apply(InkOp::Say("x".into()), &geometry, 1.0);
        ink.reset();
        assert!(ink.messages().says.is_empty());
    }
}
