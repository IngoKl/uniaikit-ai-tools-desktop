//! The named controls the platform's model may click: buttons, menu items,
//! tabs, fields, list items … of the window in front and of the taskbar,
//! read through UI Automation with each frame that changed and sent as the
//! `screen_act` result's `elements` (`docs/architecture.md`).
//!
//! The model then clicks a control's middle instead of estimating it off a
//! downscaled screenshot, which saves steps that miss. Only a control's
//! name, kind and rectangle are read, never a field's value and nothing of
//! a password field; nothing is clicked or typed through UI Automation. The
//! names leave the PC only with the frame they describe, which shows them
//! anyway, and never while a sensitive window is in front (the frame is not
//! made then).
//!
//! The lookup runs on a thread of its own and is given up after
//! [`LOOKUP_LIMIT`]: a huge tree (a long web page) then sends no list, and
//! the model works from the frame alone, as before.

use std::time::Duration;

use super::mapping::Geometry;

/// How long the lookup may take before the frame goes without a list.
pub const LOOKUP_LIMIT: Duration = Duration::from_millis(400);
/// At most this many controls go along (the contract's limit).
pub const MAX_CONTROLS: usize = 80;
/// A name is cut to this many characters (the contract's limit).
const NAME_MAX_CHARS: usize = 80;

/// One control as UI Automation names it, its rectangle in physical
/// desktop pixels (left, top, right, bottom).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Control {
    pub name: String,
    pub role: &'static str,
    pub rect: (i32, i32, i32, i32),
}

/// One control in pixels of the frame, as it goes to the platform.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
pub struct FrameControl {
    pub name: String,
    pub role: &'static str,
    pub x: u32,
    pub y: u32,
    pub w: u32,
    pub h: u32,
}

/// Where the controls come from; the real one is [`Uia`].
pub trait Controls {
    /// The named controls in front, or `None` when they cannot be read in time.
    fn controls(&self) -> Option<Vec<Control>>;
}

/// The controls of `found` that show in the frame of `geometry`, in frame
/// pixels: clipped to the frame, at least one pixel each way, one per
/// name and box, at most [`MAX_CONTROLS`], names cleaned.
pub fn in_frame(found: &[Control], geometry: &Geometry) -> Vec<FrameControl> {
    let (sx, sy) = geometry.scale();
    let mut kept: Vec<FrameControl> = Vec::new();
    for control in found {
        let name = clean(&control.name);
        if name.is_empty() {
            continue;
        }
        let (left, top, right, bottom) = control.rect;
        let to_frame = |value: i32, origin: i32, scale: f64, size: u32| -> f64 {
            (f64::from(value - origin) / scale).clamp(0.0, f64::from(size))
        };
        let x1 = to_frame(left, geometry.origin_x, sx, geometry.frame_width);
        let y1 = to_frame(top, geometry.origin_y, sy, geometry.frame_height);
        let x2 = to_frame(right, geometry.origin_x, sx, geometry.frame_width);
        let y2 = to_frame(bottom, geometry.origin_y, sy, geometry.frame_height);
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let (x, y, w, h) = (
            x1.floor() as u32,
            y1.floor() as u32,
            (x2 - x1.floor()).floor() as u32,
            (y2 - y1.floor()).floor() as u32,
        );
        if w == 0 || h == 0 {
            continue;
        }
        let entry = FrameControl { name, role: control.role, x, y, w, h };
        if !kept.contains(&entry) {
            kept.push(entry);
        }
        if kept.len() == MAX_CONTROLS {
            break;
        }
    }
    kept
}

/// One line of plain text: no control characters, runs of white space as
/// one space, at most [`NAME_MAX_CHARS`] characters.
fn clean(name: &str) -> String {
    let plain: String =
        name.chars().map(|c| if c.is_control() { ' ' } else { c }).collect::<String>();
    plain.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(NAME_MAX_CHARS).collect()
}

/// The real lookup through UI Automation (Windows only; elsewhere none).
pub struct Uia;

impl Controls for Uia {
    fn controls(&self) -> Option<Vec<Control>> {
        #[cfg(windows)]
        {
            use std::sync::atomic::AtomicBool;
            static BUSY: AtomicBool = AtomicBool::new(false);
            super::pane::run_bounded(&BUSY, LOOKUP_LIMIT, read)
        }
        #[cfg(not(windows))]
        {
            None
        }
    }
}

/// Reads the named controls of the focused element's top-level window and
/// of the taskbar on the calling thread, which must be a fresh one
/// (`UIAutomation::new` joins it to the multithreaded COM apartment).
#[cfg(windows)]
fn read() -> Option<Vec<Control>> {
    use uiautomation::types::{ControlType, TreeScope, UIProperty};
    use uiautomation::variants::Variant;
    use uiautomation::{UIAutomation, UIElement};

    const KINDS: &[(ControlType, &str)] = &[
        (ControlType::Button, "button"),
        (ControlType::SplitButton, "split_button"),
        (ControlType::MenuItem, "menu_item"),
        (ControlType::TabItem, "tab_item"),
        (ControlType::ListItem, "list_item"),
        (ControlType::TreeItem, "tree_item"),
        (ControlType::DataItem, "data_item"),
        (ControlType::Edit, "edit"),
        (ControlType::ComboBox, "combo_box"),
        (ControlType::Hyperlink, "hyperlink"),
        (ControlType::CheckBox, "check_box"),
        (ControlType::RadioButton, "radio_button"),
    ];
    const MAX_DEPTH: usize = 32;

    let automation = UIAutomation::new().ok()?;
    let root = automation.get_root_element().ok()?;
    let walker = automation.get_control_view_walker().ok()?;
    let top_of = |element: UIElement| -> Option<UIElement> {
        let mut current = element;
        for _ in 0..MAX_DEPTH {
            let parent = walker.get_parent(&current).ok()?;
            if automation.compare_elements(&parent, &root).unwrap_or(false) {
                return Some(current);
            }
            current = parent;
        }
        None
    };
    let mut windows: Vec<UIElement> = Vec::new();
    if let Some(window) = automation.get_focused_element().ok().and_then(top_of) {
        windows.push(window);
    }
    let tray = automation
        .create_property_condition(UIProperty::ClassName, Variant::from("Shell_TrayWnd"), None)
        .ok()?;
    if let Ok(taskbar) = root.find_first(TreeScope::Children, &tray) {
        let same =
            windows.iter().any(|w| automation.compare_elements(w, &taskbar).unwrap_or(false));
        if !same {
            windows.push(taskbar);
        }
    }

    let mut kinds = None;
    for (kind, _) in KINDS {
        let one = automation
            .create_property_condition(UIProperty::ControlType, Variant::from(*kind as i32), None)
            .ok()?;
        kinds = Some(match kinds {
            None => one,
            Some(either) => automation.create_or_condition(either, one).ok()?,
        });
    }
    let shown = automation
        .create_property_condition(UIProperty::IsOffscreen, Variant::from(false), None)
        .ok()?;
    let condition = automation.create_and_condition(kinds?, shown).ok()?;
    let cache = automation.create_cache_request().ok()?;
    for property in [
        UIProperty::Name,
        UIProperty::ControlType,
        UIProperty::BoundingRectangle,
        UIProperty::IsPassword,
    ] {
        cache.add_property(property).ok()?;
    }

    let mut found = Vec::new();
    for window in &windows {
        let Ok(elements) = window.find_all_build_cache(TreeScope::Descendants, &condition, &cache)
        else {
            continue;
        };
        for element in elements {
            if element.is_cached_password().unwrap_or(true) {
                continue;
            }
            let Ok(kind) = element.get_cached_control_type() else { continue };
            let Some(role) = KINDS.iter().find(|(k, _)| *k == kind).map(|(_, r)| *r) else {
                continue;
            };
            let name = element.get_cached_name().unwrap_or_default();
            let Ok(rect) = element.get_cached_bounding_rectangle() else { continue };
            found.push(Control {
                name,
                role,
                rect: (rect.get_left(), rect.get_top(), rect.get_right(), rect.get_bottom()),
            });
        }
    }
    Some(found)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A 4K monitor at (0, 0) seen as a 1280 x 720 frame (3x).
    fn geometry() -> Geometry {
        Geometry {
            frame_width: 1280,
            frame_height: 720,
            physical_width: 3840,
            physical_height: 2160,
            origin_x: 0,
            origin_y: 0,
        }
    }

    fn control(name: &str, rect: (i32, i32, i32, i32)) -> Control {
        Control { name: name.into(), role: "button", rect }
    }

    #[test]
    fn a_control_is_mapped_to_frame_pixels() {
        let found = in_frame(&[control("Explorer", (1200, 2100, 1266, 2160))], &geometry());
        assert_eq!(
            found,
            vec![FrameControl {
                name: "Explorer".into(),
                role: "button",
                x: 400,
                y: 700,
                w: 22,
                h: 20
            }]
        );
    }

    #[test]
    fn a_control_off_the_frame_or_without_a_name_is_left_out() {
        let found = in_frame(
            &[
                control("", (0, 0, 90, 90)),
                control("  \n ", (0, 0, 90, 90)),
                control("Links", (-500, 0, -10, 90)),
                control("Unten", (0, 3000, 90, 3100)),
                control("Winzig", (10, 10, 11, 11)),
            ],
            &geometry(),
        );
        assert!(found.is_empty(), "{found:?}");
    }

    #[test]
    fn a_control_half_off_the_frame_is_clipped() {
        let found = in_frame(&[control("Rand", (3800, 0, 3900, 30))], &geometry());
        assert_eq!((found[0].x, found[0].w), (1266, 14));
    }

    #[test]
    fn a_control_on_a_monitor_to_the_left_is_mapped_from_its_origin() {
        let mut left = geometry();
        left.origin_x = -3840;
        let found = in_frame(&[control("Datei", (-3840, 0, -3810, 30))], &left);
        assert_eq!((found[0].x, found[0].y, found[0].w, found[0].h), (0, 0, 10, 10));
    }

    #[test]
    fn names_are_one_clean_line_and_duplicates_go() {
        let long = "x".repeat(200);
        let found = in_frame(
            &[
                control("Speichern\nunter\t…", (0, 0, 90, 90)),
                control("Speichern unter …", (0, 0, 90, 90)),
                control(&long, (0, 0, 90, 90)),
            ],
            &geometry(),
        );
        assert_eq!(found.len(), 2);
        assert_eq!(found[0].name, "Speichern unter …");
        assert_eq!(found[1].name.chars().count(), 80);
    }

    #[test]
    fn at_most_eighty_controls_go_along() {
        let many: Vec<Control> =
            (0..200).map(|i| control(&format!("Knopf {i}"), (0, i * 9, 90, i * 9 + 9))).collect();
        assert_eq!(in_frame(&many, &geometry()).len(), MAX_CONTROLS);
    }
}

#[cfg(all(test, windows))]
mod live {
    /// Reads the real controls in front; run by hand (`--ignored`).
    #[test]
    #[ignore = "reads this PC's screen through UI Automation"]
    #[allow(clippy::print_stderr)]
    fn reads_the_controls_in_front_in_time() {
        let started = std::time::Instant::now();
        let found = super::read();
        let took = started.elapsed();
        let count = found.as_ref().map_or(0, Vec::len);
        eprintln!("controls: {count} in {took:?}");
        assert!(found.is_some());
    }
}
