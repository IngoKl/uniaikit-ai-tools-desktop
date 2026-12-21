//! The change gate: a frame goes to the platform only when the screen
//! changed since the last one it got.
//!
//! A [`Fingerprint`] is a 64×36 grayscale thumbnail (the mean gray of each
//! cell of the full-size frame). Two fingerprints [`differs`] when more than
//! [`CHANGED_SHARE_PERMILLE`] of the cells moved by more than
//! [`CELL_DELTA`] gray levels. That is blind to what is not worth a model
//! call (a blinking caret, a clock's seconds, a hover shade) and sees what
//! is (a dialog, a page that loaded, a menu).
//!
//! The constants were tuned in the spike on real screens; change them only
//! with new measurements, the tests below pin their behaviour.
//!
//! [`settle`] waits until the picture stops moving after an action,
//! [`wait_for_change`] backs the `wait` action, and [`LastSent`] remembers
//! what the platform last saw in the current run.

use std::time::Duration;

use image::RgbaImage;

use super::mapping::Geometry;

/// Thumbnail width and height in cells.
pub const THUMB_WIDTH: usize = 64;
pub const THUMB_HEIGHT: usize = 36;
const CELLS: usize = THUMB_WIDTH * THUMB_HEIGHT;

/// A cell counts as changed when its gray value moved by more than this
/// (0..=255). A 2×14 px caret on a 1920×1080 frame moves a 30×30 cell by
/// about 8, a text cursor line or hover shade stays below it, a dialog or
/// a new page is far above.
pub const CELL_DELTA: u8 = 24;
/// The frame differs when more than this many thousandths of the cells
/// changed: 0.3 % of 2304 cells is 7 cells.
pub const CHANGED_SHARE_PERMILLE: usize = 3;

/// How often [`settle`] and [`wait_for_change`] look at the screen.
pub const POLL_EVERY: Duration = Duration::from_millis(150);
/// [`settle`] gives up after this long and takes the latest frame.
pub const SETTLE_CAP: Duration = Duration::from_millis(1500);

/// A frame's grayscale thumbnail.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Fingerprint(Vec<u8>);

impl Fingerprint {
    /// The thumbnail of `image` (cell means, integer arithmetic).
    pub fn of(image: &RgbaImage) -> Self {
        let (width, height) = (image.width() as usize, image.height() as usize);
        let mut cells = vec![0_u8; CELLS];
        if width == 0 || height == 0 {
            return Self(cells);
        }
        let raw = image.as_raw();
        for cy in 0..THUMB_HEIGHT {
            let y0 = cy * height / THUMB_HEIGHT;
            let y1 = ((cy + 1) * height / THUMB_HEIGHT).max(y0 + 1).min(height);
            for cx in 0..THUMB_WIDTH {
                let x0 = cx * width / THUMB_WIDTH;
                let x1 = ((cx + 1) * width / THUMB_WIDTH).max(x0 + 1).min(width);
                let mut sum = 0_u64;
                for y in y0..y1 {
                    let row = &raw[(y * width + x0) * 4..(y * width + x1) * 4];
                    for px in row.chunks_exact(4) {
                        sum += u64::from(gray(px[0], px[1], px[2]));
                    }
                }
                let count = ((y1 - y0) * (x1 - x0)) as u64;
                cells[cy * THUMB_WIDTH + cx] = u8::try_from(sum / count).unwrap_or(u8::MAX);
            }
        }
        Self(cells)
    }
}

fn gray(r: u8, g: u8, b: u8) -> u32 {
    (299 * u32::from(r) + 587 * u32::from(g) + 114 * u32::from(b)) / 1000
}

/// Whether the screen changed enough from `a` to `b` to be worth sending.
pub fn differs(a: &Fingerprint, b: &Fingerprint) -> bool {
    let moved = a.0.iter().zip(&b.0).filter(|(x, y)| x.abs_diff(**y) > CELL_DELTA).count();
    moved * 1000 > CELLS * CHANGED_SHARE_PERMILLE
}

/// What [`settle`] and [`wait_for_change`] see of time; the real one
/// sleeps, tests advance a fake clock.
pub trait Clock {
    /// Time since this clock started.
    fn elapsed(&self) -> Duration;
    fn sleep(&mut self, duration: Duration);
}

/// The wall clock.
pub struct RealClock(std::time::Instant);

impl RealClock {
    pub fn start() -> Self {
        Self(std::time::Instant::now())
    }
}

impl Clock for RealClock {
    fn elapsed(&self) -> Duration {
        self.0.elapsed()
    }
    fn sleep(&mut self, duration: Duration) {
        std::thread::sleep(duration);
    }
}

/// A captured frame: the full-size picture, where it came from and its
/// fingerprint. JPEG encoding happens later, and only when sent.
pub struct Captured {
    pub image: RgbaImage,
    pub geometry: Geometry,
    pub fingerprint: Fingerprint,
}

/// Captures every [`POLL_EVERY`] until two consecutive frames do not
/// [`differs`], or [`SETTLE_CAP`] has passed; returns the latest frame.
pub fn settle<E>(
    capture: &mut impl FnMut() -> Result<Captured, E>,
    clock: &mut impl Clock,
) -> Result<Captured, E> {
    let start = clock.elapsed();
    let mut previous = capture()?;
    loop {
        if clock.elapsed().saturating_sub(start) >= SETTLE_CAP {
            return Ok(previous);
        }
        clock.sleep(POLL_EVERY);
        let current = capture()?;
        if !differs(&previous.fingerprint, &current.fingerprint) {
            return Ok(current);
        }
        previous = current;
    }
}

/// Polls until the screen differs from `reference` (`true`) or `max` has
/// passed (`false`): the `wait` action.
pub fn wait_for_change<E>(
    reference: &Fingerprint,
    max: Duration,
    capture: &mut impl FnMut() -> Result<Captured, E>,
    clock: &mut impl Clock,
) -> Result<bool, E> {
    let start = clock.elapsed();
    while clock.elapsed().saturating_sub(start) < max {
        clock.sleep(POLL_EVERY.min(max));
        if differs(reference, &capture()?.fingerprint) {
            return Ok(true);
        }
    }
    Ok(false)
}

/// What the platform last received in a run: the fingerprint to compare
/// against and the geometry its coordinates refer to.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Sent {
    pub fingerprint: Fingerprint,
    pub geometry: Geometry,
}

/// The last frame sent, for the current run only.
#[derive(Debug, Default)]
pub struct LastSent {
    run: Option<String>,
    sent: Option<Sent>,
}

impl LastSent {
    /// The last frame sent in `run_id`; nothing for another run.
    pub fn get(&self, run_id: &str) -> Option<&Sent> {
        if self.run.as_deref() == Some(run_id) {
            self.sent.as_ref()
        } else {
            None
        }
    }

    pub fn set(&mut self, run_id: &str, sent: Sent) {
        self.run = Some(run_id.to_owned());
        self.sent = Some(sent);
    }

    /// Forgets everything (the run finished or was stopped).
    pub fn clear(&mut self) {
        self.run = None;
        self.sent = None;
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use std::cell::Cell;

    use image::Rgba;

    use super::*;

    /// A white 1920×1080 frame with a dark window title bar, like a screen.
    pub fn screen() -> RgbaImage {
        let mut image = RgbaImage::from_pixel(1920, 1080, Rgba([245, 245, 245, 255]));
        fill(&mut image, 0, 0, 1920, 60, [40, 40, 90]);
        image
    }

    pub fn fill(image: &mut RgbaImage, x: u32, y: u32, w: u32, h: u32, rgb: [u8; 3]) {
        for py in y..(y + h).min(image.height()) {
            for px in x..(x + w).min(image.width()) {
                image.put_pixel(px, py, Rgba([rgb[0], rgb[1], rgb[2], 255]));
            }
        }
    }

    pub fn captured(image: RgbaImage) -> Captured {
        let fingerprint = Fingerprint::of(&image);
        let geometry = Geometry {
            frame_width: 1280,
            frame_height: 720,
            physical_width: image.width(),
            physical_height: image.height(),
            origin_x: 0,
            origin_y: 0,
        };
        Captured { image, geometry, fingerprint }
    }

    #[derive(Default)]
    pub struct FakeClock {
        pub now: Duration,
    }
    impl Clock for FakeClock {
        fn elapsed(&self) -> Duration {
            self.now
        }
        fn sleep(&mut self, duration: Duration) {
            self.now += duration;
        }
    }

    #[test]
    fn an_identical_frame_is_unchanged() {
        let a = Fingerprint::of(&screen());
        assert!(!differs(&a, &Fingerprint::of(&screen())));
    }

    #[test]
    fn a_blinking_caret_is_unchanged() {
        let mut with_caret = screen();
        fill(&mut with_caret, 700, 500, 2, 14, [0, 0, 0]);
        assert!(!differs(&Fingerprint::of(&screen()), &Fingerprint::of(&with_caret)));
    }

    #[test]
    fn a_dialog_appearing_is_a_change() {
        let mut with_dialog = screen();
        fill(&mut with_dialog, 600, 300, 700, 360, [120, 120, 130]);
        fill(&mut with_dialog, 640, 600, 120, 40, [20, 90, 200]);
        assert!(differs(&Fingerprint::of(&screen()), &Fingerprint::of(&with_dialog)));
    }

    #[test]
    fn a_small_hover_shade_is_unchanged_but_a_menu_is_not() {
        let mut hover = screen();
        fill(&mut hover, 100, 100, 90, 24, [225, 225, 235]);
        assert!(!differs(&Fingerprint::of(&screen()), &Fingerprint::of(&hover)));
        let mut menu = screen();
        fill(&mut menu, 100, 100, 260, 420, [30, 30, 30]);
        assert!(differs(&Fingerprint::of(&screen()), &Fingerprint::of(&menu)));
    }

    #[test]
    fn tiny_images_still_fingerprint() {
        let tiny = RgbaImage::from_pixel(10, 5, Rgba([200, 200, 200, 255]));
        assert_eq!(Fingerprint::of(&tiny).0.len(), CELLS);
        assert_eq!(Fingerprint::of(&RgbaImage::new(0, 0)).0.len(), CELLS);
    }

    #[test]
    fn settle_stops_on_two_equal_frames() {
        let calls = Cell::new(0);
        let mut capture = || -> Result<Captured, ()> {
            let n = calls.get();
            calls.set(n + 1);
            let mut image = screen();
            // The first two frames differ (a page is loading), then it rests.
            if n < 2 {
                fill(&mut image, 0, 100, 1920, 100 * (n + 1), [10, 10, 10]);
            }
            Ok(captured(image))
        };
        let mut clock = FakeClock::default();
        let frame = settle(&mut capture, &mut clock);
        assert!(frame.is_ok());
        assert_eq!(calls.get(), 4);
        assert_eq!(clock.now, POLL_EVERY * 3);
    }

    #[test]
    fn settle_gives_up_after_the_cap() {
        let calls = Cell::new(0_u32);
        // Every frame is another shade: never rests.
        let mut capture = || -> Result<Captured, ()> {
            let n = calls.get();
            calls.set(n + 1);
            let shade = if n.is_multiple_of(2) { 20 } else { 200 };
            let mut image = screen();
            fill(&mut image, 0, 100, 1920, 800, [shade, shade, shade]);
            Ok(captured(image))
        };
        let mut clock = FakeClock::default();
        assert!(settle(&mut capture, &mut clock).is_ok());
        assert!(clock.now >= SETTLE_CAP && clock.now < SETTLE_CAP + POLL_EVERY);
        assert_eq!(u128::from(calls.get()), SETTLE_CAP.as_millis() / POLL_EVERY.as_millis() + 1);
    }

    #[test]
    fn settle_passes_a_capture_error_on() {
        let mut capture = || -> Result<Captured, &'static str> { Err("gone") };
        let mut clock = FakeClock::default();
        assert_eq!(settle(&mut capture, &mut clock).err(), Some("gone"));
    }

    #[test]
    fn wait_sees_a_change_or_times_out() {
        let reference = Fingerprint::of(&screen());
        let calls = Cell::new(0);
        let mut changes_at_third = || -> Result<Captured, ()> {
            calls.set(calls.get() + 1);
            let mut image = screen();
            if calls.get() >= 3 {
                fill(&mut image, 300, 300, 800, 400, [0, 0, 0]);
            }
            Ok(captured(image))
        };
        let mut clock = FakeClock::default();
        assert_eq!(
            wait_for_change(&reference, Duration::from_secs(3), &mut changes_at_third, &mut clock),
            Ok(true)
        );
        assert_eq!(calls.get(), 3);

        let mut never = || -> Result<Captured, ()> { Ok(captured(screen())) };
        let mut clock = FakeClock::default();
        assert_eq!(
            wait_for_change(&reference, Duration::from_millis(500), &mut never, &mut clock),
            Ok(false)
        );
        assert!(clock.now >= Duration::from_millis(500));
    }

    #[test]
    fn last_sent_is_per_run_and_clearable() {
        let sent = Sent {
            fingerprint: Fingerprint::of(&screen()),
            geometry: captured(RgbaImage::new(4, 4)).geometry,
        };
        let mut last = LastSent::default();
        assert!(last.get("r1").is_none(), "the first capture is always sent");
        last.set("r1", sent.clone());
        assert_eq!(last.get("r1"), Some(&sent));
        assert!(last.get("r2").is_none());
        last.clear();
        assert!(last.get("r1").is_none());
    }
}
