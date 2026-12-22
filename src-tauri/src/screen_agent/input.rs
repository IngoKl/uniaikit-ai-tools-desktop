//! Doing the actions: mouse and keyboard through `enigo` (`SendInput`).
//!
//! The cursor is placed with a [`Pointer`], not with enigo's absolute move:
//! enigo maps absolute coordinates onto the primary display only, so a
//! second monitor (or one with a negative origin) would be missed. The
//! default pointer ([`WindowPointer`]) uses Tauri's `set_cursor_position`
//! (`SetCursorPos`, virtual-desktop pixels). Clicks, drags and the wheel
//! are enigo events at the cursor's position.
//!
//! The driver tracks every key and button it holds and lets go of them all
//! in [`Driver::release_all`] (on stop, on error, and when dropped), so a
//! half-finished combo or drag never leaves a modifier stuck. Typing is cut
//! into chunks so a stop is noticed within a few characters.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread::sleep;
use std::time::Duration;

use enigo::{Axis, Button as EnigoButton, Direction, Enigo, Key, Keyboard, Mouse, Settings};

use super::actions::{Button, Step};
use super::guard;
use super::keys;
use super::mapping::Geometry;
use crate::folders::{ToolCode, ToolError};

/// The pause after every action, so the application can react before the
/// next one (and before the screen is looked at).
pub const PAUSE_BETWEEN: Duration = Duration::from_millis(40);
/// The pause after the cursor moved, before a button goes down.
const AFTER_MOVE: Duration = Duration::from_millis(25);
/// Hold time of a key and the gap between two clicks of a double click.
const KEY_HOLD: Duration = Duration::from_millis(15);
const CLICK_GAP: Duration = Duration::from_millis(60);
/// A drag moves in this many steps, pausing between them.
const DRAG_STEPS: i32 = 8;
const DRAG_PAUSE: Duration = Duration::from_millis(20);
/// Typing is cut into pieces of this many characters.
const TYPE_CHUNK: usize = 40;

/// Places the cursor at a pixel of the virtual desktop.
pub trait Pointer {
    fn move_to(&mut self, x: i32, y: i32) -> Result<(), ToolError>;
}

/// The client-area position that is the desktop pixel `target` for a window
/// whose client area starts at `inner` (both physical, on the virtual
/// desktop). `set_cursor_position` wants this, not desktop coordinates.
pub fn client_position(target: (i32, i32), inner: (i32, i32)) -> (f64, f64) {
    // Exact: the difference of two `i32`s fits an `f64`'s 53 bits.
    (f64::from(target.0) - f64::from(inner.0), f64::from(target.1) - f64::from(inner.1))
}

/// Moves the cursor with `SetCursorPos` through one of the app's windows
/// (`set_cursor_position` takes client-area coordinates, so the window's
/// own origin is subtracted, see [`client_position`]). The window should
/// be the pill: it is on screen while the agent works, whereas the main
/// window is often hidden in the tray, minimized windows sit at -32000.
pub struct WindowPointer(pub tauri::WebviewWindow);

impl Pointer for WindowPointer {
    fn move_to(&mut self, x: i32, y: i32) -> Result<(), ToolError> {
        let fail = |what: &str| ToolError::new(ToolCode::IoError, format!("the cursor: {what}"));
        let inner = self.0.inner_position().map_err(|_| fail("no window position"))?;
        let (cx, cy) = client_position((x, y), (inner.x, inner.y));
        self.0
            .set_cursor_position(tauri::PhysicalPosition::new(cx, cy))
            .map_err(|_| fail("it could not be moved"))
    }
}

/// Whether the window this step's input lands in runs with administrator
/// rights while this app does not. Windows (UIPI) would swallow the input
/// without telling `SendInput`, so the step ends here instead and nothing is
/// sent. The window is the one that gets the input: for a click, a drag (its
/// start, where the button goes down) and the wheel it is the window under
/// the target pixel; for text and keys it is the foreground window. A mere
/// cursor move is no input to a window. A level that cannot be read never
/// blocks (as in dictation): the input is tried and `input_error` covers a
/// refusal.
pub fn check_elevation(
    step: &Step,
    geometry: &Geometry,
    probe: &impl crate::elevation::Probe,
) -> Result<(), ToolError> {
    use crate::elevation::{foreground_vs_us, point_vs_us, Elevation};
    let elevation = match step {
        Step::Click { x, y, .. } | Step::Scroll { x, y, .. } => {
            point_vs_us(probe, geometry.screen_point(*x, *y))
        }
        Step::Drag { from, .. } => point_vs_us(probe, geometry.screen_point(from.0, from.1)),
        Step::Type(_) | Step::Keys(_) => foreground_vs_us(probe),
        Step::Move { .. } | Step::Wait(_) | Step::Mark(_) | Step::Say(_) | Step::Clear => {
            Elevation::NotHigher
        }
    };
    if elevation == Elevation::Higher {
        return Err(ToolError::new(
            ToolCode::ElevatedWindow,
            "the window runs with administrator rights, so Windows blocks this app's input into \
             it; nothing was sent. The person must run that program without administrator \
             rights or do this step themselves",
        ));
    }
    Ok(())
}

fn input_error(error: &enigo::InputError) -> ToolError {
    // A refusal is typically UIPI: the window in front runs elevated.
    ToolError::new(ToolCode::IoError, format!("the input was refused: {error}"))
}

fn enigo_button(button: Button) -> EnigoButton {
    match button {
        Button::Left => EnigoButton::Left,
        Button::Right => EnigoButton::Right,
        Button::Middle => EnigoButton::Middle,
    }
}

/// One batch's hands.
pub struct Driver {
    enigo: Enigo,
    pointer: Box<dyn Pointer>,
    stop: Arc<AtomicBool>,
    own_escape: Arc<AtomicBool>,
    held_keys: Vec<Key>,
    held_buttons: Vec<EnigoButton>,
    cursor: Option<(i32, i32)>,
}

impl Driver {
    /// `stop` is polled while typing; `own_escape` is raised while the agent
    /// presses Escape (see `guard::EscWatcher`).
    pub fn new(
        pointer: Box<dyn Pointer>,
        stop: Arc<AtomicBool>,
        own_escape: Arc<AtomicBool>,
    ) -> Result<Self, ToolError> {
        let enigo = Enigo::new(&Settings::default()).map_err(|error| {
            ToolError::new(ToolCode::IoError, format!("the input could not start: {error}"))
        })?;
        Ok(Self {
            enigo,
            pointer,
            stop,
            own_escape,
            held_keys: Vec::new(),
            held_buttons: Vec::new(),
            cursor: None,
        })
    }

    /// The flag raised while the agent presses Escape itself.
    pub fn own_escape(&self) -> Arc<AtomicBool> {
        Arc::clone(&self.own_escape)
    }

    /// Where the agent last put the cursor.
    pub fn cursor(&self) -> Option<(i32, i32)> {
        self.cursor
    }

    /// Runs one step (not `Wait`, which the caller handles).
    pub fn perform(&mut self, step: &Step, geometry: &Geometry) -> Result<(), ToolError> {
        match step {
            Step::Click { x, y, button, count, .. } => {
                self.click_at(geometry.screen_point(*x, *y), *button, *count)
            }
            Step::Move { x, y } => self.move_to(geometry.screen_point(*x, *y)),
            Step::Drag { from, to } => {
                self.drag(geometry.screen_point(from.0, from.1), geometry.screen_point(to.0, to.1))
            }
            Step::Scroll { x, y, dx, dy } => {
                self.move_to(geometry.screen_point(*x, *y))?;
                if *dy != 0 {
                    self.enigo.scroll(*dy, Axis::Vertical).map_err(|e| input_error(&e))?;
                }
                if *dx != 0 {
                    self.enigo.scroll(*dx, Axis::Horizontal).map_err(|e| input_error(&e))?;
                }
                Ok(())
            }
            Step::Type(text) => self.type_text(text),
            Step::Keys(combo) => self.press_combo(combo),
            // Waits are the caller's, ink never reaches the driver.
            Step::Wait(_) | Step::Mark(_) | Step::Say(_) | Step::Clear => Ok(()),
        }
    }

    /// Clicks `count` times with `button` at the desktop pixel `at` (a
    /// click aimed by `aim.rs` comes here directly).
    pub fn click_at(&mut self, at: (i32, i32), button: Button, count: u8) -> Result<(), ToolError> {
        self.move_to(at)?;
        let button = enigo_button(button);
        for n in 0..count {
            if n > 0 {
                sleep(CLICK_GAP);
            }
            self.enigo.button(button, Direction::Click).map_err(|e| input_error(&e))?;
        }
        Ok(())
    }

    fn move_to(&mut self, at: (i32, i32)) -> Result<(), ToolError> {
        self.pointer.move_to(at.0, at.1)?;
        self.cursor = Some(at);
        sleep(AFTER_MOVE);
        Ok(())
    }

    fn drag(&mut self, from: (i32, i32), to: (i32, i32)) -> Result<(), ToolError> {
        self.move_to(from)?;
        self.enigo.button(EnigoButton::Left, Direction::Press).map_err(|e| input_error(&e))?;
        self.held_buttons.push(EnigoButton::Left);
        for n in 1..=DRAG_STEPS {
            sleep(DRAG_PAUSE);
            let x = from.0 + (to.0 - from.0) * n / DRAG_STEPS;
            let y = from.1 + (to.1 - from.1) * n / DRAG_STEPS;
            self.pointer.move_to(x, y)?;
            self.cursor = Some((x, y));
        }
        sleep(DRAG_PAUSE);
        self.enigo.button(EnigoButton::Left, Direction::Release).map_err(|e| input_error(&e))?;
        self.held_buttons.pop();
        Ok(())
    }

    fn type_text(&mut self, text: &str) -> Result<(), ToolError> {
        let chars: Vec<char> = text.chars().collect();
        for chunk in chars.chunks(TYPE_CHUNK) {
            if self.stop.load(Ordering::SeqCst) {
                return Err(guard::stopped());
            }
            let piece: String = chunk.iter().collect();
            self.enigo.text(&piece).map_err(|e| input_error(&e))?;
        }
        Ok(())
    }

    fn press_combo(&mut self, combo: &[Key]) -> Result<(), ToolError> {
        let escape = keys::presses_escape(combo);
        if escape {
            self.own_escape.store(true, Ordering::SeqCst);
        }
        let result = self.press_and_release(combo);
        if escape {
            self.own_escape.store(false, Ordering::SeqCst);
        }
        result
    }

    fn press_and_release(&mut self, combo: &[Key]) -> Result<(), ToolError> {
        for key in combo {
            self.enigo.key(*key, Direction::Press).map_err(|e| input_error(&e))?;
            self.held_keys.push(*key);
        }
        sleep(KEY_HOLD);
        // Released first, forgotten after: a key whose release failed stays
        // held, so `release_all` tries it again.
        while let Some(key) = self.held_keys.last().copied() {
            self.enigo.key(key, Direction::Release).map_err(|e| input_error(&e))?;
            self.held_keys.pop();
        }
        Ok(())
    }

    /// Lets go of every key and button this driver holds. Safe to call at
    /// any time; failures are logged, not returned (there is nothing more
    /// to do about them).
    pub fn release_all(&mut self) {
        while let Some(key) = self.held_keys.pop() {
            if let Err(error) = self.enigo.key(key, Direction::Release) {
                log::warn!("a key could not be released: {error}");
            }
        }
        while let Some(button) = self.held_buttons.pop() {
            if let Err(error) = self.enigo.button(button, Direction::Release) {
                log::warn!("a mouse button could not be released: {error}");
            }
        }
        self.own_escape.store(false, Ordering::SeqCst);
    }
}

impl Drop for Driver {
    fn drop(&mut self) {
        self.release_all();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_client_position_is_the_target_minus_the_windows_origin() {
        // The pill on the primary monitor.
        assert_eq!(client_position((960, 540), (720, 900)), (240.0, -360.0));
        // The pill on a monitor left of and above the primary one.
        assert_eq!(client_position((-1000, -300), (-1700, -900)), (700.0, 600.0));
        // The target on another monitor than the pill: far, but exact.
        assert_eq!(client_position((2500, 40), (-1900, 1000)), (4400.0, -960.0));
        // A minimized main window sits at -32000; the math still holds.
        assert_eq!(client_position((100, 200), (-32000, -32000)), (32100.0, 32200.0));
        // The window's own origin is the client origin.
        assert_eq!(client_position((5, 6), (5, 6)), (0.0, 0.0));
        // Extreme values do not overflow.
        assert_eq!(
            client_position((i32::MAX, i32::MIN), (i32::MIN, i32::MAX)),
            (f64::from(u32::MAX), -f64::from(u32::MAX))
        );
    }

    struct Levels {
        point: Option<u32>,
        foreground: Option<u32>,
    }

    impl crate::elevation::Probe for Levels {
        fn own(&self) -> Option<u32> {
            Some(0x2000)
        }
        fn foreground(&self) -> Option<u32> {
            self.foreground
        }
        fn at(&self, _point: (i32, i32)) -> Option<u32> {
            self.point
        }
    }

    fn geometry() -> Geometry {
        Geometry {
            frame_width: 100,
            frame_height: 100,
            physical_width: 100,
            physical_height: 100,
            origin_x: 0,
            origin_y: 0,
        }
    }

    fn steps() -> Vec<Step> {
        vec![
            Step::Click { x: 5, y: 5, button: Button::Left, count: 1, label: None },
            Step::Drag { from: (1, 1), to: (9, 9) },
            Step::Scroll { x: 5, y: 5, dx: 0, dy: 1 },
            Step::Type("a".to_owned()),
            Step::Keys(vec![Key::Return]),
        ]
    }

    #[test]
    fn input_into_a_higher_window_is_blocked_before_anything_is_sent() {
        // Pointer steps look at the window under the point, text and keys
        // at the foreground window: each is judged by its own window.
        let high_point = Levels { point: Some(0x3000), foreground: Some(0x2000) };
        let high_front = Levels { point: Some(0x2000), foreground: Some(0x3000) };
        for step in steps() {
            let pointer =
                matches!(step, Step::Click { .. } | Step::Drag { .. } | Step::Scroll { .. });
            let (blocking, other) =
                if pointer { (&high_point, &high_front) } else { (&high_front, &high_point) };
            let error = check_elevation(&step, &geometry(), blocking).err();
            assert_eq!(error.map(|e| e.code), Some(ToolCode::ElevatedWindow), "{step:?}");
            assert!(check_elevation(&step, &geometry(), other).is_ok(), "{step:?}");
        }
    }

    #[test]
    fn the_same_level_or_an_unreadable_one_lets_the_input_through() {
        let same = Levels { point: Some(0x2000), foreground: Some(0x2000) };
        let unknown = Levels { point: None, foreground: None };
        for step in steps() {
            assert!(check_elevation(&step, &geometry(), &same).is_ok(), "{step:?}");
            assert!(check_elevation(&step, &geometry(), &unknown).is_ok(), "{step:?}");
        }
    }

    #[test]
    fn a_cursor_move_and_the_ink_steps_are_never_blocked() {
        let high = Levels { point: Some(0x3000), foreground: Some(0x3000) };
        for step in [Step::Move { x: 1, y: 1 }, Step::Wait(10), Step::Clear] {
            assert!(check_elevation(&step, &geometry(), &high).is_ok());
        }
    }

    #[test]
    fn buttons_map() {
        assert_eq!(enigo_button(Button::Left), EnigoButton::Left);
        assert_eq!(enigo_button(Button::Right), EnigoButton::Right);
        assert_eq!(enigo_button(Button::Middle), EnigoButton::Middle);
    }

    #[test]
    fn a_refused_input_is_an_io_error_without_content() {
        let error = input_error(&enigo::InputError::Simulate("x"));
        assert_eq!(error.code, ToolCode::IoError);
    }

    #[test]
    fn the_pause_between_actions_is_short() {
        assert!(PAUSE_BETWEEN <= Duration::from_millis(100));
    }
}
