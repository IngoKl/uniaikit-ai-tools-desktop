//! Whether the window in front runs at a higher integrity level than this app.
//!
//! Windows' UIPI drops synthetic input sent from a lower-integrity process
//! into a higher one, without an error the sender can rely on. This module
//! reads, ahead of that, the integrity level of the foreground window's
//! process and ours, so dictation can keep the text on the clipboard and say
//! why instead of sending keystrokes that are swallowed.
//!
//! Read only: the foreground window's process id, then the integrity level
//! of that process's token (`OpenProcess` with
//! `PROCESS_QUERY_LIMITED_INFORMATION`, `OpenProcessToken` with
//! `TOKEN_QUERY`, `GetTokenInformation`). Nothing is written to another
//! process, and nothing is stored or sent. The answer is a three-way
//! [`Elevation`]: when the process cannot be opened (which itself often means
//! it is elevated or protected) the answer is [`Elevation::Unknown`], and
//! the caller keeps its old behavior (try the input, rely on its refusal)
//! instead of guessing.
//!
//! The query sits behind [`Probe`] so the decision ([`compare`]) is tested
//! without real windows. Other hosts have no real probe and always answer
//! unknown.

/// The foreground window's process compared with this app.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Elevation {
    /// The window in front runs at a higher integrity level than this app:
    /// input sent from here would be dropped (UIPI).
    Higher,
    /// The same level or a lower one: input goes through.
    NotHigher,
    /// Could not be read: neither claimed nor ruled out.
    Unknown,
}

/// A Windows integrity level as the token's integrity RID
/// (`SECURITY_MANDATORY_*_RID`: medium is `0x2000`, high `0x3000`, system
/// `0x4000`); only the order matters.
pub type IntegrityLevel = u32;

/// Where the integrity levels come from.
pub trait Probe {
    /// The integrity level of this app's own process.
    fn own(&self) -> Option<IntegrityLevel>;
    /// The integrity level of the process that owns the window in front.
    fn foreground(&self) -> Option<IntegrityLevel>;
    /// The integrity level of the process that owns the window under the
    /// desktop pixel `point` (where a click or the wheel lands). Unknown by
    /// default.
    fn at(&self, _point: (i32, i32)) -> Option<IntegrityLevel> {
        None
    }
}

/// Decides from two levels; `None` on either side is unknown.
pub fn compare(own: Option<IntegrityLevel>, foreground: Option<IntegrityLevel>) -> Elevation {
    match (own, foreground) {
        (Some(own), Some(foreground)) if foreground > own => Elevation::Higher,
        (Some(_), Some(_)) => Elevation::NotHigher,
        _ => Elevation::Unknown,
    }
}

/// Whether the window in front runs at a higher level than this app.
pub fn foreground_vs_us(probe: &impl Probe) -> Elevation {
    compare(probe.own(), probe.foreground())
}

/// Whether the window under the desktop pixel `point` runs at a higher level
/// than this app.
pub fn point_vs_us(probe: &impl Probe, point: (i32, i32)) -> Elevation {
    compare(probe.own(), probe.at(point))
}

/// The real query (Windows only; elsewhere always unknown).
pub struct System;

impl Probe for System {
    fn own(&self) -> Option<IntegrityLevel> {
        #[cfg(windows)]
        {
            windows_impl::level_of(&winsafe::HPROCESS::GetCurrentProcess())
        }
        #[cfg(not(windows))]
        {
            None
        }
    }

    fn foreground(&self) -> Option<IntegrityLevel> {
        #[cfg(windows)]
        {
            windows_impl::foreground_level()
        }
        #[cfg(not(windows))]
        {
            None
        }
    }

    fn at(&self, point: (i32, i32)) -> Option<IntegrityLevel> {
        #[cfg(windows)]
        {
            windows_impl::level_at(point)
        }
        #[cfg(not(windows))]
        {
            let _ = point;
            None
        }
    }
}

#[cfg(windows)]
mod windows_impl {
    use super::IntegrityLevel;
    use winsafe::co::RID;
    use winsafe::{co, HPROCESS, HWND};

    /// The level of the process behind the window in front; `None` when
    /// there is none or the process cannot be opened for this query.
    pub fn foreground_level() -> Option<IntegrityLevel> {
        level_of_window(&HWND::GetForegroundWindow()?)
    }

    /// The level of the process behind the window under `point`.
    pub fn level_at(point: (i32, i32)) -> Option<IntegrityLevel> {
        level_of_window(&HWND::WindowFromPoint(winsafe::POINT { x: point.0, y: point.1 })?)
    }

    fn level_of_window(hwnd: &HWND) -> Option<IntegrityLevel> {
        let (_thread, pid) = hwnd.GetWindowThreadProcessId();
        if pid == 0 {
            return None;
        }
        let process =
            HPROCESS::OpenProcess(co::PROCESS::QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        level_of(&process)
    }

    /// The integrity RID of `process`'s token: the last sub-authority of the
    /// token's mandatory-label SID.
    pub fn level_of(process: &HPROCESS) -> Option<IntegrityLevel> {
        let token = process.OpenProcessToken(co::TOKEN::QUERY).ok()?;
        let info = token.GetTokenInformation(co::TOKEN_INFORMATION_CLASS::IntegrityLevel).ok()?;
        let winsafe::TokenInfo::IntegrityLevel(label) = info else { return None };
        let sid = label.Label.Sid()?;
        sid.SubAuthority().last().map(RID::raw)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MEDIUM: IntegrityLevel = 0x2000;
    const HIGH: IntegrityLevel = 0x3000;
    const SYSTEM: IntegrityLevel = 0x4000;
    const LOW: IntegrityLevel = 0x1000;

    struct Fake(Option<IntegrityLevel>, Option<IntegrityLevel>);

    impl Probe for Fake {
        fn own(&self) -> Option<IntegrityLevel> {
            self.0
        }
        fn foreground(&self) -> Option<IntegrityLevel> {
            self.1
        }
    }

    #[test]
    fn a_higher_window_is_elevated() {
        assert_eq!(foreground_vs_us(&Fake(Some(MEDIUM), Some(HIGH))), Elevation::Higher);
        assert_eq!(foreground_vs_us(&Fake(Some(MEDIUM), Some(SYSTEM))), Elevation::Higher);
        assert_eq!(foreground_vs_us(&Fake(Some(LOW), Some(MEDIUM))), Elevation::Higher);
    }

    #[test]
    fn the_same_or_a_lower_window_is_not() {
        assert_eq!(foreground_vs_us(&Fake(Some(MEDIUM), Some(MEDIUM))), Elevation::NotHigher);
        assert_eq!(foreground_vs_us(&Fake(Some(HIGH), Some(HIGH))), Elevation::NotHigher);
        assert_eq!(foreground_vs_us(&Fake(Some(HIGH), Some(MEDIUM))), Elevation::NotHigher);
    }

    #[test]
    fn a_point_is_compared_through_the_probes_window_there() {
        struct At(Option<IntegrityLevel>);
        impl Probe for At {
            fn own(&self) -> Option<IntegrityLevel> {
                Some(MEDIUM)
            }
            fn foreground(&self) -> Option<IntegrityLevel> {
                None
            }
            fn at(&self, _point: (i32, i32)) -> Option<IntegrityLevel> {
                self.0
            }
        }
        assert_eq!(point_vs_us(&At(Some(HIGH)), (1, 2)), Elevation::Higher);
        assert_eq!(point_vs_us(&At(Some(MEDIUM)), (1, 2)), Elevation::NotHigher);
        assert_eq!(point_vs_us(&At(None), (1, 2)), Elevation::Unknown);
    }

    #[test]
    fn what_cannot_be_read_is_unknown() {
        assert_eq!(foreground_vs_us(&Fake(Some(MEDIUM), None)), Elevation::Unknown);
        assert_eq!(foreground_vs_us(&Fake(None, Some(HIGH))), Elevation::Unknown);
        assert_eq!(foreground_vs_us(&Fake(None, None)), Elevation::Unknown);
    }

    #[cfg(windows)]
    #[test]
    fn our_own_level_can_be_read() {
        let level = System.own();
        assert!(level.is_some_and(|l| l >= LOW), "got {level:?}");
    }
}
