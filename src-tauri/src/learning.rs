//! The Lernbegleitung's planned Lerneinheit: a toast when it starts.
//!
//! The platform plans the sessions (a saved learning plan) and decides
//! whether the learner wants reminders; the core only keeps time. While
//! `features.learning_assistant` is on, the poller's [`LearningTarget`]
//! reads the state (`GET …/learning_assistant/`: set up, active, paused, the
//! learner's `session_reminders_enabled`, the site's `reminders`) and, when
//! those allow it, the overview (`GET …/learning_assistant/overview/`,
//! never with `refresh_calendar`). Its `next_session` is handed to
//! [`SessionReminder`], which replaces whatever it had scheduled with one
//! toast at that session's `starts_at`. Every read reschedules, so a plan
//! changed on the web, a switch turned off or a PC that slept (the wait is
//! measured afresh each time) is followed within one interval. No lead
//! time, no rule of its own: the toast says the session starts, at the
//! start the server named.
//!
//! The wait is measured against the wall clock, at least every [`STEP`], so
//! a PC that sleeps past the start catches up on waking.
//!
//! A session is toasted once; one whose start passed by more than
//! [`LATE_GRACE`] (the app was closed, the PC asleep) is not toasted
//! afterwards. A sign-out in between drops the toast (the store's epoch
//! moved on).

use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Deserialize;
use tauri::async_runtime::JoinHandle;
use tauri::{AppHandle, Manager, Runtime};

use crate::dictation::paste::is_hidden_control;
use crate::notify::{self, Toast};
use crate::poller::{json_reply, BoxFuture, Ctx, Outcome, PollError, PollTarget};
use crate::store::AppStore;
use crate::timer::LEARNING_ROUTE;

/// The Lernbegleitung's state (`getLearningAssistant`).
pub const STATE_PATH: &str = "api/v1/assistants/learning_assistant/";
/// The side panel's data (`getLearningOverview`); the poll never asks for
/// `refresh_calendar`.
pub const OVERVIEW_PATH: &str = "api/v1/assistants/learning_assistant/overview/";
/// How often the overview is read again while the feature is on.
pub const INTERVAL: Duration = Duration::from_secs(5 * 60);
/// The longest the wait sleeps before it reads the wall clock again.
const STEP: Duration = Duration::from_secs(60);
/// How long after its start a session is still announced as starting now.
pub const LATE_GRACE: Duration = Duration::from_secs(2 * 60);
/// The planned session's label as a toast shows it.
const LABEL_MAX_CHARS: usize = 80;

/// A Lerneinheit of a saved learning plan (`PlannedStudySession`), as far
/// as the toast needs it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PlannedSession {
    pub label: String,
    /// `starts_at`, Unix milliseconds.
    pub starts_at_ms: u64,
}

impl PlannedSession {
    /// The same planned session: a toast already raised is not raised again.
    fn key(&self) -> (u64, String) {
        (self.starts_at_ms, self.label.clone())
    }
}

// ---- Wire shapes (only the fields read) -----------------------------------

#[derive(Debug, Default, Deserialize)]
struct Switches {
    #[serde(default)]
    session_reminders_enabled: Option<bool>,
}

#[derive(Debug, Default, Deserialize)]
struct Site {
    #[serde(default)]
    reminders: Option<bool>,
}

/// `LearningAssistantState`, the parts that decide whether to remind.
#[derive(Debug, Deserialize)]
pub struct StateLite {
    #[serde(default)]
    set_up: bool,
    #[serde(default)]
    active: bool,
    #[serde(default)]
    paused: bool,
    #[serde(default)]
    switches: Switches,
    #[serde(default)]
    site: Site,
}

impl StateLite {
    /// The learner and the site want session reminders now: set up, the
    /// assistant active, not paused, neither switch off (a switch the
    /// server does not send counts as on, as on the web).
    pub fn reminds(&self) -> bool {
        self.set_up
            && self.active
            && !self.paused
            && self.switches.session_reminders_enabled != Some(false)
            && self.site.reminders != Some(false)
    }
}

#[derive(Debug, Deserialize)]
struct WireSession {
    #[serde(default)]
    label: String,
    starts_at: String,
}

#[derive(Debug, Deserialize)]
struct OverviewLite {
    #[serde(default)]
    next_session: Option<WireSession>,
}

/// The overview's `next_session`; `None` without one or with a start that
/// is no timestamp.
pub fn next_session(body: &[u8]) -> Result<Option<PlannedSession>, PollError> {
    let overview: OverviewLite = serde_json::from_slice(body).map_err(|_| PollError::Failed)?;
    Ok(overview.next_session.and_then(|session| {
        Some(PlannedSession {
            label: clean_label(&session.label),
            starts_at_ms: parse_timestamp(&session.starts_at)?,
        })
    }))
}

/// The label as a toast may show it: whitespace runs as one space, no
/// control characters or bidi overrides (`paste::is_hidden_control`), at
/// most [`LABEL_MAX_CHARS`] characters.
fn clean_label(raw: &str) -> String {
    raw.split_whitespace()
        .map(|word| word.chars().filter(|&c| !is_hidden_control(c)).collect::<String>())
        .filter(|word| !word.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(LABEL_MAX_CHARS)
        .collect()
}

/// The years a planned session may lie in.
const YEARS: std::ops::RangeInclusive<i64> = 1970..=9999;

/// Days since 1970-01-01 of a proleptic Gregorian date (Howard Hinnant's
/// `days_from_civil`). Callers keep `year` in [`YEARS`], so nothing here
/// comes near overflowing.
fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let y = if month <= 2 { year - 1 } else { year };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (month + 9) % 12;
    let doy = (153 * mp + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// A field of ASCII digits, at most `max_len` of them (so it always fits).
fn number(text: &str, max_len: usize) -> Option<i64> {
    if text.is_empty() || text.len() > max_len || !text.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    text.parse().ok()
}

/// An RFC 3339 timestamp (`2026-12-14T09:30:00+01:00`, `…Z`, with or without
/// fractions) as Unix milliseconds; `None` for anything else, a year outside
/// 1970–9999 or a time before 1970. The arithmetic is checked: no input
/// panics or wraps.
pub fn parse_timestamp(raw: &str) -> Option<u64> {
    let raw = raw.trim();
    let (date, rest) = raw.split_once(['T', 't', ' '])?;
    let mut parts = date.splitn(3, '-');
    let (year, month, day) =
        (number(parts.next()?, 4)?, number(parts.next()?, 2)?, number(parts.next()?, 2)?);
    if !YEARS.contains(&year) || !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    // The offset: `Z`, or `+hh:mm` / `-hh:mm` after the time.
    let (time, offset_minutes) = if let Some(time) = rest.strip_suffix(['Z', 'z']) {
        (time, 0)
    } else {
        let at = rest.rfind(['+', '-'])?;
        let (time, offset) = rest.split_at(at);
        let sign = if offset.starts_with('-') { -1 } else { 1 };
        let (hours, minutes) = offset[1..].split_once(':')?;
        let (hours, minutes) = (number(hours, 2)?, number(minutes, 2)?);
        if hours > 23 || minutes > 59 {
            return None;
        }
        (time, sign * (hours * 60 + minutes))
    };
    let (clock, fraction) = time.split_once('.').unwrap_or((time, ""));
    let mut clock = clock.splitn(3, ':');
    let (hour, minute, second) =
        (number(clock.next()?, 2)?, number(clock.next()?, 2)?, number(clock.next()?, 2)?);
    if hour > 23 || minute > 59 || second > 60 {
        return None;
    }
    let millis = if fraction.is_empty() {
        0
    } else {
        // Beyond milliseconds the digits are only checked, not used.
        if !fraction.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        let digits: String = fraction.chars().take(3).collect();
        number(&format!("{digits:0<3}"), 3)?
    };
    let seconds = days_from_civil(year, month, day)
        .checked_mul(86_400)?
        .checked_add(hour * 3600 + minute * 60 + second)?
        .checked_sub(offset_minutes.checked_mul(60)?)?;
    u64::try_from(seconds.checked_mul(1000)?.checked_add(millis)?).ok()
}

/// How long to wait for `next`'s start, `None` when there is nothing to
/// wait for: no session, its start already passed, or it was toasted.
pub fn wait_for(
    next: Option<&PlannedSession>,
    fired: Option<&(u64, String)>,
    now_ms: u64,
) -> Option<Duration> {
    let next = next?;
    if fired == Some(&next.key()) || next.starts_at_ms <= now_ms {
        return None;
    }
    Some(Duration::from_millis(next.starts_at_ms - now_ms))
}

/// What the waiting task does at `now_ms`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Look {
    Sleep(Duration),
    Toast,
    /// The start is too long ago to say „beginnt jetzt“.
    Missed,
}

/// One look at the wall clock while waiting for `starts_at_ms`.
pub fn look(starts_at_ms: u64, now_ms: u64) -> Look {
    if now_ms < starts_at_ms {
        return Look::Sleep(Duration::from_millis(starts_at_ms - now_ms).min(STEP));
    }
    if Duration::from_millis(now_ms - starts_at_ms) <= LATE_GRACE {
        Look::Toast
    } else {
        Look::Missed
    }
}

/// The toast at the start, in the person's language.
pub fn toast_for(session: &PlannedSession, english: bool) -> Toast {
    let (title, body) = match (english, session.label.is_empty()) {
        (false, true) => {
            ("Lerneinheit beginnt", "Deine geplante Lerneinheit beginnt jetzt.".into())
        }
        (false, false) => ("Lerneinheit beginnt", format!("„{}“ beginnt jetzt.", session.label)),
        (true, true) => ("Study session starts", "Your planned study session starts now.".into()),
        (true, false) => ("Study session starts", format!("“{}” starts now.", session.label)),
    };
    Toast { title: title.to_owned(), body, action: Some(LEARNING_ROUTE.to_owned()) }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

#[derive(Default)]
struct ReminderState {
    /// Bumped on every reschedule; a waiting toast of an older one stays quiet.
    generation: u64,
    /// The session last toasted.
    fired: Option<(u64, String)>,
    /// The task waiting for the current session's start; aborted when it is
    /// replaced, so at most one sleeps.
    task: Option<JoinHandle<()>>,
}

/// Managed state: at most one toast waiting for its session's start.
#[derive(Clone, Default)]
pub struct SessionReminder {
    state: Arc<Mutex<ReminderState>>,
}

impl SessionReminder {
    /// Replaces the waiting toast with one for `next` (or none). `epoch`
    /// is the store's when the overview was asked for; the toast is
    /// dropped if the store moved on by then (sign-out).
    pub fn schedule<R: Runtime>(
        &self,
        app: &AppHandle<R>,
        epoch: u64,
        next: Option<PlannedSession>,
    ) {
        self.reschedule(next, now_ms(), |generation, _, session| {
            let reminder = self.clone();
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                let on_time = loop {
                    match look(session.starts_at_ms, now_ms()) {
                        Look::Sleep(wait) => tokio::time::sleep(wait).await,
                        Look::Toast => break true,
                        Look::Missed => break false,
                    }
                };
                {
                    let mut state = lock(&reminder.state);
                    if state.generation != generation {
                        return;
                    }
                    state.fired = Some(session.key());
                }
                if !on_time {
                    return;
                }
                let Some(store) = app.try_state::<AppStore>() else { return };
                if store.epoch() != epoch || !store.is_bound() {
                    return;
                }
                let english = store.account().is_some_and(|a| a.locale.starts_with("en"));
                if let Err(error) = notify::notify(&app, &toast_for(&session, english)) {
                    log::warn!("cannot raise the session's toast: {error}");
                }
            })
        });
    }

    /// Aborts the waiting task, if any, and starts one for `next` when
    /// there is something to wait for. `start` gets the new generation,
    /// the wait and the session; it runs under the lock (the task takes the
    /// lock only after its sleep), so the next call finds its handle.
    fn reschedule(
        &self,
        next: Option<PlannedSession>,
        now_ms: u64,
        start: impl FnOnce(u64, Duration, PlannedSession) -> JoinHandle<()>,
    ) {
        let mut state = lock(&self.state);
        state.generation = state.generation.wrapping_add(1);
        if let Some(task) = state.task.take() {
            task.abort();
        }
        let wait = wait_for(next.as_ref(), state.fired.as_ref(), now_ms);
        let (Some(wait), Some(session)) = (wait, next) else { return };
        state.task = Some(start(state.generation, wait, session));
    }
}

// ---- The poll target --------------------------------------------------------

/// Keeps the planned session's toast current while
/// `features.learning_assistant` is on.
pub struct LearningTarget;

impl LearningTarget {
    async fn run(&self, ctx: &Ctx<'_>) -> Result<Outcome, PollError> {
        let epoch = ctx.store.epoch();
        let reply = ctx.fetch.get(STATE_PATH).await?;
        if reply.status == 403 {
            return Ok(Outcome::Disabled);
        }
        let state: StateLite = json_reply(&reply)?;
        if !state.reminds() {
            ctx.sink.planned_session(epoch, None);
            return Ok(Outcome::Again(Some(INTERVAL)));
        }
        let reply = ctx.fetch.get(OVERVIEW_PATH).await?;
        if reply.status == 403 {
            ctx.sink.planned_session(epoch, None);
            return Ok(Outcome::Again(Some(INTERVAL)));
        }
        if !(200..300).contains(&reply.status) {
            // A 401 or 429 is told apart there; anything else fails.
            json_reply::<serde_json::Value>(&reply)?;
        }
        ctx.sink.planned_session(epoch, next_session(&reply.body)?);
        Ok(Outcome::Again(Some(INTERVAL)))
    }
}

impl PollTarget for LearningTarget {
    fn feature(&self) -> &'static str {
        "learning_assistant"
    }

    fn poll<'a>(&'a self, ctx: &'a Ctx<'a>) -> BoxFuture<'a, Result<Outcome, PollError>> {
        Box::pin(self.run(ctx))
    }

    fn disabled(&self, sink: &dyn crate::poller::Sink) {
        sink.planned_session(u64::MAX, None);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    use crate::dictation::catalog::DictationConfig;
    use crate::folders::tests::TempDir;
    use crate::poller::{Fetch, FetchError, Reply, Sink};
    use crate::store::tests::store_in;
    use tokio::sync::oneshot::error::TryRecvError;

    const T: &str = "2026-12-14T09:30:00Z";
    const T_MS: u64 = 1_797_240_600_000;

    #[test]
    fn timestamps_parse_with_offsets_and_fractions() {
        assert_eq!(parse_timestamp(T), Some(T_MS));
        assert_eq!(parse_timestamp("2026-12-14T10:30:00+01:00"), Some(T_MS));
        assert_eq!(parse_timestamp("2026-12-14T04:30:00-05:00"), Some(T_MS));
        assert_eq!(parse_timestamp("2026-12-14T09:30:00.250Z"), Some(T_MS + 250));
        assert_eq!(parse_timestamp("2026-12-14T09:30:00.5+00:00"), Some(T_MS + 500));
        assert_eq!(parse_timestamp("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(parse_timestamp("2024-02-29T12:00:00Z"), Some(1_709_208_000_000));
        for bad in [
            "",
            "2026-12-14",
            "2026-13-01T00:00:00Z",
            "2026-12-14T25:00:00Z",
            "heute",
            "2026-12-14T09:30Z",
        ] {
            assert_eq!(parse_timestamp(bad), None, "{bad:?}");
        }
        assert_eq!(parse_timestamp("1969-12-31T23:59:59Z"), None);
    }

    #[test]
    fn timestamps_outside_1970_to_9999_are_refused_without_overflow() {
        assert_eq!(parse_timestamp("9999-12-31T23:59:59.999Z"), Some(253_402_300_799_999));
        assert_eq!(parse_timestamp("9999-12-31T23:59:59-23:59"), Some(253_402_387_139_000));
        assert_eq!(parse_timestamp("1970-01-01T00:30:00+01:00"), None, "before 1970 in UTC");
        assert_eq!(parse_timestamp("1970-01-01T00:00:00.001Z"), Some(1));
        for bad in [
            "0000-01-01T00:00:00Z",
            "1969-12-31T23:59:59Z",
            "10000-01-01T00:00:00Z",
            "99999999999-01-01T00:00:00Z",
            "9223372036854775807-12-31T23:59:59Z",
            "99999999999999999999-01-01T00:00:00Z",
            "2026-012-14T09:30:00Z",
            "2026-12-14T09:30:00+0001:00",
            "2026-12-14T0000009:30:00Z",
            "2026-12-14T09:30:00.12a4Z",
        ] {
            assert_eq!(parse_timestamp(bad), None, "{bad:?}");
        }
        assert_eq!(parse_timestamp("2026-12-14T09:30:00.123456789Z"), Some(T_MS + 123));
    }

    #[test]
    fn a_start_slept_through_is_not_announced() {
        let minute = 60_000;
        assert_eq!(look(T_MS, T_MS - 90 * minute), Look::Sleep(Duration::from_secs(60)));
        assert_eq!(look(T_MS, T_MS - 5_000), Look::Sleep(Duration::from_secs(5)));
        assert_eq!(look(T_MS, T_MS), Look::Toast);
        assert_eq!(look(T_MS, T_MS + 2 * minute), Look::Toast);
        assert_eq!(look(T_MS, T_MS + 2 * minute + 1), Look::Missed);
        assert_eq!(look(T_MS, T_MS + 4 * 60 * minute), Look::Missed, "opened four hours late");
    }

    #[test]
    fn labels_lose_controls_and_bidi_overrides_and_are_clipped() {
        assert_eq!(clean_label("Kap\u{0}itel\u{7}  3\r\n"), "Kapitel 3");
        assert_eq!(clean_label("\u{202E}gnp.exe\u{202C} \u{2066}x\u{2069}"), "gnp.exe x");
        assert_eq!(clean_label("\u{1b}[31m rot"), "[31m rot");
        assert_eq!(clean_label("\u{202E}"), "");
        assert_eq!(clean_label(&"ä".repeat(200)).chars().count(), LABEL_MAX_CHARS);
    }

    #[tokio::test]
    async fn a_reschedule_aborts_the_waiting_task() {
        let reminder = SessionReminder::default();
        let next = session("Kapitel 3", T_MS);
        // A stand-in task that only waits; its sender drops when it is aborted.
        let start = |gone: tokio::sync::oneshot::Sender<()>| {
            move |_generation: u64, wait: Duration, _session: PlannedSession| {
                JoinHandle::Tokio(tokio::spawn(async move {
                    let _gone = gone;
                    tokio::time::sleep(wait).await;
                }))
            }
        };
        let (first_tx, first_rx) = tokio::sync::oneshot::channel();
        reminder.reschedule(Some(next.clone()), T_MS - 3_600_000, start(first_tx));
        let (second_tx, mut second_rx) = tokio::sync::oneshot::channel();
        reminder.reschedule(Some(next), T_MS - 3_600_000, start(second_tx));
        assert!(first_rx.await.is_err(), "the first task was aborted");
        assert!(second_rx.try_recv().is_err_and(|e| e == TryRecvError::Empty), "the second waits");

        // Turned off (or nothing planned): the waiting one stops, none starts.
        reminder.reschedule(None, T_MS, |_, _, _| unreachable!("nothing to wait for"));
        assert!(second_rx.await.is_err(), "the second task was aborted");
        assert!(lock(&reminder.state).task.is_none());
    }

    fn session(label: &str, starts_at_ms: u64) -> PlannedSession {
        PlannedSession { label: label.into(), starts_at_ms }
    }

    #[test]
    fn the_wait_runs_to_the_start_once() {
        let next = session("Kapitel 3", T_MS);
        assert_eq!(wait_for(Some(&next), None, T_MS - 90_000), Some(Duration::from_secs(90)));
        assert_eq!(wait_for(Some(&next), None, T_MS), None, "it starts now: too late");
        assert_eq!(wait_for(Some(&next), None, T_MS + 1), None, "passed while closed");
        assert_eq!(wait_for(None, None, 0), None);
        let fired = next.key();
        assert_eq!(wait_for(Some(&next), Some(&fired), T_MS - 1000), None, "toasted already");
        // A session moved to another time is a new one.
        let moved = session("Kapitel 3", T_MS + 60_000);
        assert_eq!(wait_for(Some(&moved), Some(&fired), T_MS), Some(Duration::from_secs(60)));
    }

    #[test]
    fn the_next_session_comes_from_the_overview() {
        let body = serde_json::json!({"success": true, "next_session": {
            "label": "  Kapitel   3 ", "project": "mathe", "starts_at": T,
            "ends_at": "2026-12-14T10:15:00Z", "minutes": 45, "today": true}});
        let parsed = next_session(body.to_string().as_bytes());
        assert_eq!(parsed, Ok(Some(session("Kapitel 3", T_MS))));
        let none = serde_json::json!({"success": true, "next_session": null});
        assert_eq!(next_session(none.to_string().as_bytes()), Ok(None));
        let odd = serde_json::json!({"next_session": {"label": "x", "starts_at": "bald"}});
        assert_eq!(next_session(odd.to_string().as_bytes()), Ok(None));
        assert_eq!(next_session(b"<html>"), Err(PollError::Failed));
    }

    fn state(value: &serde_json::Value) -> StateLite {
        serde_json::from_value(value.clone()).unwrap_or_else(|e| panic!("{e}"))
    }

    #[test]
    fn reminders_follow_the_servers_switches() {
        let on = serde_json::json!({"set_up": true, "active": true, "paused": false,
            "switches": {"session_reminders_enabled": true}, "site": {"reminders": true}});
        assert!(state(&on).reminds());
        let unnamed = serde_json::json!({"set_up": true, "active": true, "paused": false});
        assert!(state(&unnamed).reminds(), "a switch not sent counts as on");
        for (field, value) in [
            ("set_up", serde_json::json!(false)),
            ("active", serde_json::json!(false)),
            ("paused", serde_json::json!(true)),
            ("switches", serde_json::json!({"session_reminders_enabled": false})),
            ("site", serde_json::json!({"reminders": false})),
        ] {
            let mut off = on.clone();
            off[field] = value;
            assert!(!state(&off).reminds(), "{field}");
        }
    }

    #[test]
    fn the_toast_names_the_session_and_opens_the_view() {
        let toast = toast_for(&session("Kapitel 3", T_MS), false);
        assert_eq!(toast.title, "Lerneinheit beginnt");
        assert_eq!(toast.body, "„Kapitel 3“ beginnt jetzt.");
        assert_eq!(toast.action.as_deref(), Some(LEARNING_ROUTE));
        assert_eq!(toast_for(&session("", T_MS), true).title, "Study session starts");
    }

    // ---- The target against a scripted platform ----

    #[derive(Default)]
    struct Script {
        answers: Vec<(&'static str, u16, String)>,
        seen: Mutex<Vec<String>>,
    }

    impl Fetch for Script {
        fn get<'a>(&'a self, path: &'a str) -> BoxFuture<'a, Result<Reply, FetchError>> {
            lock(&self.seen).push(path.to_owned());
            let found = self.answers.iter().find(|(p, _, _)| *p == path);
            let reply = found.map_or(
                Reply { status: 404, retry_after: None, body: Vec::new() },
                |(_, status, body)| Reply {
                    status: *status,
                    retry_after: None,
                    body: body.clone().into_bytes(),
                },
            );
            Box::pin(async move { Ok(reply) })
        }
    }

    #[derive(Default)]
    struct Handed(Mutex<Vec<(u64, Option<PlannedSession>)>>);

    impl Sink for Handed {
        fn toast(&self, _toast: Toast) {}
        fn unread(&self, _count: Option<u32>) {}
        fn dictation_config(&self, _epoch: u64, _config: Option<DictationConfig>) {}
        fn planned_session(&self, epoch: u64, session: Option<PlannedSession>) {
            lock(&self.0).push((epoch, session));
        }
    }

    const STATE_ON: &str = r#"{"success": true, "set_up": true, "active": true, "paused": false,
        "switches": {"session_reminders_enabled": true}, "site": {"reminders": true}}"#;

    fn overview() -> String {
        serde_json::json!({"success": true, "next_session": {"label": "Kapitel 3",
            "project": "", "starts_at": T, "ends_at": T, "minutes": 45, "today": true}})
        .to_string()
    }

    async fn run(
        answers: Vec<(&'static str, u16, String)>,
    ) -> (Result<Outcome, PollError>, Script, Handed, u64) {
        let dir = TempDir::new();
        let store = store_in(&dir.0);
        let fetch = Script { answers, ..Script::default() };
        let sink = Handed::default();
        let outcome = {
            let ctx = Ctx { fetch: &fetch, store: &store, sink: &sink };
            LearningTarget.run(&ctx).await
        };
        (outcome, fetch, sink, store.epoch())
    }

    #[tokio::test]
    async fn each_poll_hands_on_the_next_session() {
        let (outcome, fetch, sink, epoch) =
            run(vec![(STATE_PATH, 200, STATE_ON.into()), (OVERVIEW_PATH, 200, overview())]).await;
        assert_eq!(outcome, Ok(Outcome::Again(Some(INTERVAL))));
        assert_eq!(*lock(&fetch.seen), [STATE_PATH, OVERVIEW_PATH]);
        assert_eq!(*lock(&sink.0), [(epoch, Some(session("Kapitel 3", T_MS)))]);
    }

    #[tokio::test]
    async fn switched_off_reminders_clear_the_toast_without_reading_the_overview() {
        let paused = STATE_ON.replace(r#""paused": false"#, r#""paused": true"#);
        let (outcome, fetch, sink, epoch) = run(vec![(STATE_PATH, 200, paused)]).await;
        assert_eq!(outcome, Ok(Outcome::Again(Some(INTERVAL))));
        assert_eq!(*lock(&fetch.seen), [STATE_PATH]);
        assert_eq!(*lock(&sink.0), [(epoch, None)]);
    }

    #[tokio::test]
    async fn a_403_turns_the_target_off_and_errors_back_off() {
        let (outcome, _, sink, _) = run(vec![(STATE_PATH, 403, "{}".into())]).await;
        assert_eq!(outcome, Ok(Outcome::Disabled));
        assert!(lock(&sink.0).is_empty());

        let (outcome, _, sink, _) =
            run(vec![(STATE_PATH, 200, STATE_ON.into()), (OVERVIEW_PATH, 500, "{}".into())]).await;
        assert_eq!(outcome, Err(PollError::Failed));
        assert!(lock(&sink.0).is_empty(), "a failed read keeps what was scheduled");

        let (outcome, _, _, _) = run(vec![(STATE_PATH, 401, "{}".into())]).await;
        assert_eq!(outcome, Err(PollError::SignedOut));
    }
}
