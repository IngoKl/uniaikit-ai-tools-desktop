//! Aiming a click at the element its label names.
//!
//! The model sees the screen scaled down (a 4K monitor at a third of its
//! size), so a small target such as a taskbar button is only a few frame
//! pixels wide and a click can land on its neighbour. Every click carries a
//! `label`, the target's name that a confirmation quotes. Before clicking,
//! UI Automation is asked which elements lie within [`SNAP_RADIUS_FRAME_PX`]
//! of the point. The click moves to the middle of an element only when:
//!
//! - the element at the point itself does not already carry the label
//!   (then the point stays);
//! - **exactly one** element in the radius carries it ([`names_match`]):
//!   none or several mean the original point;
//! - that element belongs to the same top-level window as the element at
//!   the point: a click never moves into another window or program;
//! - its middle lies within twice the radius of the point.
//!
//! Everything else around a click stays as it was: the guards before and
//! after it, the foreground program and web-pane checks of the batch.
//! Like `pane.rs`, the lookup is a best effort on its own short-lived thread
//! with a time limit; when it fails or is slow, the point stays. Names are
//! compared in memory and never logged or sent; the log says only that a
//! click moved and by how much.

use std::time::Duration;

use super::actions::Step;
use super::mapping::Geometry;

/// How far around the point an element may be, in pixels of the frame
/// the model saw (on a 4K monitor about one taskbar button).
pub const SNAP_RADIUS_FRAME_PX: f64 = 24.0;
/// How long the lookup may take before the point is used as it is.
pub const LOOKUP_LIMIT: Duration = Duration::from_millis(300);
/// Sample points per side of the middle: a square grid of
/// `(2 * GRID + 1)²` points inside the radius.
#[cfg(windows)]
const GRID: i32 = 3;
/// How many parents are followed to find an element's top-level window.
#[cfg(windows)]
const MAX_DEPTH: usize = 64;
/// The shortest label that is compared at all.
const MIN_LABEL_CHARS: usize = 2;

/// An element seen near the point.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Seen {
    /// UI Automation's runtime id: one element seen at several points is one.
    pub id: Vec<i32>,
    /// Its name (in memory only).
    pub name: String,
    /// Its bounding rectangle in desktop pixels: left, top, right, bottom.
    pub rect: (i32, i32, i32, i32),
    /// The runtime id of its top-level window; `None` when unknown.
    pub top: Option<Vec<i32>>,
}

/// What lies at and around the point.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Around {
    /// The element right at the point.
    pub at_point: Option<Seen>,
    /// The elements within the radius whose name carries the label.
    pub matching: Vec<Seen>,
}

/// The lookup, behind a trait so the decision is tested with a fake.
pub trait Elements {
    /// The elements within `radius` desktop pixels of `point` whose name
    /// carries `label`, and the element at `point`; `None` when unknown.
    fn around(&self, point: (i32, i32), radius: i32, label: &str) -> Option<Around>;
}

/// Lower case, letters and digits only, words separated by one space.
fn words(text: &str) -> String {
    let spaced: String = text
        .chars()
        .map(|c| if c.is_alphanumeric() { c.to_lowercase().next().unwrap_or(c) } else { ' ' })
        .collect();
    spaced.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Whether an element's name carries the label: the label's words appear
/// in the name as whole words, in order („Explorer“ in „Datei-Explorer – 1
/// ausgeführtes Fenster“, not in „Explorers“).
pub fn names_match(name: &str, label: &str) -> bool {
    let label = words(label);
    if label.chars().count() < MIN_LABEL_CHARS {
        return false;
    }
    format!(" {} ", words(name)).contains(&format!(" {label} "))
}

/// The middle of a rectangle.
fn middle((l, t, r, b): (i32, i32, i32, i32)) -> (i32, i32) {
    (l + (r - l) / 2, t + (b - t) / 2)
}

fn contains(rect: (i32, i32, i32, i32), point: (i32, i32)) -> bool {
    let (left, top, right, bottom) = rect;
    (left..right).contains(&point.0) && (top..bottom).contains(&point.1)
}

/// Where to click instead of `point`, or `None` to keep it (see the module).
pub fn choose(point: (i32, i32), label: &str, radius: i32, around: &Around) -> Option<(i32, i32)> {
    let at_point = around.at_point.as_ref()?;
    let window = at_point.top.as_ref()?;
    if names_match(&at_point.name, label) {
        return None;
    }
    let reach = i64::from(radius) * 2;
    let mut ids: Vec<&Vec<i32>> = Vec::new();
    let mut found = None;
    for seen in &around.matching {
        let (l, t, r, b) = seen.rect;
        let usable = r > l
            && b > t
            && seen.top.as_ref() == Some(window)
            && names_match(&seen.name, label)
            && !ids.contains(&&seen.id);
        if !usable {
            continue;
        }
        ids.push(&seen.id);
        let (mx, my) = middle(seen.rect);
        let (dx, dy) = (i64::from(mx - point.0), i64::from(my - point.1));
        if dx * dx + dy * dy > reach * reach {
            continue;
        }
        if found.is_some() {
            // Two elements of that name: no guessing.
            return None;
        }
        found = Some(seen);
    }
    let seen = found?;
    if contains(seen.rect, point) {
        return None;
    }
    Some(middle(seen.rect))
}

/// For a click with a label: the desktop pixel to click instead of the
/// mapped point, or `None` to click the point.
pub fn aim(step: &Step, geometry: &Geometry, elements: &impl Elements) -> Option<(i32, i32)> {
    let Step::Click { x, y, label: Some(label), .. } = step else { return None };
    let point = geometry.screen_point(*x, *y);
    let (sx, sy) = geometry.scale();
    // Small and positive by construction.
    #[allow(clippy::cast_possible_truncation)]
    let radius = (SNAP_RADIUS_FRAME_PX * sx.max(sy)).round().clamp(1.0, 2000.0) as i32;
    let around = elements.around(point, radius, label)?;
    let target = choose(point, label, radius, &around)?;
    log::info!(
        "nibdive: a click moved to the element its label names, by ({}, {}) px",
        target.0 - point.0,
        target.1 - point.1
    );
    Some(target)
}

/// The real lookup through UI Automation (Windows only; elsewhere unknown).
pub struct Uia;

impl Elements for Uia {
    fn around(&self, point: (i32, i32), radius: i32, label: &str) -> Option<Around> {
        #[cfg(windows)]
        {
            use std::sync::atomic::AtomicBool;
            static BUSY: AtomicBool = AtomicBool::new(false);
            let label = label.to_owned();
            super::pane::run_bounded(&BUSY, LOOKUP_LIMIT, move || look(point, radius, &label))
        }
        #[cfg(not(windows))]
        {
            let _ = (point, radius, label);
            None
        }
    }
}

/// Samples a grid of points around `point` on the calling thread, which
/// must be a fresh one (`UIAutomation::new` joins it to the multithreaded
/// COM apartment). Only name, rectangle and ids are read; nothing is
/// clicked or typed through UI Automation.
#[cfg(windows)]
fn look(point: (i32, i32), radius: i32, label: &str) -> Option<Around> {
    use uiautomation::types::Point;
    use uiautomation::{UIAutomation, UIElement};

    let automation = UIAutomation::new().ok()?;
    let walker = automation.get_control_view_walker().ok()?;
    let root = automation.get_root_element().ok()?;
    let top_of = |element: &UIElement| -> Option<Vec<i32>> {
        let mut current = element.clone();
        for _ in 0..MAX_DEPTH {
            let parent = walker.get_parent(&current).ok()?;
            if automation.compare_elements(&parent, &root).unwrap_or(false) {
                return current.get_runtime_id().ok();
            }
            current = parent;
        }
        None
    };
    let seen_of = |element: &UIElement, with_top: bool| -> Option<Seen> {
        let rect = element.get_bounding_rectangle().ok()?;
        Some(Seen {
            id: element.get_runtime_id().ok()?,
            name: element.get_name().unwrap_or_default(),
            rect: (rect.get_left(), rect.get_top(), rect.get_right(), rect.get_bottom()),
            top: if with_top { top_of(element) } else { None },
        })
    };

    let at = automation.element_from_point(Point::new(point.0, point.1)).ok()?;
    let at_point = seen_of(&at, true)?;
    let mut ids = vec![at_point.id.clone()];
    let mut matching = Vec::new();
    let step = (radius / GRID).max(1);
    for gy in -GRID..=GRID {
        for gx in -GRID..=GRID {
            let sample = (point.0 + gx * step, point.1 + gy * step);
            let Ok(element) = automation.element_from_point(Point::new(sample.0, sample.1)) else {
                continue;
            };
            let Ok(id) = element.get_runtime_id() else { continue };
            if ids.contains(&id) {
                continue;
            }
            ids.push(id);
            let name = element.get_name().unwrap_or_default();
            if names_match(&name, label) {
                if let Some(seen) = seen_of(&element, true) {
                    matching.push(seen);
                }
            }
        }
    }
    Some(Around { at_point: Some(at_point), matching })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::screen_agent::actions::Button;

    const WINDOW: &[i32] = &[42, 1];

    fn seen(id: i32, name: &str, rect: (i32, i32, i32, i32)) -> Seen {
        Seen { id: vec![id], name: name.into(), rect, top: Some(WINDOW.to_vec()) }
    }

    /// A taskbar: three buttons of 66 px at y 2100..2160, the point on the first.
    fn taskbar(matching: Vec<Seen>) -> Around {
        Around { at_point: Some(seen(1, "Google Chrome", (1000, 2100, 1066, 2160))), matching }
    }

    struct Fake(Option<Around>);

    impl Elements for Fake {
        fn around(&self, _: (i32, i32), _: i32, _: &str) -> Option<Around> {
            self.0.clone()
        }
    }

    #[test]
    fn names_carry_the_label_as_whole_words() {
        assert!(names_match("Datei-Explorer – 1 ausgeführtes Fenster", "Explorer"));
        assert!(names_match("Datei-Explorer", "datei-explorer"));
        assert!(names_match("„Speichern“ (Strg+S)", "Speichern"));
        assert!(!names_match("Explorers", "Explorer"));
        assert!(!names_match("Outlook", "Explorer"));
        assert!(!names_match("A", "A"), "too short to tell anything apart");
        assert!(!names_match("Explorer", " – "));
    }

    #[test]
    fn a_click_next_to_its_target_moves_onto_it() {
        let around = taskbar(vec![seen(2, "Datei-Explorer", (1066, 2100, 1132, 2160))]);
        assert_eq!(choose((1040, 2130), "Explorer", 72, &around), Some((1099, 2130)));
    }

    #[test]
    fn a_click_already_on_its_target_stays() {
        let around = Around {
            at_point: Some(seen(2, "Datei-Explorer", (1066, 2100, 1132, 2160))),
            matching: vec![seen(2, "Datei-Explorer", (1066, 2100, 1132, 2160))],
        };
        assert_eq!(choose((1070, 2130), "Explorer", 72, &around), None);
    }

    #[test]
    fn no_match_or_two_matches_keep_the_point() {
        assert_eq!(choose((1040, 2130), "Explorer", 72, &taskbar(vec![])), None);
        let two = taskbar(vec![
            seen(2, "Explorer", (1066, 2100, 1132, 2160)),
            seen(3, "Explorer", (934, 2100, 1000, 2160)),
        ]);
        assert_eq!(choose((1040, 2130), "Explorer", 72, &two), None);
        // One element seen at several points is still one.
        let once = taskbar(vec![
            seen(2, "Explorer", (1066, 2100, 1132, 2160)),
            seen(2, "Explorer", (1066, 2100, 1132, 2160)),
        ]);
        assert_eq!(choose((1040, 2130), "Explorer", 72, &once), Some((1099, 2130)));
    }

    #[test]
    fn never_into_another_window_or_an_unknown_one() {
        let mut other = seen(2, "Explorer", (1066, 2100, 1132, 2160));
        other.top = Some(vec![7]);
        assert_eq!(choose((1040, 2130), "Explorer", 72, &taskbar(vec![other.clone()])), None);
        other.top = None;
        assert_eq!(choose((1040, 2130), "Explorer", 72, &taskbar(vec![other])), None);
        let mut unknown = taskbar(vec![seen(2, "Explorer", (1066, 2100, 1132, 2160))]);
        if let Some(at) = unknown.at_point.as_mut() {
            at.top = None;
        }
        assert_eq!(choose((1040, 2130), "Explorer", 72, &unknown), None);
    }

    #[test]
    fn a_far_or_empty_element_is_not_a_target() {
        let far = taskbar(vec![seen(2, "Explorer", (1400, 2100, 1466, 2160))]);
        assert_eq!(choose((1040, 2130), "Explorer", 72, &far), None);
        let empty = taskbar(vec![seen(2, "Explorer", (1066, 2100, 1066, 2160))]);
        assert_eq!(choose((1040, 2130), "Explorer", 72, &empty), None);
    }

    #[test]
    fn only_a_labelled_click_is_aimed_and_an_unknown_lookup_keeps_the_point() {
        let geometry = Geometry {
            frame_width: 1280,
            frame_height: 720,
            physical_width: 3840,
            physical_height: 2160,
            origin_x: 0,
            origin_y: 0,
        };
        let around = Fake(Some(taskbar(vec![seen(2, "Datei-Explorer", (1066, 2100, 1132, 2160))])));
        // Frame (346, 710) is desktop (1039, 2131), on the Chrome button.
        let click = |label: Option<&str>| Step::Click {
            x: 346,
            y: 710,
            button: Button::Left,
            count: 1,
            label: label.map(str::to_owned),
        };
        assert_eq!(aim(&click(Some("Explorer")), &geometry, &around), Some((1099, 2130)));
        assert_eq!(aim(&click(None), &geometry, &around), None);
        assert_eq!(aim(&click(Some("Explorer")), &geometry, &Fake(None)), None);
        assert_eq!(aim(&Step::Move { x: 346, y: 710 }, &geometry, &around), None);
    }
}
