//! Looking at the screen: one monitor, in memory only.
//!
//! The monitor to capture is the one containing a point (the pill's
//! position when the run started), taken with `xcap`. The full-size RGBA
//! picture is fingerprinted at once ([`super::change`]); it is scaled down
//! to the frame's size and encoded as JPEG only when the change gate says
//! the platform should see it ([`Frame::jpeg`]). Nothing here writes to disk
//! or logs pixels.

use image::codecs::jpeg::JpegEncoder;
use image::imageops::{self, FilterType};
use image::{DynamicImage, ExtendedColorType, ImageEncoder, RgbaImage};

use super::change::{Captured, Fingerprint};
use super::mapping::Geometry;

/// The frame's longer edge unless the request says otherwise.
pub const DEFAULT_MAX_EDGE: u32 = 1280;
/// The contract's bounds for `capture.max_edge` (≤ 4096 px per side).
pub const MIN_MAX_EDGE: u32 = 320;
pub const MAX_MAX_EDGE: u32 = 4096;
/// JPEG quality unless the request says otherwise.
pub const DEFAULT_QUALITY: u8 = 70;
/// The contract's cap for an image (1.5 MB); a bigger JPEG is re-encoded
/// at lower quality.
pub const MAX_JPEG_BYTES: usize = 1_500_000;

/// The frame size for a `width`×`height` monitor: the longer edge at most
/// `max_edge`, the aspect kept, never enlarged, at least 1 px.
pub fn fit_size(width: u32, height: u32, max_edge: u32) -> (u32, u32) {
    let longer = width.max(height);
    if longer <= max_edge || longer == 0 {
        return (width.max(1), height.max(1));
    }
    let shrink = |side: u32| {
        let scaled =
            (u64::from(side) * u64::from(max_edge) + u64::from(longer) / 2) / u64::from(longer);
        u32::try_from(scaled).unwrap_or(max_edge).max(1)
    };
    (shrink(width), shrink(height))
}

/// A captured monitor picture, ready for the change gate.
pub struct Frame {
    pub image: RgbaImage,
    pub geometry: Geometry,
    pub fingerprint: Fingerprint,
}

impl From<Captured> for Frame {
    fn from(captured: Captured) -> Self {
        Self {
            image: captured.image,
            geometry: captured.geometry,
            fingerprint: captured.fingerprint,
        }
    }
}

impl From<Frame> for Captured {
    fn from(frame: Frame) -> Self {
        Self { image: frame.image, geometry: frame.geometry, fingerprint: frame.fingerprint }
    }
}

impl Frame {
    /// Wraps a monitor picture whose top-left lies at `origin` on the
    /// virtual desktop; the frame will be at most `max_edge` px long.
    pub fn new(image: RgbaImage, origin: (i32, i32), max_edge: u32) -> Self {
        let (frame_width, frame_height) = fit_size(image.width(), image.height(), max_edge);
        let geometry = Geometry {
            frame_width,
            frame_height,
            physical_width: image.width(),
            physical_height: image.height(),
            origin_x: origin.0,
            origin_y: origin.1,
        };
        let fingerprint = Fingerprint::of(&image);
        Self { image, geometry, fingerprint }
    }
}

/// Scales `image` to `size` and encodes it as JPEG, lowering the quality
/// until it fits [`MAX_JPEG_BYTES`].
pub fn encode_jpeg(image: &RgbaImage, size: (u32, u32), quality: u8) -> Result<Vec<u8>, String> {
    let scaled;
    let source = if (image.width(), image.height()) == size {
        image
    } else {
        scaled = imageops::resize(image, size.0, size.1, FilterType::Triangle);
        &scaled
    };
    let rgb = DynamicImage::ImageRgba8(source.clone()).into_rgb8();
    let mut quality = quality.clamp(1, 100);
    loop {
        let mut bytes = Vec::new();
        JpegEncoder::new_with_quality(&mut bytes, quality)
            .write_image(rgb.as_raw(), rgb.width(), rgb.height(), ExtendedColorType::Rgb8)
            .map_err(|error| format!("the JPEG encoder failed: {error}"))?;
        if bytes.len() <= MAX_JPEG_BYTES || quality <= 20 {
            return Ok(bytes);
        }
        quality = quality.saturating_sub(15).max(20);
    }
}

/// Captures the monitor containing `point` (the primary one when no monitor
/// does), a frame of at most `max_edge` px.
pub fn capture_at(point: (i32, i32), max_edge: u32) -> Result<Frame, String> {
    let monitor = match xcap::Monitor::from_point(point.0, point.1) {
        Ok(monitor) => monitor,
        Err(_) => primary()?,
    };
    let origin = (
        monitor.x().map_err(|e| format!("monitor position: {e}"))?,
        monitor.y().map_err(|e| format!("monitor position: {e}"))?,
    );
    let image = monitor.capture_image().map_err(|e| format!("capture: {e}"))?;
    if image.width() == 0 || image.height() == 0 {
        return Err("the monitor's picture is empty".to_owned());
    }
    Ok(Frame::new(image, origin, max_edge))
}

fn primary() -> Result<xcap::Monitor, String> {
    let monitors = xcap::Monitor::all().map_err(|e| format!("monitors: {e}"))?;
    let primary = monitors.iter().position(|m| m.is_primary().unwrap_or(false));
    monitors.into_iter().nth(primary.unwrap_or(0)).ok_or_else(|| "no monitor found".to_owned())
}

#[cfg(test)]
mod tests {
    use image::Rgba;

    use super::*;

    #[test]
    fn fits_the_longer_edge_and_keeps_the_aspect() {
        assert_eq!(fit_size(1920, 1080, 1280), (1280, 720));
        assert_eq!(fit_size(2400, 1350, 1280), (1280, 720));
        assert_eq!(fit_size(3840, 2160, 1280), (1280, 720));
        assert_eq!(fit_size(1080, 1920, 1280), (720, 1280));
        assert_eq!(fit_size(2560, 1080, 1280), (1280, 540));
    }

    #[test]
    fn never_enlarges() {
        assert_eq!(fit_size(1024, 768, 1280), (1024, 768));
        assert_eq!(fit_size(1280, 720, 1280), (1280, 720));
    }

    #[test]
    fn never_collapses_to_zero() {
        assert_eq!(fit_size(16384, 10, 320), (320, 1));
        assert_eq!(fit_size(0, 0, 1280), (1, 1));
    }

    #[test]
    fn the_frame_knows_its_geometry() {
        let image = RgbaImage::from_pixel(2400, 1350, Rgba([10, 20, 30, 255]));
        let frame = Frame::new(image, (-2400, 0), 1280);
        assert_eq!((frame.geometry.frame_width, frame.geometry.frame_height), (1280, 720));
        assert_eq!(frame.geometry.origin_x, -2400);
        assert_eq!(frame.geometry.physical_width, 2400);
    }

    #[test]
    fn encodes_a_scaled_jpeg() {
        let image = RgbaImage::from_pixel(800, 400, Rgba([200, 30, 30, 255]));
        let frame = Frame::new(image, (0, 0), 320);
        let size = (frame.geometry.frame_width, frame.geometry.frame_height);
        let bytes = encode_jpeg(&frame.image, size, 70).unwrap_or_default();
        assert_eq!(&bytes[..3], &[0xFF, 0xD8, 0xFF]);
        let decoded = image::load_from_memory_with_format(&bytes, image::ImageFormat::Jpeg).ok();
        assert_eq!(decoded.map(|d| (d.width(), d.height())), Some((320, 160)));
    }
}
