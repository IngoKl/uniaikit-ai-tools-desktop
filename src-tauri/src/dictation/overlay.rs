//! The overlay pill: a small always-on-top window at the bottom of the
//! screen („Hört zu …“ with a level bar, „Wird erkannt …“).
//!
//! It must never take the focus from the app the person dictates into: it
//! is created unfocused and not focusable (`WS_EX_NOACTIVATE`, shown with
//! `SW_SHOWNOACTIVATE`), ignores the mouse (click-through) and has no
//! taskbar entry. Its web view may only listen to events (capability
//! `dictation-overlay`) and is granted no app command; the core emits
//! [`OVERLAY_EVENT`] to it by name and every app-wide event to `main`.
//! That addresses, it does not isolate: a listener for target `main` here
//! would hear main's events too, so no event payload carries anything
//! sensitive (`.claude/rules/rust-core.md`, decision 0008).

use serde::Serialize;
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, Runtime, WebviewUrl, WebviewWindowBuilder,
};

pub const OVERLAY_WINDOW: &str = "dictation-overlay";
/// Emitted to the overlay window only.
pub const OVERLAY_EVENT: &str = "dictation:overlay";

const WIDTH: f64 = 260.0;
const HEIGHT: f64 = 64.0;
/// Distance from the bottom of the work area, in logical pixels.
const MARGIN_BOTTOM: f64 = 72.0;

/// What the pill shows.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(tag = "phase", rename_all = "snake_case")]
pub enum OverlayState {
    Listening {
        level: f32,
        /// Seconds left before the cap, once the warning is due.
        #[serde(rename = "secondsLeft", skip_serializing_if = "Option::is_none")]
        seconds_left: Option<u32>,
    },
    Recognizing,
    /// The recording is being sent to the platform and recognised there.
    RecognizingRemote,
    /// The transcript is being tidied by the platform.
    Cleaning,
    Hidden,
}

fn window<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<tauri::WebviewWindow<R>> {
    if let Some(existing) = app.get_webview_window(OVERLAY_WINDOW) {
        return Ok(existing);
    }
    let window =
        WebviewWindowBuilder::new(app, OVERLAY_WINDOW, WebviewUrl::App("overlay.html".into()))
            .title("UniAiKit Diktat")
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
            .build()?;
    window.set_ignore_cursor_events(true)?;
    Ok(window)
}

/// Bottom centre of the monitor the cursor is on (else the primary one).
fn place<R: Runtime>(window: &tauri::WebviewWindow<R>) -> tauri::Result<()> {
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
    let width = WIDTH * scale;
    let height = HEIGHT * scale;
    let x = f64::from(area.position.x) + (f64::from(area.size.width) - width) / 2.0;
    let y =
        f64::from(area.position.y) + f64::from(area.size.height) - height - MARGIN_BOTTOM * scale;
    #[allow(clippy::cast_possible_truncation)]
    window.set_position(PhysicalPosition::new(x.round() as i32, y.round() as i32))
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
pub fn show<R: Runtime>(app: &AppHandle<R>, state: OverlayState, lang: &'static str) {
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
            place(&window)?;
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
    fn states_serialise_for_the_overlay() {
        let listening =
            serde_json::to_value(OverlayState::Listening { level: 0.5, seconds_left: Some(10) });
        assert_eq!(
            listening.unwrap_or_default(),
            serde_json::json!({"phase": "listening", "level": 0.5, "secondsLeft": 10})
        );
        let quiet =
            serde_json::to_value(OverlayState::Listening { level: 0.0, seconds_left: None });
        assert_eq!(
            quiet.unwrap_or_default(),
            serde_json::json!({"phase": "listening", "level": 0.0})
        );
        assert_eq!(
            serde_json::to_value(OverlayState::Recognizing).unwrap_or_default(),
            serde_json::json!({"phase": "recognizing"})
        );
    }
}
