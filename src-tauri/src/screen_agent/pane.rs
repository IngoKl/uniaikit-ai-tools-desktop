//! Telling a web pane from the document it sits in.
//!
//! `guard::foreground_app()` names only the top-level program. Office hosts
//! web content inside its own window (task-pane add-ins, the Copilot pane),
//! so with `powerpnt.exe` in front the keyboard focus may be in a web page,
//! not in the slide. For the platform's `expect_app` check and for the
//! `app` of a result such a pane counts as another program, [`PANE_APP`], the
//! way a non-editor program does: a batch that typed there on the strength of
//! the editor is refused with `app_changed`.
//!
//! How: UI Automation names the element that has the focus. Its chain of
//! parents up to the top-level window is read ([`Link`]: class name and
//! framework id of each). It is a pane when some element below the
//! top-level window is web content (a Chromium or WebView2 render widget,
//! Internet Explorer's `Internet Explorer_Server`) and the top-level window
//! itself is not (a browser or an Electron editor is its own program, not a
//! pane in another).
//!
//! UI Automation is a best effort and never decides alone against the
//! person: when the lookup fails, takes longer than [`LOOKUP_LIMIT`], the
//! chain is too deep or the host is not Windows, the answer is the plain
//! foreground program, as before. The lookup runs on its own short-lived
//! thread (UI Automation wants its own COM apartment, and a hung program
//! must not hang a batch); while an earlier lookup is still stuck, new ones
//! are skipped instead of piling up threads. The decision is pure and the
//! lookup sits behind [`FocusChain`], so both are tested with a fake.
//!
//! Reading the focus makes Chromium switch its accessibility tree on for
//! that pane (slightly slower while it is on); nothing is clicked or typed
//! through UI Automation, and no element text or name is read here (`aim.rs`
//! reads the names right around a labelled click, in memory only).

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::time::Duration;

/// What a result's `app` (and the `expect_app` comparison) says while the
/// focus is in a web pane inside another program. Fits `guard::app_name`.
pub const PANE_APP: &str = "web-pane";

/// How long a UI Automation lookup may take before it counts as unknown.
pub const LOOKUP_LIMIT: Duration = Duration::from_millis(300);

/// How many parents are followed; a deeper chain is unknown, not a pane.
#[cfg(windows)]
const MAX_DEPTH: usize = 256;

/// One element of the focus chain.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Link {
    /// The element's window class (`Chrome_RenderWidgetHostHWND`), if any.
    pub class_name: String,
    /// The UI framework that draws it (`Chrome`, `Win32`), if it says.
    pub framework_id: String,
}

/// The focus chain, the focused element first and the top-level window
/// last; `None` when it could not be read in time.
pub trait FocusChain {
    fn focus_chain(&self) -> Option<Vec<Link>>;
}

/// Whether an element is web content (or the window of a web view).
fn is_web(link: &Link) -> bool {
    let framework = link.framework_id.trim().to_ascii_lowercase();
    let class = link.class_name.trim().to_ascii_lowercase();
    matches!(framework.as_str(), "chrome" | "internetexplorer")
        || class.starts_with("chrome_")
        || class == "internet explorer_server"
}

/// Whether the focus is in web content that sits inside a window which is
/// not itself web: the top-level window is the last link.
pub fn in_web_pane(chain: &[Link]) -> bool {
    match chain.split_last() {
        Some((top, below)) => !is_web(top) && below.iter().any(is_web),
        None => false,
    }
}

/// The foreground program, or [`PANE_APP`] when the focus is in a web pane
/// inside it. An unknown focus leaves the program as it is.
pub fn refine_app(app: Option<String>, focus: &impl FocusChain) -> Option<String> {
    let app = app?;
    match focus.focus_chain() {
        Some(chain) if in_web_pane(&chain) => Some(PANE_APP.to_owned()),
        _ => Some(app),
    }
}

/// Runs `work` on its own thread and waits at most `limit` for the answer.
/// `busy` is set while a worker lives: a call that finds it set returns
/// `None` at once, so a stuck lookup costs one thread, not one per call.
/// The thread is not killed on a timeout; it ends when `work` does.
pub(super) fn run_bounded<T: Send + 'static>(
    busy: &'static AtomicBool,
    limit: Duration,
    work: impl FnOnce() -> Option<T> + Send + 'static,
) -> Option<T> {
    if busy.swap(true, Ordering::SeqCst) {
        return None;
    }
    let (sender, receiver) = mpsc::channel();
    let spawned = std::thread::Builder::new().name("screen-agent-uia".into()).spawn(move || {
        let answer = work();
        busy.store(false, Ordering::SeqCst);
        // The caller may have given up; nobody listening is fine.
        let _ = sender.send(answer);
    });
    if spawned.is_err() {
        busy.store(false, Ordering::SeqCst);
        return None;
    }
    receiver.recv_timeout(limit).ok().flatten()
}

/// The real UI Automation lookup (Windows only; elsewhere always unknown).
pub struct Uia;

impl FocusChain for Uia {
    fn focus_chain(&self) -> Option<Vec<Link>> {
        #[cfg(windows)]
        {
            static BUSY: AtomicBool = AtomicBool::new(false);
            run_bounded(&BUSY, LOOKUP_LIMIT, read_chain)
        }
        #[cfg(not(windows))]
        {
            None
        }
    }
}

/// Reads the chain on the calling thread, which must be a fresh one:
/// `UIAutomation::new` joins the thread to the multithreaded COM apartment.
#[cfg(windows)]
fn read_chain() -> Option<Vec<Link>> {
    use uiautomation::UIAutomation;

    let automation = UIAutomation::new().ok()?;
    let walker = automation.get_raw_view_walker().ok()?;
    let mut element = automation.get_focused_element().ok()?;
    let mut chain = Vec::new();
    for _ in 0..MAX_DEPTH {
        chain.push(Link {
            class_name: element.get_classname().unwrap_or_default(),
            framework_id: element.get_framework_id().unwrap_or_default(),
        });
        if let Ok(parent) = walker.get_parent(&element) {
            element = parent;
            continue;
        }
        // The top of the tree is the desktop, which is not a window of the
        // program: leave it out.
        let root = automation.get_root_element().ok()?;
        if automation.compare_elements(&element, &root).unwrap_or(false) {
            chain.pop();
        }
        return Some(chain);
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn link(class_name: &str, framework_id: &str) -> Link {
        Link { class_name: class_name.into(), framework_id: framework_id.into() }
    }

    fn office_window() -> Link {
        link("PPTFrameClass", "Win32")
    }

    struct Fake(Option<Vec<Link>>);

    impl FocusChain for Fake {
        fn focus_chain(&self) -> Option<Vec<Link>> {
            self.0.clone()
        }
    }

    #[test]
    fn a_web_page_inside_an_office_window_is_a_pane() {
        let chain = vec![
            link("", "Chrome"),
            link("Chrome_RenderWidgetHostHWND", "Chrome"),
            link("Chrome_WidgetWin_0", "Chrome"),
            link("NetUIHWND", "Win32"),
            office_window(),
        ];
        assert!(in_web_pane(&chain));
    }

    #[test]
    fn the_older_ie_based_add_in_pane_is_a_pane() {
        let chain = vec![link("Internet Explorer_Server", "InternetExplorer"), office_window()];
        assert!(in_web_pane(&chain));
    }

    #[test]
    fn the_slide_itself_is_not_a_pane() {
        let chain = vec![link("mdiClass", "Win32"), link("MDIClient", "Win32"), office_window()];
        assert!(!in_web_pane(&chain));
    }

    #[test]
    fn a_browser_or_electron_window_is_its_own_program_not_a_pane() {
        let chain = vec![
            link("", "Chrome"),
            link("Chrome_RenderWidgetHostHWND", "Chrome"),
            link("Chrome_WidgetWin_1", "Win32"),
        ];
        assert!(!in_web_pane(&chain));
    }

    #[test]
    fn the_focus_on_the_window_itself_or_an_empty_chain_is_not_a_pane() {
        assert!(!in_web_pane(&[office_window()]));
        assert!(!in_web_pane(&[]));
    }

    #[test]
    fn matching_ignores_case_and_blanks() {
        let chain = vec![link(" chrome_renderwidgethosthwnd ", ""), office_window()];
        assert!(in_web_pane(&chain));
        let chain = vec![link("", " CHROME "), office_window()];
        assert!(in_web_pane(&chain));
    }

    #[test]
    fn a_pane_is_reported_as_another_program() {
        let chain = vec![link("Chrome_RenderWidgetHostHWND", "Chrome"), office_window()];
        let app = refine_app(Some("powerpnt.exe".into()), &Fake(Some(chain)));
        assert_eq!(app.as_deref(), Some(PANE_APP));
    }

    #[test]
    fn the_document_keeps_its_program() {
        let chain = vec![link("mdiClass", "Win32"), office_window()];
        let app = refine_app(Some("powerpnt.exe".into()), &Fake(Some(chain)));
        assert_eq!(app.as_deref(), Some("powerpnt.exe"));
    }

    #[test]
    fn an_unknown_focus_falls_back_to_the_foreground_program() {
        let app = refine_app(Some("powerpnt.exe".into()), &Fake(None));
        assert_eq!(app.as_deref(), Some("powerpnt.exe"));
    }

    #[test]
    fn no_foreground_program_stays_unknown_and_asks_nothing() {
        struct Panics;
        impl FocusChain for Panics {
            fn focus_chain(&self) -> Option<Vec<Link>> {
                panic!("must not be asked");
            }
        }
        assert_eq!(refine_app(None, &Panics), None);
    }

    #[test]
    fn the_pane_name_is_a_valid_app_name() {
        assert_eq!(super::super::guard::app_name(PANE_APP).as_deref(), Some(PANE_APP));
    }

    #[test]
    fn a_lookup_that_answers_in_time_is_used() {
        static BUSY: AtomicBool = AtomicBool::new(false);
        let answer = run_bounded(&BUSY, Duration::from_secs(5), || Some(7));
        assert_eq!(answer, Some(7));
        // Cleared after the worker finished; the flag is not left set.
        assert!(!BUSY.load(Ordering::SeqCst) || wait_until_clear(&BUSY));
    }

    #[test]
    fn a_slow_lookup_times_out_and_the_next_one_is_skipped_while_it_lives() {
        static BUSY: AtomicBool = AtomicBool::new(false);
        let (release, hold) = mpsc::channel::<()>();
        let started = std::time::Instant::now();
        let answer = run_bounded(&BUSY, Duration::from_millis(30), move || {
            let _ = hold.recv_timeout(Duration::from_secs(10));
            Some(1)
        });
        assert_eq!(answer, None);
        assert!(started.elapsed() < Duration::from_secs(5));
        // The stuck worker is still alive: a second lookup does not start.
        assert_eq!(run_bounded(&BUSY, Duration::from_secs(1), || Some(2)), None);
        // Once it ends, lookups work again.
        drop(release);
        assert!(wait_until_clear(&BUSY));
        assert_eq!(run_bounded(&BUSY, Duration::from_secs(5), || Some(3)), Some(3));
    }

    /// Needs an interactive desktop: `cargo test live_lookup -- --ignored`.
    #[cfg(windows)]
    #[test]
    #[ignore = "needs an interactive desktop session"]
    fn live_lookup_reads_the_real_focus_chain() {
        let started = std::time::Instant::now();
        let chain = Uia.focus_chain();
        assert!(started.elapsed() < LOOKUP_LIMIT + Duration::from_millis(200), "{chain:?}");
        assert!(chain.is_some(), "no chain read");
    }

    fn wait_until_clear(busy: &AtomicBool) -> bool {
        for _ in 0..200 {
            if !busy.load(Ordering::SeqCst) {
                return true;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        false
    }
}
