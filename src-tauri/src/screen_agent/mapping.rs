//! From a pixel of the frame the platform saw to a pixel of the screen.
//!
//! The frame is the monitor's picture, scaled down so its longer edge fits
//! `max_edge`. The model names coordinates in that frame; the cursor lives
//! in the monitor's physical pixels, offset by the monitor's origin on the
//! virtual desktop (negative for a monitor left of or above the primary
//! one). So `screen = origin + frame * (physical / frame_size)`, per axis,
//! and the DPI scale never enters: the physical size already contains it.

/// How one monitor's frame relates to the desktop's physical pixels.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Geometry {
    pub frame_width: u32,
    pub frame_height: u32,
    pub physical_width: u32,
    pub physical_height: u32,
    /// The monitor's top-left corner on the virtual desktop.
    pub origin_x: i32,
    pub origin_y: i32,
}

impl Geometry {
    /// Physical pixels per frame pixel, per axis.
    pub fn scale(&self) -> (f64, f64) {
        (
            f64::from(self.physical_width) / f64::from(self.frame_width.max(1)),
            f64::from(self.physical_height) / f64::from(self.frame_height.max(1)),
        )
    }

    /// Whether `(x, y)` is a pixel of the frame.
    pub fn in_frame(&self, x: u32, y: u32) -> bool {
        x < self.frame_width && y < self.frame_height
    }

    /// The physical desktop pixel under the middle of frame pixel `(x, y)`,
    /// rounded down and clamped to the monitor's rectangle.
    pub fn screen_point(&self, x: u32, y: u32) -> (i32, i32) {
        let (sx, sy) = self.scale();
        (
            self.origin_x + axis(x, sx, self.physical_width),
            self.origin_y + axis(y, sy, self.physical_height),
        )
    }

    /// The unrounded desktop position of a point of the frame, given as
    /// (fractional) frame pixels: `origin + frame * scale`. A pixel's left
    /// or top edge is its whole number, its middle `+ 0.5`. For ink, which
    /// needs no whole pixel.
    pub fn desktop_point(&self, x: f64, y: f64) -> (f64, f64) {
        let (sx, sy) = self.scale();
        (f64::from(self.origin_x) + x * sx, f64::from(self.origin_y) + y * sy)
    }
}

/// One axis: the middle of pixel `v`, scaled, inside `0..size`.
#[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
fn axis(v: u32, scale: f64, size: u32) -> i32 {
    let last = size.saturating_sub(1);
    let scaled = ((f64::from(v) + 0.5) * scale).floor();
    // Non-negative and far below `u32::MAX` by construction.
    let scaled = scaled.clamp(0.0, f64::from(last)) as u32;
    i32::try_from(scaled).unwrap_or(i32::MAX)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A monitor of `w`×`h` physical pixels whose frame fits 1280 px.
    fn monitor(w: u32, h: u32, origin: (i32, i32)) -> Geometry {
        let (fw, fh) = crate::screen_agent::capture::fit_size(w, h, 1280);
        Geometry {
            frame_width: fw,
            frame_height: fh,
            physical_width: w,
            physical_height: h,
            origin_x: origin.0,
            origin_y: origin.1,
        }
    }

    #[test]
    fn one_to_one_at_100_percent_when_the_frame_is_not_scaled() {
        let geometry = Geometry {
            frame_width: 1024,
            frame_height: 768,
            physical_width: 1024,
            physical_height: 768,
            origin_x: 0,
            origin_y: 0,
        };
        assert_eq!(geometry.screen_point(0, 0), (0, 0));
        assert_eq!(geometry.screen_point(500, 300), (500, 300));
        assert_eq!(geometry.screen_point(1023, 767), (1023, 767));
    }

    #[test]
    fn scales_at_100_125_150_and_200_percent_of_a_1920_wide_desktop() {
        // Physical sizes of a 1920x1080 logical desktop; the frame is 1280x720.
        for (percent, w, h, scale) in [
            (100, 1920, 1080, 1.5),
            (125, 2400, 1350, 1.875),
            (150, 2880, 1620, 2.25),
            (200, 3840, 2160, 3.0),
        ] {
            let geometry = monitor(w, h, (0, 0));
            assert_eq!((geometry.frame_width, geometry.frame_height), (1280, 720), "{percent}%");
            let (sx, sy) = geometry.scale();
            assert!((sx - scale).abs() < 1e-9 && (sy - scale).abs() < 1e-9, "{percent}%");
            // The frame's middle is the screen's middle, within the pixel block.
            let (x, y) = geometry.screen_point(640, 360);
            assert!((x - i32::try_from(w / 2).unwrap_or(0)).abs() <= 2, "{percent}% x={x}");
            assert!((y - i32::try_from(h / 2).unwrap_or(0)).abs() <= 2, "{percent}% y={y}");
        }
    }

    #[test]
    fn never_leaves_the_monitor() {
        let geometry = monitor(2400, 1350, (0, 0));
        assert_eq!(geometry.screen_point(1279, 719), (2399, 1349));
        assert_eq!(geometry.screen_point(5000, 5000), (2399, 1349));
        assert_eq!(geometry.screen_point(0, 0).0, 0);
    }

    #[test]
    fn a_monitor_left_of_the_primary_has_a_negative_origin() {
        let geometry = monitor(1920, 1080, (-1920, -200));
        assert_eq!(geometry.screen_point(0, 0), (-1920, -200));
        let (x, y) = geometry.screen_point(640, 360);
        assert!((x - (-960)).abs() <= 2 && (y - 340).abs() <= 2, "{x},{y}");
        let (x, y) = geometry.screen_point(1279, 719);
        assert_eq!((x, y), (-1, 879));
    }

    #[test]
    fn a_secondary_monitor_right_of_the_primary() {
        let geometry = monitor(2560, 1440, (1920, 0));
        assert_eq!(geometry.screen_point(0, 0), (1921, 1));
        assert_eq!(geometry.screen_point(1279, 719), (1920 + 2559, 1439));
    }

    #[test]
    fn the_unrounded_point_follows_origin_and_scale() {
        let geometry = monitor(2560, 1440, (-2560, 100));
        assert_eq!(geometry.desktop_point(0.0, 0.0), (-2560.0, 100.0));
        assert_eq!(geometry.desktop_point(640.0, 360.0), (-1280.0, 820.0));
        assert_eq!(geometry.desktop_point(1280.0, 720.0), (0.0, 1540.0));
    }

    #[test]
    fn frame_bounds() {
        let geometry = monitor(1920, 1080, (0, 0));
        assert!(geometry.in_frame(1279, 719));
        assert!(!geometry.in_frame(1280, 0));
        assert!(!geometry.in_frame(0, 720));
    }
}
