//! One `screen_act` call, from the web view's hand-off to the platform's
//! answer (the sibling of `folders/execute.rs`).
//!
//! The request comes from the web view, so nothing in it is trusted:
//!
//! 1. Run and call ids must be plain tokens, or nothing runs and nothing is
//!    posted (`bad_arguments`).
//! 2. The tool must be `screen_act` and the grant `screen` (`unknown_tool`);
//!    when the platform asked for a confirmation (`confirm`), the web view
//!    must say the person agreed (`confirmed: true`), else `not_confirmed`.
//! 3. The arguments are validated against the last frame the platform got
//!    (`actions.rs`). A batch with a risky key combo (`keys::risky`) runs
//!    only with `confirmed: true`, whatever `confirm` says ([`confirm_gate`]):
//!    the platform asks for those, so a request without the yes comes from
//!    a buggy or misled pill. This is a backstop; the platform's gate is
//!    the authority (docs/architecture.md#security-notes).
//! 4. On a blocking thread, a batch the person just confirmed first waits
//!    until their hands are off the mouse and keyboard
//!    ([`guard::UserWatch::wait_for_rest`]): answering in the pill is no
//!    takeover. It runs only while the window that was in front at the last
//!    answer still is ([`window_check`]): the yes was for what the model saw.
//!    Otherwise, or when the window is unknown, nothing runs and the answer is
//!    `app_changed`. Then [`run_batch`]: a sensitive foreground window
//!    ends the call before anything is captured, and is looked for again
//!    between actions and once more on the settled frame before it is
//!    encoded; each action runs between two guard checks (stop, Esc Esc,
//!    takeover); ink steps (`point`, `box`, `arrow`, `note`, `say`, `clear`)
//!    go to the ink state instead of the keyboard and mouse, check only the
//!    stop flag and need no confirmation (`ink.rs`); the screen then settles
//!    and the change gate decides whether a JPEG is made. A takeover or a
//!    stop removes all ink.
//! 5. The answer, success or refusal, is posted to the platform with the
//!    folders' multipart code (`image/jpeg` for the frame). The new frame
//!    counts as sent only once that post succeeded. A successful result
//!    holds `done`, `changed`, `frame` (when a frame goes along) and `app`:
//!    the foreground window's executable (`powerpnt.exe`) after the screen
//!    settled, when known ([`guard::foreground_app`]), so the platform knows
//!    which program a long task is in; `timing`: the call's milliseconds on
//!    the PC (capture, act, settle); and with a new frame `elements`: the
//!    named controls in it ([`controls`]).
//!
//! With `expect_app` in the arguments (the platform sends it with a batch
//! that starts in a document editor and types or presses keys there, since
//! it judges that typing as editing), the foreground program must
//! still be that one at the batch's start, before every `key` and `type`
//! up to the batch's first click and before every `drag` ([`app_checks`]);
//! otherwise nothing more runs and the answer is `app_changed`, posted like every refusal. An
//! unknown foreground is a mismatch. A web pane inside the editor (an add-in,
//! Copilot) does not count as the editor either: [`pane::refine_app`] names
//! it `web-pane`, in this check and in the result's `app`.
//!
//! The web view gets only `{ok, code}`: never a frame, never its bytes.

use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use std::time::Duration;

use serde::Deserialize;
use serde_json::{json, Map, Value};
use url::Url;

use super::actions::{ScreenArgs, Step};
use super::aim;
use super::capture::{self, encode_jpeg};
use super::change::{self, differs, Captured, Clock, RealClock, Sent};
use super::controls::{self, Controls, FrameControl};
use super::guard::{self, Front, UserWatch};
use super::ink::{InkOp, InkTarget};
use super::input::{self, Driver, Pointer, PAUSE_BETWEEN};
use super::keys;
use super::mapping::Geometry;
use super::pane;
use super::pill::{self, Cover};
use super::ScreenAgent;
use crate::error::{AppError, AppResult};
use crate::folders::tools::ToolOutput;
use crate::folders::upload::{self, Answer};
use crate::folders::{LocalToolOutcome, ToolCode, ToolError};
use crate::http::Authorized;

/// The only tool and grant of Nibdive.
pub const TOOL: &str = "screen_act";
pub const GRANT: &str = "screen";
const FRAME_NAME: &str = "screen.jpg";
const FRAME_TYPE: &str = "image/jpeg";

/// One `tool_request` event of `screen_act` as the web view hands it on.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenRequest {
    pub run_id: String,
    pub call_id: String,
    pub tool: String,
    pub grant: String,
    #[serde(default)]
    pub args: Map<String, Value>,
    /// The event's `confirm` (`"always"` or empty).
    #[serde(default)]
    pub confirm: Option<String>,
    /// The person's yes to the confirmation, from the pill.
    #[serde(default)]
    pub confirmed: bool,
}

/// What a batch produced.
struct Reply {
    done: usize,
    changed: bool,
    frame_size: Option<(u32, u32)>,
    jpeg: Option<Vec<u8>>,
    sent: Option<Sent>,
    /// The foreground window's executable after the screen settled.
    app: Option<String>,
    /// The window in front after the screen settled.
    front: Option<Front>,
    /// Where the call's time went on this PC.
    timing: Timing,
    /// The named controls in the frame (`controls.rs`); only with a frame.
    controls: Vec<FrameControl>,
}

/// The milliseconds of one call on the PC, sent as `result.timing`: taking
/// the frame (with its JPEG and its controls), running the actions, waiting
/// for the screen to settle. No content, only time.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct Timing {
    capture: Duration,
    act: Duration,
    settle: Duration,
}

impl Timing {
    fn json(self) -> Value {
        let ms = |d: Duration| u64::try_from(d.as_millis()).unwrap_or(u64::MAX).min(600_000);
        json!({
            "capture_ms": ms(self.capture),
            "act_ms": ms(self.act),
            "settle_ms": ms(self.settle),
        })
    }
}

/// The window the model knew when it asked for a confirmation; `None` when
/// that is unknown.
#[derive(Clone, Debug)]
struct Asked(Option<Front>);

/// What [`run_batch`] needs from the PC; the real one is [`Live`].
trait Machine {
    /// Whether a sensitive window is in front.
    fn sensitive(&self) -> bool;
    /// The foreground window's executable (`guard::foreground_app`), if known.
    fn foreground_app(&self) -> Option<String>;
    /// The window in front (`guard::front_window`), if known.
    fn front_window(&self) -> Option<Front>;
    /// For a batch the person confirmed: the window the model knew when it
    /// asked (empty when that is unknown).
    fn confirmed_on(&self) -> Option<Asked>;
    fn capture(&mut self) -> Result<Captured, ToolError>;
    /// `Err` when the person stopped the agent or took over.
    fn check_user(&mut self) -> Result<(), ToolError>;
    /// `Err(stopped)` when the person pressed Stopp or Esc Esc (ink steps
    /// look only at this: moving the mouse to follow a pointer is no takeover).
    fn check_stop(&mut self) -> Result<(), ToolError>;
    /// Applies an ink step (`Mark`, `Say`, `Clear`) for `geometry`, the last frame.
    fn ink(&mut self, step: &Step, geometry: &Geometry);
    fn perform(&mut self, step: &Step, geometry: &Geometry) -> Result<(), ToolError>;
    fn release_all(&mut self);
    /// The named controls in front, in pixels of the frame of `geometry`.
    fn controls(&self, geometry: &Geometry) -> Vec<FrameControl>;
}

/// Runs `steps`, then looks at the screen. Always lets go of held keys when
/// it fails.
fn run_batch(
    machine: &mut impl Machine,
    clock: &mut impl Clock,
    steps: &[Step],
    quality: u8,
    last: Option<&Sent>,
    expect_app: Option<&str>,
) -> Result<Reply, ToolError> {
    let result = batch(machine, clock, steps, quality, last, expect_app);
    if result.is_err() {
        machine.release_all();
    }
    result
}

fn batch(
    machine: &mut impl Machine,
    clock: &mut impl Clock,
    steps: &[Step],
    quality: u8,
    last: Option<&Sent>,
    expect_app: Option<&str>,
) -> Result<Reply, ToolError> {
    sensitive_check(machine)?;
    window_check(machine, steps)?;
    let check_expected = |machine: &mut _| match expect_app {
        Some(expected) => app_check(machine, expected),
        None => Ok(()),
    };
    check_expected(machine)?;
    let checks = app_checks(steps);
    let mut done = 0;
    let started = clock.elapsed();
    if let Some(geometry) = last.map(|sent| sent.geometry).filter(|_| !steps.is_empty()) {
        for (step, check_app) in steps.iter().zip(checks) {
            if step.is_ink() {
                machine.check_stop()?;
                machine.ink(step, &geometry);
                done += 1;
                continue;
            }
            guard_hands(machine)?;
            if check_app {
                check_expected(machine)?;
            }
            match step {
                Step::Wait(ms) => {
                    let reference = machine.capture()?.fingerprint;
                    let mut look = || look_unless_stopped(machine);
                    change::wait_for_change(
                        &reference,
                        Duration::from_millis(u64::from(*ms)),
                        &mut look,
                        clock,
                    )?;
                }
                other => machine.perform(other, &geometry)?,
            }
            done += 1;
            guard_hands(machine)?;
            clock.sleep(PAUSE_BETWEEN);
        }
    }
    let acted = clock.elapsed();
    sensitive_check(machine)?;
    let frame = if steps.is_empty() {
        machine.capture()?
    } else {
        let mut look = || look_unless_stopped(machine);
        change::settle(&mut look, clock)?
    };
    let settled = clock.elapsed();
    let looked = settled.saturating_sub(acted);
    let mut timing = Timing {
        act: acted.saturating_sub(started),
        settle: if steps.is_empty() { Duration::ZERO } else { looked },
        capture: if steps.is_empty() { looked } else { Duration::ZERO },
    };
    // A password manager may have come up while the screen settled: this
    // frame must not leave the PC.
    sensitive_check(machine)?;
    // Stopped meanwhile: the frame stays here.
    machine.check_stop()?;
    let app = machine.foreground_app();
    let front = machine.front_window();
    let changed = last.is_none_or(|sent| differs(&sent.fingerprint, &frame.fingerprint));
    if !changed {
        return Ok(Reply {
            done,
            changed,
            frame_size: None,
            jpeg: None,
            sent: None,
            app,
            front,
            timing,
            controls: Vec::new(),
        });
    }
    let size = (frame.geometry.frame_width, frame.geometry.frame_height);
    let jpeg = encode_jpeg(&frame.image, size, quality)
        .map_err(|message| ToolError::new(ToolCode::CaptureFailed, message))?;
    let controls = machine.controls(&frame.geometry);
    timing.capture += clock.elapsed().saturating_sub(settled);
    Ok(Reply {
        done,
        changed,
        frame_size: Some(size),
        jpeg: Some(jpeg),
        sent: Some(Sent { fingerprint: frame.fingerprint, geometry: frame.geometry }),
        app,
        front,
        timing,
        controls,
    })
}

/// For each step, whether the foreground program is checked before it
/// (with `expect_app`): every `key` and `type` up to the batch's first
/// click, and every `drag` wherever it stands. After a click the program
/// may legitimately change (a link, a dialog), and the platform judges the
/// next batch anew; but a drag that the platform let pass in a drawing app
/// must not land in whatever a click in the same batch brought to the
/// front (a taskbar button, then a drag in the Explorer).
fn app_checks(steps: &[Step]) -> Vec<bool> {
    let mut clicked = false;
    steps
        .iter()
        .map(|step| {
            clicked |= matches!(step, Step::Click { .. });
            matches!(step, Step::Drag { .. })
                || (!clicked && matches!(step, Step::Keys(_) | Step::Type(_)))
        })
        .collect()
}

/// A confirmed batch with real input starts only in the window the person
/// was asked about: they may have switched to another one before saying yes,
/// and the keys and clicks would land there. The platform looks again.
fn window_check(machine: &impl Machine, steps: &[Step]) -> Result<(), ToolError> {
    let acts = steps.iter().any(|step| !step.is_ink() && !matches!(step, Step::Wait(_)));
    let Some(seen) = machine.confirmed_on().filter(|_| acts) else { return Ok(()) };
    if seen.0.is_some() && seen.0 == machine.front_window() {
        return Ok(());
    }
    Err(ToolError::new(
        ToolCode::AppChanged,
        "another window is in front than when the person was asked; nothing was done",
    ))
}

/// Whether the program in front is the one the platform expects. An
/// unknown foreground (`None`) never matches.
fn app_matches(expected: &str, foreground: Option<&str>) -> bool {
    foreground.is_some_and(|app| app == expected.trim().to_ascii_lowercase())
}

fn app_check(machine: &impl Machine, expected: &str) -> Result<(), ToolError> {
    if app_matches(expected, machine.foreground_app().as_deref()) {
        return Ok(());
    }
    Err(ToolError::new(ToolCode::AppChanged, "the program in front is not the expected one"))
}

/// A capture while waiting for the screen: a stop ends the wait at once.
fn look_unless_stopped(machine: &mut impl Machine) -> Result<Captured, ToolError> {
    machine.check_stop()?;
    machine.capture()
}

/// The checks around a real action: the person's hands (stop, Esc Esc,
/// takeover), then the foreground window (an action may have opened a
/// credential prompt).
fn guard_hands(machine: &mut impl Machine) -> Result<(), ToolError> {
    machine.check_user()?;
    sensitive_check(machine)
}

fn sensitive_check(machine: &impl Machine) -> Result<(), ToolError> {
    if machine.sensitive() {
        return Err(ToolError::new(
            ToolCode::SensitiveWindow,
            "a password manager or credential prompt is in front; nothing was captured",
        ));
    }
    Ok(())
}

/// The real PC: `SendInput`, the screen, the person's hands.
struct Live {
    driver: Driver,
    watch: UserWatch,
    stop: Arc<AtomicBool>,
    /// Where the cursor was left by an earlier call of this run.
    left_at: Option<(i32, i32)>,
    anchor: (i32, i32),
    max_edge: u32,
    ink: Arc<dyn InkTarget>,
    /// The pill: mouse input beneath it passes through.
    pill: Option<Box<dyn Cover + Send>>,
    /// Whether this batch's first mark already replaced the old ink.
    replaced: bool,
    confirmed_on: Option<Asked>,
}

impl Machine for Live {
    fn sensitive(&self) -> bool {
        guard::foreground_is_sensitive()
    }

    fn foreground_app(&self) -> Option<String> {
        pane::refine_app(guard::foreground_app(), &pane::Uia)
    }

    fn front_window(&self) -> Option<Front> {
        guard::front_window()
    }

    fn confirmed_on(&self) -> Option<Asked> {
        self.confirmed_on.clone()
    }

    fn capture(&mut self) -> Result<Captured, ToolError> {
        capture::capture_at(self.anchor, self.max_edge)
            .map(Captured::from)
            .map_err(|message| ToolError::new(ToolCode::CaptureFailed, message))
    }

    fn check_user(&mut self) -> Result<(), ToolError> {
        self.check_stop()?;
        self.watch.check(self.driver.cursor().or(self.left_at))
    }

    fn check_stop(&mut self) -> Result<(), ToolError> {
        if self.stop.load(std::sync::atomic::Ordering::SeqCst) {
            return Err(guard::stopped());
        }
        Ok(())
    }

    fn ink(&mut self, step: &Step, geometry: &Geometry) {
        let op = match step {
            Step::Mark(mark) => {
                let first = !self.replaced;
                self.replaced = true;
                InkOp::Mark { mark: mark.clone(), first }
            }
            Step::Say(text) => InkOp::Say(text.clone()),
            Step::Clear => {
                self.replaced = true;
                InkOp::Clear
            }
            _ => return,
        };
        self.ink.apply(op, geometry);
    }

    fn perform(&mut self, step: &Step, geometry: &Geometry) -> Result<(), ToolError> {
        let points = mouse_points(step, geometry);
        let Self { pill, driver, .. } = self;
        let cover = pill.as_deref().map(|pill| pill as &dyn Cover);
        // Around all of it: the elevation check and the aiming too must see
        // the window under the pill, not the pill.
        pill::reaching_under(cover, &points, aim_reach(geometry), || {
            // Before any input: a window with administrator rights would drop it.
            input::check_elevation(step, geometry, &crate::elevation::System)?;
            // A labelled click may be aimed at the one element of that name
            // right next to its point (`aim.rs`); otherwise the point it is.
            if let (Step::Click { button, count, .. }, Some(at)) =
                (step, aim::aim(step, geometry, &aim::Uia))
            {
                return driver.click_at(at, *button, *count);
            }
            driver.perform(step, geometry)
        })
    }

    fn release_all(&mut self) {
        self.driver.release_all();
    }

    fn controls(&self, geometry: &Geometry) -> Vec<FrameControl> {
        controls::Uia
            .controls()
            .map(|found| controls::in_frame(&found, geometry))
            .unwrap_or_default()
    }
}

/// The desktop pixels a step puts the pointer on; none for keys and text.
fn mouse_points(step: &Step, geometry: &Geometry) -> Vec<(i32, i32)> {
    let at = |x, y| geometry.screen_point(x, y);
    match step {
        Step::Click { x, y, .. } | Step::Move { x, y } | Step::Scroll { x, y, .. } => {
            vec![at(*x, *y)]
        }
        Step::Drag { from, to } => vec![at(from.0, from.1), at(to.0, to.1)],
        _ => Vec::new(),
    }
}

/// How far aiming may move a click (`aim.rs`), in desktop pixels.
#[allow(clippy::cast_possible_truncation)]
fn aim_reach(geometry: &Geometry) -> i32 {
    let scale = f64::from(geometry.physical_width) / f64::from(geometry.frame_width.max(1));
    (aim::SNAP_RADIUS_FRAME_PX * scale).ceil() as i32
}

/// Checks what the web view handed on, without trusting it.
fn admit(request: &ScreenRequest) -> Result<ScreenArgs, ToolError> {
    if request.tool != TOOL || request.grant != GRANT {
        return Err(ToolError::new(ToolCode::UnknownTool, "this client does not run that tool"));
    }
    let asked = request.confirm.as_deref().is_some_and(|c| !c.is_empty() && c != "never");
    if asked && !request.confirmed {
        return Err(ToolError::not_confirmed());
    }
    ScreenArgs::parse(&request.args)
}

/// Refuses an unconfirmed batch that holds a risky key combo
/// ([`keys::risky`]). The platform asks for every one of them; this guards
/// only against a pill that runs one without the person's yes.
fn confirm_gate(steps: &[Step], confirmed: bool) -> Result<(), ToolError> {
    let risky = steps.iter().any(|step| matches!(step, Step::Keys(combo) if keys::risky(combo)));
    if risky && !confirmed {
        return Err(ToolError::not_confirmed());
    }
    Ok(())
}

/// Runs `request` and answers the platform. `Err` only when the thread of
/// the batch could not run at all. `anchor` names a point on the monitor to
/// work on (used at a run's first call); `pointer` places the cursor; `ink`
/// shows the marks (and is emptied when the person stops or takes over);
/// `pill` lets mouse input through where it would hit the pill.
#[allow(clippy::too_many_arguments)]
pub async fn execute(
    agent: &ScreenAgent,
    client: &Authorized<'_>,
    base: &Url,
    anchor: impl FnOnce() -> (i32, i32),
    pointer: Box<dyn Pointer + Send>,
    ink: Arc<dyn InkTarget>,
    pill: Option<Box<dyn Cover + Send>>,
    request: ScreenRequest,
) -> AppResult<LocalToolOutcome> {
    if !upload::is_plain_id(&request.run_id) || !upload::is_plain_id(&request.call_id) {
        return Ok(outcome(false, Some(ToolCode::BadArguments.as_str())));
    }
    let (answer, sent, cursor, front) =
        match run(agent, &request, anchor, pointer, Arc::clone(&ink), pill).await? {
            Ok((output, sent, cursor, front)) => (Answer::Ok(output), sent, cursor, Some(front)),
            Err((error, cursor)) => {
                if removes_ink(error.code) {
                    ink.clear();
                }
                (Answer::Error(error), None, cursor, None)
            }
        };
    let (ok, code) = match &answer {
        Answer::Ok(_) => (true, None),
        Answer::Error(error) => (false, Some(error.code.as_str().to_owned())),
    };
    let posted = upload::post_result_as(
        client,
        base,
        &request.run_id,
        &request.call_id,
        &answer,
        FRAME_TYPE,
    )
    .await;
    Ok(match posted {
        Ok(()) => {
            agent.commit(&request.run_id, sent, cursor);
            if let Some(front) = front {
                agent.saw(&request.run_id, front);
            }
            LocalToolOutcome { ok, code, path: None }
        }
        Err(upload_code) => {
            // The platform did not get the frame: it stays "not sent".
            agent.commit(&request.run_id, None, cursor);
            outcome(false, Some(&upload_code))
        }
    })
}

/// A stop or a takeover takes the agent's ink off the screen.
fn removes_ink(code: ToolCode) -> bool {
    matches!(code, ToolCode::Stopped | ToolCode::UserTookOver)
}

fn outcome(ok: bool, code: Option<&str>) -> LocalToolOutcome {
    LocalToolOutcome { ok, code: code.map(str::to_owned), path: None }
}

type Cursor = Option<(i32, i32)>;
type Ran = Result<(ToolOutput, Option<Sent>, Cursor, Option<Front>), (ToolError, Cursor)>;

async fn run(
    agent: &ScreenAgent,
    request: &ScreenRequest,
    anchor: impl FnOnce() -> (i32, i32),
    pointer: Box<dyn Pointer + Send>,
    ink: Arc<dyn InkTarget>,
    pill: Option<Box<dyn Cover + Send>>,
) -> AppResult<Ran> {
    let args = match admit(request) {
        Ok(args) => args,
        Err(error) => return Ok(Err((error, None))),
    };
    let ticket = match agent.begin(&request.run_id, anchor, request.confirmed) {
        Ok(ticket) => ticket,
        Err(error) => return Ok(Err((error, None))),
    };
    let steps = match args
        .plan(ticket.last.as_ref().map(|sent| &sent.geometry))
        .and_then(|steps| confirm_gate(&steps, request.confirmed).map(|()| steps))
    {
        Ok(steps) => steps,
        Err(error) => return Ok(Err((error, ticket.cursor))),
    };
    let stop = agent.stop_flag();
    let own_escape = agent.own_escape();
    let confirmed = request.confirmed;
    let (result, cursor) = tauri::async_runtime::spawn_blocking(move || {
        let mut clock = RealClock::start();
        let live = Driver::new(pointer, Arc::clone(&stop), own_escape);
        let live = match live {
            Ok(driver) => driver,
            Err(error) => return (Err(error), ticket.cursor),
        };
        let mut machine = Live {
            watch: UserWatch::new(),
            driver: live,
            stop,
            left_at: ticket.cursor,
            anchor: ticket.anchor,
            max_edge: args.capture.max_edge,
            ink,
            pill,
            replaced: false,
            confirmed_on: confirmed.then_some(Asked(ticket.front)),
        };
        // The person just answered in the pill: their hand is still on the
        // mouse or on Ctrl+Alt+Y. That is no takeover; wait until it is off.
        if confirmed {
            if let Err(error) = machine.watch.wait_for_rest(&machine.stop) {
                return (Err(error), ticket.cursor);
            }
        }
        let result = run_batch(
            &mut machine,
            &mut clock,
            &steps,
            args.capture.quality,
            ticket.last.as_ref(),
            args.expect_app.as_deref(),
        );
        let cursor = machine.driver.cursor().or(ticket.cursor);
        (result, cursor)
    })
    .await
    .map_err(|e| AppError::Internal(format!("the screen agent's thread did not finish: {e}")))?;
    Ok(match result {
        Ok(reply) => {
            let mut result = json!({"done": reply.done, "changed": reply.changed});
            if let Some((width, height)) = reply.frame_size {
                result["frame"] = json!({"width": width, "height": height});
            }
            if let Some(app) = reply.app {
                result["app"] = json!(app);
            }
            result["timing"] = reply.timing.json();
            if !reply.controls.is_empty() {
                result["elements"] = json!(reply.controls);
            }
            let output = ToolOutput {
                result,
                file: reply.jpeg.map(|bytes| (FRAME_NAME.to_owned(), bytes)),
                path: None,
            };
            Ok((output, reply.sent, cursor, reply.front))
        }
        Err(error) => Err((error, cursor)),
    })
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;

    use image::RgbaImage;
    use serde_json::json;

    use super::super::change::tests::{captured, fill, screen, FakeClock};
    use super::*;

    /// A scripted PC: a screen that a click changes, and a log of what happened.
    struct Fake {
        sensitive: bool,
        /// `sensitive()` turns true from this call on (1-based).
        sensitive_from: Option<usize>,
        sensitive_calls: std::cell::Cell<usize>,
        app: Option<String>,
        /// The foreground program once a `Type` step ran.
        app_after_type: Option<String>,
        /// The foreground program once a `Click` step ran.
        app_after_click: Option<String>,
        dialog_open: bool,
        log: RefCell<Vec<String>>,
        /// `check_user` fails on this call (1-based).
        user_leaves_at: Option<usize>,
        checks: usize,
        front: Option<Front>,
        confirmed_on: Option<Asked>,
        /// The person presses Stopp after this many captures.
        stop_after_captures: Option<usize>,
        capture_fails: bool,
    }

    impl Fake {
        fn new() -> Self {
            Self {
                sensitive: false,
                sensitive_from: None,
                sensitive_calls: std::cell::Cell::new(0),
                app: Some("powerpnt.exe".into()),
                app_after_type: None,
                app_after_click: None,
                dialog_open: false,
                log: RefCell::default(),
                user_leaves_at: None,
                checks: 0,
                stop_after_captures: None,
                front: Some(window(1)),
                confirmed_on: None,
                capture_fails: false,
            }
        }
        fn image(&self) -> RgbaImage {
            let mut image = screen();
            if self.dialog_open {
                fill(&mut image, 500, 300, 800, 400, [90, 90, 100]);
            }
            image
        }
        fn log(&self) -> Vec<String> {
            self.log.borrow().clone()
        }
    }

    impl Machine for Fake {
        fn sensitive(&self) -> bool {
            let calls = self.sensitive_calls.get() + 1;
            self.sensitive_calls.set(calls);
            self.sensitive || self.sensitive_from.is_some_and(|from| calls >= from)
        }
        fn foreground_app(&self) -> Option<String> {
            self.app.clone()
        }
        fn front_window(&self) -> Option<Front> {
            self.front.clone()
        }
        fn confirmed_on(&self) -> Option<Asked> {
            self.confirmed_on.clone()
        }
        fn capture(&mut self) -> Result<Captured, ToolError> {
            self.log.borrow_mut().push("capture".into());
            if self.capture_fails {
                return Err(ToolError::new(ToolCode::CaptureFailed, "no"));
            }
            Ok(captured(self.image()))
        }
        fn check_user(&mut self) -> Result<(), ToolError> {
            self.checks += 1;
            if self.user_leaves_at == Some(self.checks) {
                return Err(guard::took_over());
            }
            Ok(())
        }
        fn check_stop(&mut self) -> Result<(), ToolError> {
            self.log.borrow_mut().push("check_stop".into());
            let captures = self.log.borrow().iter().filter(|l| *l == "capture").count();
            if self.stop_after_captures.is_some_and(|after| captures >= after) {
                return Err(guard::stopped());
            }
            Ok(())
        }
        fn ink(&mut self, step: &Step, _: &Geometry) {
            self.log.borrow_mut().push(format!("ink {step:?}"));
        }
        fn perform(&mut self, step: &Step, _: &Geometry) -> Result<(), ToolError> {
            self.log.borrow_mut().push(format!("{step:?}"));
            if matches!(step, Step::Click { .. }) {
                self.dialog_open = true;
                if let Some(app) = self.app_after_click.take() {
                    self.app = Some(app);
                }
            }
            if matches!(step, Step::Type(_)) {
                if let Some(app) = self.app_after_type.take() {
                    self.app = Some(app);
                }
            }
            Ok(())
        }
        fn release_all(&mut self) {
            self.log.borrow_mut().push("release_all".into());
        }
        fn controls(&self, geometry: &Geometry) -> Vec<FrameControl> {
            self.log.borrow_mut().push("controls".into());
            let found = [controls::Control {
                name: "Speichern".into(),
                role: "button",
                rect: (30, 30, 90, 60),
            }];
            controls::in_frame(&found, geometry)
        }
    }

    fn window(id: u64) -> Front {
        Front { window: format!("HWND({id})"), process: id }
    }

    fn sent_of(fake: &Fake) -> Sent {
        let frame = captured(fake.image());
        Sent { fingerprint: frame.fingerprint, geometry: frame.geometry }
    }

    fn click() -> Step {
        Step::Click {
            x: 10,
            y: 10,
            button: super::super::actions::Button::Left,
            count: 1,
            label: None,
        }
    }

    #[test]
    fn the_first_capture_is_always_sent() {
        let mut fake = Fake::new();
        let reply = run_batch(&mut fake, &mut FakeClock::default(), &[], 70, None, None);
        let reply = reply.ok();
        assert_eq!(reply.as_ref().map(|r| (r.done, r.changed)), Some((0, true)));
        assert_eq!(reply.as_ref().and_then(|r| r.frame_size), Some((1280, 720)));
        let jpeg = reply.as_ref().and_then(|r| r.jpeg.clone()).unwrap_or_default();
        assert_eq!(&jpeg[..2], &[0xFF, 0xD8]);
        assert!(reply.is_some_and(|r| r.sent.is_some()));
    }

    #[test]
    fn a_new_frame_carries_its_controls_and_every_answer_its_timing() {
        let mut fake = Fake::new();
        let last = sent_of(&fake);
        let mut clock = FakeClock::default();
        let reply = run_batch(&mut fake, &mut clock, &[click()], 70, Some(&last), None).ok();
        let reply = reply.as_ref();
        let names: Vec<&str> =
            reply.map(|r| r.controls.iter().map(|c| c.name.as_str()).collect()).unwrap_or_default();
        assert_eq!(names, ["Speichern"]);
        let timing = reply.map(|r| r.timing).unwrap_or_default();
        assert!(timing.act >= PAUSE_BETWEEN, "{timing:?}");
        assert!(timing.settle > Duration::ZERO, "{timing:?}");
        let json = timing.json();
        assert!(json["act_ms"].as_u64().is_some() && json["capture_ms"].as_u64().is_some());

        let mut same = Fake::new();
        let unchanged =
            run_batch(&mut same, &mut FakeClock::default(), &[], 70, Some(&last), None).ok();
        assert!(unchanged.is_some_and(|r| r.controls.is_empty()));
        assert!(!same.log().contains(&"controls".to_owned()), "no frame, no controls");
    }

    #[test]
    fn a_sensitive_window_after_settling_reads_no_controls() {
        let mut fake = Fake::new();
        fake.sensitive_from = Some(5);
        let last = sent_of(&fake);
        let reply =
            run_batch(&mut fake, &mut FakeClock::default(), &[click()], 70, Some(&last), None);
        assert!(reply.is_err());
        assert!(!fake.log().contains(&"controls".to_owned()));
    }

    #[test]
    fn an_unchanged_screen_sends_no_frame() {
        let mut fake = Fake::new();
        let last = sent_of(&fake);
        let reply =
            run_batch(&mut fake, &mut FakeClock::default(), &[], 70, Some(&last), None).ok();
        assert_eq!(reply.as_ref().map(|r| r.changed), Some(false));
        assert!(
            reply.is_some_and(|r| r.jpeg.is_none() && r.sent.is_none() && r.frame_size.is_none())
        );
    }

    #[test]
    fn a_click_that_opens_a_dialog_sends_a_frame() {
        let mut fake = Fake::new();
        let last = sent_of(&fake);
        let reply =
            run_batch(&mut fake, &mut FakeClock::default(), &[click()], 70, Some(&last), None).ok();
        assert_eq!(reply.as_ref().map(|r| (r.done, r.changed)), Some((1, true)));
        assert!(reply.is_some_and(|r| r.jpeg.is_some()));
        let log = fake.log();
        assert!(log.iter().any(|l| l.starts_with("Click")));
        assert!(!log.contains(&"release_all".to_owned()));
    }

    #[test]
    fn actions_that_change_nothing_report_unchanged() {
        let mut fake = Fake::new();
        let last = sent_of(&fake);
        let steps = [Step::Move { x: 5, y: 5 }, Step::Wait(300)];
        let reply =
            run_batch(&mut fake, &mut FakeClock::default(), &steps, 70, Some(&last), None).ok();
        assert_eq!(reply.as_ref().map(|r| (r.done, r.changed)), Some((2, false)));
    }

    #[test]
    fn a_takeover_stops_before_the_next_action_and_releases_keys() {
        let mut fake = Fake::new();
        fake.user_leaves_at = Some(3); // before action 2
        let last = sent_of(&fake);
        let steps = [Step::Move { x: 1, y: 1 }, click(), Step::Move { x: 2, y: 2 }];
        let error =
            run_batch(&mut fake, &mut FakeClock::default(), &steps, 70, Some(&last), None).err();
        assert_eq!(error.map(|e| e.code), Some(ToolCode::UserTookOver));
        let log = fake.log();
        assert_eq!(
            log.iter().filter(|l| l.starts_with("Move") || l.starts_with("Click")).count(),
            1
        );
        assert_eq!(log.last().map(String::as_str), Some("release_all"));
        assert!(!log.contains(&"capture".to_owned()), "nothing is captured after a takeover");
    }

    #[test]
    fn a_sensitive_window_captures_nothing() {
        let mut fake = Fake::new();
        fake.sensitive = true;
        let error = run_batch(&mut fake, &mut FakeClock::default(), &[], 70, None, None).err();
        assert_eq!(error.map(|e| e.code), Some(ToolCode::SensitiveWindow));
        assert!(!fake.log().contains(&"capture".to_owned()));
    }

    #[test]
    fn a_sensitive_window_that_comes_up_while_settling_drops_the_frame() {
        let mut fake = Fake::new();
        let last = sent_of(&fake);
        // Before the batch, before and after the click, before the capture: fine; on the settled frame: not.
        fake.sensitive_from = Some(5);
        let error =
            run_batch(&mut fake, &mut FakeClock::default(), &[click()], 70, Some(&last), None)
                .err();
        assert_eq!(error.map(|e| e.code), Some(ToolCode::SensitiveWindow));
        assert!(fake.log().iter().any(|l| l == "capture"), "the screen settled first");
        assert_eq!(fake.log().last().map(String::as_str), Some("release_all"));
    }

    #[test]
    fn a_sensitive_window_between_actions_ends_the_batch() {
        let mut fake = Fake::new();
        let last = sent_of(&fake);
        // Call 1 is the batch's first look, 2 before the first move, 3 after it.
        fake.sensitive_from = Some(3);
        let steps = [Step::Move { x: 1, y: 1 }, click()];
        let error =
            run_batch(&mut fake, &mut FakeClock::default(), &steps, 70, Some(&last), None).err();
        assert_eq!(error.map(|e| e.code), Some(ToolCode::SensitiveWindow));
        let log = fake.log();
        assert!(!log.iter().any(|l| l.starts_with("Click")), "the click never ran");
        assert!(!log.contains(&"capture".to_owned()));
    }

    #[test]
    fn a_web_pane_is_not_the_expected_editor() {
        assert!(app_matches("powerpnt.exe", Some("powerpnt.exe")));
        assert!(!app_matches("powerpnt.exe", Some(pane::PANE_APP)));
    }

    #[test]
    fn the_result_names_the_foreground_app_changed_or_not() {
        let mut fake = Fake::new();
        let reply = run_batch(&mut fake, &mut FakeClock::default(), &[], 70, None, None).ok();
        assert_eq!(reply.and_then(|r| r.app), Some("powerpnt.exe".to_owned()));
        let last = sent_of(&fake);
        let reply =
            run_batch(&mut fake, &mut FakeClock::default(), &[], 70, Some(&last), None).ok();
        assert_eq!(reply.as_ref().map(|r| r.changed), Some(false));
        assert_eq!(reply.and_then(|r| r.app), Some("powerpnt.exe".to_owned()));
        fake.app = None;
        let reply =
            run_batch(&mut fake, &mut FakeClock::default(), &[], 70, Some(&last), None).ok();
        assert!(reply.is_some_and(|r| r.app.is_none()));
    }

    #[test]
    fn the_app_is_checked_before_keys_and_typing_up_to_the_first_click() {
        let keys_step = || Step::Keys(keys::parse("ctrl+s").unwrap_or_default());
        let typed = || Step::Type("Hallo".into());
        let steps = [
            typed(),
            Step::Move { x: 1, y: 1 },
            keys_step(),
            Step::Mark(super::super::actions::Mark::Point { x: 1, y: 1, label: None }),
            click(),
            typed(),
            keys_step(),
        ];
        assert_eq!(app_checks(&steps), [true, false, true, false, false, false, false]);
        assert_eq!(app_checks(&[click(), keys_step()]), [false, false]);
        assert!(app_checks(&[]).is_empty());
    }

    #[test]
    fn a_drag_is_checked_even_after_a_click() {
        let drag = || Step::Drag { from: (1, 1), to: (5, 5) };
        assert_eq!(app_checks(&[drag(), click(), drag()]), [true, false, true]);
    }

    #[test]
    fn a_drag_after_a_click_that_changed_the_program_does_not_run() {
        let drag = || Step::Drag { from: (1, 1), to: (5, 5) };
        let mut fake = Fake::new();
        fake.app = Some("mspaint.exe".into());
        fake.app_after_click = Some("explorer.exe".into());
        let last = sent_of(&fake);
        let reply = run_batch(
            &mut fake,
            &mut FakeClock::default(),
            &[click(), drag()],
            70,
            Some(&last),
            Some("mspaint.exe"),
        );
        assert_eq!(reply.err().map(|e| e.code), Some(ToolCode::AppChanged));
        assert!(!fake.log().iter().any(|line| line.starts_with("Drag")), "{:?}", fake.log());
        // Still in the drawing app, the same batch runs.
        let mut paint = Fake::new();
        paint.app = Some("mspaint.exe".into());
        let reply = run_batch(
            &mut paint,
            &mut FakeClock::default(),
            &[click(), drag()],
            70,
            Some(&last),
            Some("mspaint.exe"),
        );
        assert!(reply.is_ok());
        assert!(paint.log().iter().any(|line| line.starts_with("Drag")));
    }

    #[test]
    fn only_the_expected_program_matches_and_unknown_never_does() {
        assert!(app_matches("powerpnt.exe", Some("powerpnt.exe")));
        assert!(app_matches(" POWERPNT.EXE ", Some("powerpnt.exe")));
        assert!(!app_matches("powerpnt.exe", Some("winword.exe")));
        assert!(!app_matches("powerpnt.exe", None));
        assert!(!app_matches("", None));
    }

    #[test]
    fn another_program_in_front_at_the_start_runs_nothing() {
        let mut fake = Fake::new();
        let last = sent_of(&fake);
        let steps = [Step::Type("Folie 2".into())];
        let error = run_batch(
            &mut fake,
            &mut FakeClock::default(),
            &steps,
            70,
            Some(&last),
            Some("winword.exe"),
        )
        .err();
        assert_eq!(error.map(|e| e.code), Some(ToolCode::AppChanged));
        let log = fake.log();
        assert!(!log.iter().any(|l| l.starts_with("Type")), "nothing was typed");
        assert!(!log.contains(&"capture".to_owned()));
        assert_eq!(log.last().map(String::as_str), Some("release_all"));
        // The same program, or no expectation: the batch runs.
        let ok = run_batch(
            &mut fake,
            &mut FakeClock::default(),
            &steps,
            70,
            Some(&last),
            Some("powerpnt.exe"),
        );
        assert!(ok.is_ok());
        fake.app = None;
        let unknown = run_batch(
            &mut fake,
            &mut FakeClock::default(),
            &steps,
            70,
            Some(&last),
            Some("powerpnt.exe"),
        );
        assert_eq!(unknown.err().map(|e| e.code), Some(ToolCode::AppChanged));
        assert!(
            run_batch(&mut fake, &mut FakeClock::default(), &steps, 70, Some(&last), None).is_ok()
        );
    }

    #[test]
    fn a_program_that_changes_mid_batch_stops_the_keys_before_the_first_click() {
        let mut fake = Fake::new();
        let last = sent_of(&fake);
        fake.app_after_type = Some("explorer.exe".into());
        let steps = [Step::Type("a".into()), Step::Keys(keys::parse("ctrl+s").unwrap_or_default())];
        let error = run_batch(
            &mut fake,
            &mut FakeClock::default(),
            &steps,
            70,
            Some(&last),
            Some("powerpnt.exe"),
        )
        .err();
        assert_eq!(error.map(|e| e.code), Some(ToolCode::AppChanged));
        let log = fake.log();
        assert_eq!(log.iter().filter(|l| l.starts_with("Type")).count(), 1);
        assert!(!log.iter().any(|l| l.starts_with("Keys")), "the key never ran");
    }

    #[test]
    fn a_risky_key_combo_needs_the_persons_yes() {
        let combo = |text: &str| Step::Keys(keys::parse(text).unwrap_or_default());
        for risky in ["alt+f4", "ctrl+w", "delete", "ctrl+enter", "alt+s"] {
            let steps = [Step::Move { x: 1, y: 1 }, combo(risky)];
            assert_eq!(
                confirm_gate(&steps, false).err().map(|e| e.code),
                Some(ToolCode::NotConfirmed),
                "{risky}"
            );
            assert!(confirm_gate(&steps, true).is_ok(), "{risky}");
        }
        for harmless in ["ctrl+s", "enter", "shift+enter", "alt+tab", "esc"] {
            assert!(confirm_gate(&[combo(harmless)], false).is_ok(), "{harmless}");
        }
        assert!(confirm_gate(&[click()], false).is_ok());
    }

    #[test]
    fn a_failed_capture_is_reported_and_keys_are_released() {
        let mut fake = Fake::new();
        fake.capture_fails = true;
        let error = run_batch(&mut fake, &mut FakeClock::default(), &[], 70, None, None).err();
        assert_eq!(error.map(|e| e.code), Some(ToolCode::CaptureFailed));
        assert!(fake.log().contains(&"release_all".to_owned()));
    }

    #[test]
    fn an_ink_only_batch_draws_without_touching_the_pc_and_still_runs_the_gate() {
        use super::super::actions::Mark;
        let mut fake = Fake::new();
        // A person who moves or types while following a pointer is no takeover.
        fake.user_leaves_at = Some(1);
        let last = sent_of(&fake);
        let steps = [
            Step::Mark(Mark::Point { x: 5, y: 5, label: Some("Hier".into()) }),
            Step::Say("Dort klicken".into()),
            Step::Clear,
        ];
        let reply =
            run_batch(&mut fake, &mut FakeClock::default(), &steps, 70, Some(&last), None).ok();
        assert_eq!(reply.as_ref().map(|r| (r.done, r.changed)), Some((3, false)));
        assert!(reply.is_some_and(|r| r.jpeg.is_none()));
        let log = fake.log();
        assert_eq!(log.iter().filter(|l| l.starts_with("ink ")).count(), 3);
        let checked = |pair: &[String]| pair[0] == "check_stop" && pair[1].starts_with("ink ");
        assert_eq!(log.windows(2).filter(|pair| checked(pair)).count(), 3);
        assert!(log.iter().any(|l| l == "capture"), "the gate looked at the screen");
        assert!(!log.iter().any(|l| l.starts_with("Click") || l.starts_with("Move")));
    }

    #[test]
    fn ink_between_real_actions_keeps_their_order() {
        use super::super::actions::Mark;
        let mut fake = Fake::new();
        let last = sent_of(&fake);
        let steps = [Step::Mark(Mark::Point { x: 1, y: 1, label: None }), click()];
        run_batch(&mut fake, &mut FakeClock::default(), &steps, 70, Some(&last), None).ok();
        let log = fake.log();
        let ink_at = log.iter().position(|l| l.starts_with("ink "));
        let click_at = log.iter().position(|l| l.starts_with("Click"));
        assert!(ink_at < click_at && ink_at.is_some());
    }

    #[test]
    fn a_stop_ends_a_wait_at_once() {
        let mut fake = Fake::new();
        fake.stop_after_captures = Some(2);
        let last = sent_of(&fake);
        let steps = [Step::Wait(5000), click()];
        let error =
            run_batch(&mut fake, &mut FakeClock::default(), &steps, 70, Some(&last), None).err();
        assert_eq!(error.map(|e| e.code), Some(ToolCode::Stopped));
        let log = fake.log();
        assert_eq!(log.iter().filter(|l| *l == "capture").count(), 2, "the wait did not go on");
        assert!(!log.iter().any(|l| l.starts_with("Click")));
    }

    #[test]
    fn a_stop_while_the_screen_settles_sends_no_frame() {
        let mut fake = Fake::new();
        fake.stop_after_captures = Some(1);
        let last = sent_of(&fake);
        let reply =
            run_batch(&mut fake, &mut FakeClock::default(), &[click()], 70, Some(&last), None);
        assert_eq!(reply.err().map(|e| e.code), Some(ToolCode::Stopped));
    }

    #[test]
    fn mouse_steps_name_the_desktop_pixels_they_touch() {
        let geometry = sent_of(&Fake::new()).geometry;
        let at = |x, y| geometry.screen_point(x, y);
        assert_eq!(mouse_points(&click(), &geometry), [at(10, 10)]);
        let drag = Step::Drag { from: (1, 2), to: (30, 40) };
        assert_eq!(mouse_points(&drag, &geometry), [at(1, 2), at(30, 40)]);
        assert!(mouse_points(&Step::Type("a".into()), &geometry).is_empty());
        // 1920 px of screen on a 1280 px frame: aiming reaches 24 × 1.5.
        assert_eq!(aim_reach(&geometry), 36);
    }

    #[test]
    fn a_confirmed_batch_runs_nothing_once_another_window_is_in_front() {
        let steps = [click(), Step::Type("Hallo".into())];
        // Switched while the question was open, or unknown then or now.
        for (seen, front) in [
            (Some(window(1)), Some(window(2))),
            (None, Some(window(1))),
            (Some(window(1)), None),
            (None, None),
        ] {
            let mut fake = Fake::new();
            fake.confirmed_on = Some(Asked(seen));
            fake.front = front;
            let last = sent_of(&fake);
            let reply =
                run_batch(&mut fake, &mut FakeClock::default(), &steps, 70, Some(&last), None);
            assert_eq!(reply.err().map(|e| e.code), Some(ToolCode::AppChanged));
            assert_eq!(fake.log(), ["release_all"], "nothing done, nothing captured");
        }
    }

    #[test]
    fn a_confirmed_batch_runs_in_the_window_the_person_was_asked_about() {
        let mut fake = Fake::new();
        fake.confirmed_on = Some(Asked(Some(window(1))));
        let last = sent_of(&fake);
        let reply =
            run_batch(&mut fake, &mut FakeClock::default(), &[click()], 70, Some(&last), None).ok();
        assert_eq!(reply.map(|r| (r.done, r.front)), Some((1, Some(window(1)))));
        // Without a confirmation the window may be any.
        fake.confirmed_on = None;
        fake.front = Some(window(2));
        let reply =
            run_batch(&mut fake, &mut FakeClock::default(), &[click()], 70, Some(&last), None).ok();
        assert_eq!(reply.map(|r| r.done), Some(1));
    }

    #[test]
    fn only_a_stop_or_a_takeover_removes_the_ink() {
        assert!(removes_ink(ToolCode::Stopped));
        assert!(removes_ink(ToolCode::UserTookOver));
        assert!(!removes_ink(ToolCode::BadArguments));
        assert!(!removes_ink(ToolCode::CaptureFailed));
        assert!(!removes_ink(ToolCode::SensitiveWindow));
    }

    fn request(value: &Value) -> ScreenRequest {
        serde_json::from_value(value.clone()).unwrap_or_else(|_| unreachable!())
    }

    fn base() -> Value {
        json!({"runId": "r1", "callId": "c1", "tool": "screen_act", "grant": "screen", "args": {}})
    }

    #[test]
    fn admits_only_the_screen_tool_on_the_screen_grant() {
        assert!(admit(&request(&base())).is_ok());
        for (key, value) in [("tool", "read_file"), ("grant", "g1")] {
            let mut value_json = base();
            value_json[key] = json!(value);
            assert_eq!(
                admit(&request(&value_json)).err().map(|e| e.code),
                Some(ToolCode::UnknownTool)
            );
        }
    }

    #[test]
    fn a_confirmation_the_person_did_not_give_blocks_the_call() {
        let mut asked = base();
        asked["confirm"] = json!("always");
        assert_eq!(admit(&request(&asked)).err().map(|e| e.code), Some(ToolCode::NotConfirmed));
        asked["confirmed"] = json!(true);
        assert!(admit(&request(&asked)).is_ok());
        let mut none = base();
        none["confirm"] = json!("");
        assert!(admit(&request(&none)).is_ok());
    }

    #[test]
    fn bad_arguments_are_refused_before_anything_runs() {
        let mut bad = base();
        bad["args"] = json!({"actions": [{"type": "format_disk"}]});
        assert_eq!(admit(&request(&bad)).err().map(|e| e.code), Some(ToolCode::BadArguments));
    }
}
