//! The overlay pill: a small always-on-top window („Hört zu …“ with the
//! elapsed time, a level bar and Stop/Abbrechen; „Wird erkannt …“), placed
//! where the person chose (bottom center by default).
//!
//! It must never take the focus from the app the person dictates into: it
//! is created unfocused and not focusable (`WS_EX_NOACTIVATE`, shown with
//! `SW_SHOWNOACTIVATE`) and has no taskbar entry. It takes mouse clicks for
//! its two buttons only. Its web view may listen to events and call exactly
//! `dictation_overlay_stop` and `dictation_overlay_cancel` (capability
//! `dictation-overlay`); the core emits [`OVERLAY_EVENT`] to it by name and
//! every app-wide event to `main`. That addresses, it does not isolate: a
//! listener for target `main` here would hear main's events too, so no event
//! payload carries anything sensitive (`.claude/rules/rust-core.md`,
//! docs/architecture.md#dictation).
//!
//! The window-state plugin must not track this window (`lib.rs`): restoring
//! its saved visibility showed a stale pill at start, and its saved position
//! kept [`place`] from running.

use serde::{Deserialize, Serialize};
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, Runtime, WebviewUrl,
    WebviewWindowBuilder,
};

pub const OVERLAY_WINDOW: &str = "dictation-overlay";
/// Emitted to the overlay window only.
pub const OVERLAY_EVENT: &str = "dictation:overlay";

/// Logical size; kept tight around the pill, since the window takes clicks.
const WIDTH: f64 = 360.0;
const HEIGHT: f64 = 60.0;
/// Distance from the edges of the work area, in logical pixels.
const MARGIN_Y: f64 = 72.0;
const MARGIN_X: f64 = 24.0;

/// Where on the screen the pill sits (the person's setting).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OverlayPosition {
    #[default]
    BottomCenter,
    BottomLeft,
    BottomRight,
    TopCenter,
    TopLeft,
    TopRight,
}

/// What the pill shows.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(tag = "phase", rename_all = "snake_case")]
pub enum OverlayState {
    Listening {
        level: f32,
        /// Whole seconds since the recording started.
        elapsed: u32,
        /// Seconds left before the cap, once the warning is due.
        #[serde(rename = "secondsLeft", skip_serializing_if = "Option::is_none")]
        seconds_left: Option<u32>,
    },
    Recognizing,
    /// The recording is being sent to the platform and recognized there.
    RecognizingRemote,
    /// The transcript is being tidied by the platform.
    Cleaning,
    Hidden,
}

fn window<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<tauri::WebviewWindow<R>> {
    if let Some(existing) = app.get_webview_window(OVERLAY_WINDOW) {
        return Ok(existing);
    }
    WebviewWindowBuilder::new(app, OVERLAY_WINDOW, WebviewUrl::App("overlay.html".into()))
        .title(crate::window_titles::current(app, OVERLAY_WINDOW))
        .inner_size(WIDTH, HEIGHT)
        .resizable(false)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(false)
        .focusable(false)
        .visible(false)
        .build()
}

/// Creates the (hidden) window ahead of the first dictation, outside any
/// event handler: creating a window inside one can dead-lock on Windows.
pub fn prepare<R: Runtime>(app: &AppHandle<R>) {
    if let Err(error) = window(app) {
        log::warn!("dictation overlay: {error}");
    }
}

/// The top-left corner for a `width` × `height` window (physical pixels)
/// in the work area at `area_pos` of `area_size`, at `scale`.
#[allow(clippy::cast_possible_truncation)]
pub(crate) fn corner(
    position: OverlayPosition,
    area_pos: (i32, i32),
    area_size: (u32, u32),
    size: (f64, f64),
    scale: f64,
) -> (i32, i32) {
    let (left, top) = (f64::from(area_pos.0), f64::from(area_pos.1));
    let (w, h) = (f64::from(area_size.0), f64::from(area_size.1));
    let (mx, my) = (MARGIN_X * scale, MARGIN_Y * scale);
    let x = match position {
        OverlayPosition::BottomLeft | OverlayPosition::TopLeft => left + mx,
        OverlayPosition::BottomRight | OverlayPosition::TopRight => left + w - size.0 - mx,
        OverlayPosition::BottomCenter | OverlayPosition::TopCenter => left + (w - size.0) / 2.0,
    };
    let y = match position {
        OverlayPosition::TopCenter | OverlayPosition::TopLeft | OverlayPosition::TopRight => {
            top + my
        }
        _ => top + h - size.1 - my,
    };
    (x.round() as i32, y.round() as i32)
}

/// Moves the window to `position` on the monitor the cursor is on (else the
/// primary one), sized for that monitor's scale.
#[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
fn place<R: Runtime>(
    window: &tauri::WebviewWindow<R>,
    position: OverlayPosition,
) -> tauri::Result<()> {
    let monitor = match window
        .cursor_position()
        .ok()
        .and_then(|p| window.monitor_from_point(p.x, p.y).ok().flatten())
    {
        Some(monitor) => Some(monitor),
        None => window.primary_monitor()?,
    };
    let Some(monitor) = monitor else { return Ok(()) };
    let area = monitor.work_area();
    let scale = monitor.scale_factor();
    let size = (WIDTH * scale, HEIGHT * scale);
    let (x, y) = corner(
        position,
        (area.position.x, area.position.y),
        (area.size.width, area.size.height),
        size,
        scale,
    );
    // Moving onto a monitor with another scale makes Windows resize the
    // window; set position, then the size for that scale, then the position
    // again so the corner stays where it belongs.
    window.set_position(PhysicalPosition::new(x, y))?;
    window.set_size(PhysicalSize::new(size.0.round() as u32, size.1.round() as u32))?;
    window.set_position(PhysicalPosition::new(x, y))
}

/// The event's payload: the state and the language to word it in.
#[derive(Clone, Copy, Debug, Serialize)]
struct Payload {
    #[serde(flatten)]
    state: OverlayState,
    lang: &'static str,
}

/// Shows, updates or hides the pill. Failures are logged, never fatal:
/// dictation works without the overlay.
pub fn show<R: Runtime>(
    app: &AppHandle<R>,
    state: OverlayState,
    lang: &'static str,
    position: OverlayPosition,
) {
    // Nib on the desktop listens along (a flag only).
    crate::nib_pet::set_listening(app, matches!(state, OverlayState::Listening { .. }));
    let result = (|| -> tauri::Result<()> {
        if state == OverlayState::Hidden {
            if let Some(existing) = app.get_webview_window(OVERLAY_WINDOW) {
                existing.hide()?;
            }
            return app.emit_to(OVERLAY_WINDOW, OVERLAY_EVENT, Payload { state, lang });
        }
        let window = window(app)?;
        app.emit_to(OVERLAY_WINDOW, OVERLAY_EVENT, Payload { state, lang })?;
        if !window.is_visible().unwrap_or(false) {
            place(&window, position)?;
            window.show()?;
        }
        Ok(())
    })();
    if let Err(error) = result {
        log::warn!("dictation overlay: {error}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn states_serialize_for_the_overlay() {
        let listening = serde_json::to_value(OverlayState::Listening {
            level: 0.5,
            elapsed: 290,
            seconds_left: Some(10),
        });
        assert_eq!(
            listening.unwrap_or_default(),
            serde_json::json!({"phase": "listening", "level": 0.5, "elapsed": 290, "secondsLeft": 10})
        );
        let quiet = serde_json::to_value(OverlayState::Listening {
            level: 0.0,
            elapsed: 0,
            seconds_left: None,
        });
        assert_eq!(
            quiet.unwrap_or_default(),
            serde_json::json!({"phase": "listening", "level": 0.0, "elapsed": 0})
        );
        assert_eq!(
            serde_json::to_value(OverlayState::Recognizing).unwrap_or_default(),
            serde_json::json!({"phase": "recognizing"})
        );
    }

    #[test]
    fn the_pill_sits_inside_the_work_area_where_chosen() {
        // A 1920×1040 work area at (0, 0), scale 1, a 360×60 window.
        let at = |position| corner(position, (0, 0), (1920, 1040), (360.0, 60.0), 1.0);
        assert_eq!(at(OverlayPosition::BottomCenter), (780, 908));
        assert_eq!(at(OverlayPosition::BottomLeft), (24, 908));
        assert_eq!(at(OverlayPosition::BottomRight), (1536, 908));
        assert_eq!(at(OverlayPosition::TopCenter), (780, 72));
        assert_eq!(at(OverlayPosition::TopRight), (1536, 72));
        // A second monitor left of the first, at 150 %.
        let second =
            corner(OverlayPosition::BottomCenter, (-2560, 0), (2560, 1400), (540.0, 90.0), 1.5);
        assert_eq!(second, (-1550, 1202));
    }

    #[test]
    fn positions_use_snake_case_and_default_to_bottom_center() {
        assert_eq!(OverlayPosition::default(), OverlayPosition::BottomCenter);
        assert_eq!(
            serde_json::to_value(OverlayPosition::TopRight).unwrap_or_default(),
            serde_json::json!("top_right")
        );
    }
}
