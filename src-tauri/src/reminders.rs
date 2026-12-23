//! Nib's appointment reminders: before an appointment from the person's
//! calendar, and at its start, Nib says so in its speech bubble (or a toast
//! while Nib's desktop window is closed).
//!
//! - **What is read.** While `features.calendar_reminders` is on, the
//!   poller's [`CalendarTarget`] reads the appointments of the next
//!   [`HOURS`] hours (`GET /api/v1/calendar/upcoming/`, `listUpcomingAppointments`)
//!   every [`INTERVAL`], but only while the person turned reminders on
//!   (`settings.nib_pet_reminders`, [`nib_pet::reminder_lead`]); otherwise
//!   it asks nothing. A `pending` answer (a connected calendar not cached
//!   yet) is asked again once with `refresh_calendar=true`, and not again
//!   until an answer was complete. `403` and the switch going off drop
//!   everything scheduled.
//! - **When.** Two moments per appointment: the lead time before its start
//!   (the person's 5, 10, 15 or 30 minutes) and its start (a bubble that
//!   waits for the person). A moment that passed more than [`GRACE`] ago
//!   (the app was closed, the PC slept) is skipped, except the start, which
//!   may still come while the appointment runs. **All-day appointments are
//!   skipped**: a bubble at midnight helps nobody, and the calendar page
//!   shows them.
//! - **Once.** Each id and moment fires once. The fired set is kept in the
//!   local store as [`FIRED_KEY`] (a namespace the web view cannot read),
//!   pruned once an appointment has ended, so a restart repeats nothing.
//!   The store is wiped on sign-out; [`shutdown`] drops the schedule.
//! - **Titles** stay in the core: they reach Nib's window only through
//!   `nib_pet_bubble` (a command), and the toast. The app has no calendar
//!   page, so a reminder has no action.
//! - **Time** is the wall clock, looked at least every [`STEP`], so a PC
//!   that slept catches up at once instead of waiting out a long sleep.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::async_runtime::JoinHandle;
use tauri::{AppHandle, Manager, Runtime};

use crate::learning::parse_timestamp;
use crate::nib_pet::{self, clean_text, Say};
use crate::notify::{self, Toast};
use crate::poller::{json_reply, BoxFuture, Ctx, Outcome, PollError, PollTarget, Reply, Sink};
use crate::store::AppStore;

/// `listUpcomingAppointments`.
pub const UPCOMING_PATH: &str = "api/v1/calendar/upcoming/";
/// How far ahead to read: well past the longest lead time, so an offline
/// spell does not lose the next appointments.
pub const HOURS: u32 = 6;
/// How often the appointments are read while reminders are on.
pub const INTERVAL: Duration = Duration::from_secs(5 * 60);
/// The ids and moments already announced (core-only namespace).
pub const FIRED_KEY: &str = "reminders.fired";
/// A moment may come this late (the scheduler's step, a busy PC).
pub const GRACE: Duration = Duration::from_secs(60);
/// The longest the scheduler sleeps before it looks at the clock again.
pub const STEP: Duration = Duration::from_secs(60);
/// Longest id kept; a longer one is no id this route sends.
const ID_MAX_CHARS: usize = 128;
/// Most fired entries kept (oldest dropped first).
const FIRED_MAX: usize = 256;

const MS_PER_MINUTE: u64 = 60_000;

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
}

fn grace_ms() -> u64 {
    u64::try_from(GRACE.as_millis()).unwrap_or(u64::MAX)
}

// ---- Wire shapes (only the fields read) -----------------------------------

#[derive(Debug, Deserialize)]
struct WireAppointment {
    id: String,
    #[serde(default)]
    title: String,
    start: String,
    end: String,
    #[serde(default)]
    all_day: bool,
}

#[derive(Debug, Deserialize)]
struct WireUpcoming {
    #[serde(default)]
    appointments: Vec<WireAppointment>,
    #[serde(default)]
    pending: bool,
}

/// A timed appointment, as the scheduler needs it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Appointment {
    pub id: String,
    /// Cleaned for a bubble or toast; empty when it has none.
    pub title: String,
    pub start_ms: u64,
    /// Never before `start_ms`.
    pub end_ms: u64,
}

/// The answer's timed appointments and whether a calendar is still
/// `pending`. All-day ones, empty or overlong ids and times that are no
/// timestamps are left out.
pub fn parse_upcoming(body: &[u8]) -> Result<(Vec<Appointment>, bool), PollError> {
    let wire: WireUpcoming = serde_json::from_slice(body).map_err(|_| PollError::Failed)?;
    let appointments = wire
        .appointments
        .into_iter()
        .filter(|a| !a.all_day && !a.id.is_empty() && a.id.chars().count() <= ID_MAX_CHARS)
        .filter_map(|a| {
            let start_ms = parse_timestamp(&a.start)?;
            let end_ms = parse_timestamp(&a.end)?.max(start_ms);
            let title = clean_text(&a.title).unwrap_or_default();
            Some(Appointment { id: a.id, title, start_ms, end_ms })
        })
        .collect();
    Ok((appointments, wire.pending))
}

// ---- When and once ------------------------------------------------------------

/// Which of an appointment's two reminders.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Moment {
    /// The lead time before the start.
    Lead,
    Start,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct FiredEntry {
    pub id: String,
    pub moment: Moment,
    /// Kept until then (the appointment's end, plus grace).
    pub until_ms: u64,
}

/// What has been announced; kept as [`FIRED_KEY`].
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Fired(pub Vec<FiredEntry>);

impl Fired {
    pub fn contains(&self, id: &str, moment: Moment) -> bool {
        self.0.iter().any(|e| e.id == id && e.moment == moment)
    }

    pub fn add(&mut self, appointment: &Appointment, moment: Moment) {
        if self.contains(&appointment.id, moment) {
            return;
        }
        self.0.push(FiredEntry {
            id: appointment.id.clone(),
            moment,
            until_ms: appointment.end_ms.saturating_add(grace_ms()),
        });
        if self.0.len() > FIRED_MAX {
            let extra = self.0.len() - FIRED_MAX;
            self.0.drain(..extra);
        }
    }

    /// Drops what has ended; `true` when something went.
    pub fn prune(&mut self, now_ms: u64) -> bool {
        let before = self.0.len();
        self.0.retain(|e| e.until_ms >= now_ms);
        self.0.len() != before
    }
}

/// A reminder whose time has come.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Due {
    pub appointment: Appointment,
    pub moment: Moment,
    /// Minutes until the start, as the bubble says it (0 at the start).
    pub minutes: u32,
}

/// From when to until when a moment may fire, Unix ms.
fn window(appointment: &Appointment, moment: Moment, lead_minutes: u32) -> (u64, u64) {
    let start = appointment.start_ms;
    match moment {
        Moment::Lead => {
            let at = start.saturating_sub(u64::from(lead_minutes) * MS_PER_MINUTE);
            // Once the start is there, the start's own bubble speaks.
            (at, at.saturating_add(grace_ms()).min(start))
        }
        // While it runs, the start may still be told.
        Moment::Start => (start, start.saturating_add(grace_ms()).max(appointment.end_ms)),
    }
}

const MOMENTS: [Moment; 2] = [Moment::Lead, Moment::Start];

/// What fires now: not fired yet, inside its window. Lead before start.
pub fn due_now(
    appointments: &[Appointment],
    lead_minutes: u32,
    fired: &Fired,
    now_ms: u64,
) -> Vec<Due> {
    let mut due = Vec::new();
    for appointment in appointments {
        for moment in MOMENTS {
            let (from, until) = window(appointment, moment, lead_minutes);
            let open = match moment {
                Moment::Lead => from <= now_ms && now_ms < until,
                Moment::Start => from <= now_ms && now_ms <= until,
            };
            if open && !fired.contains(&appointment.id, moment) {
                let minutes = match moment {
                    Moment::Lead => {
                        let left = appointment.start_ms.saturating_sub(now_ms);
                        u32::try_from(left.div_ceil(MS_PER_MINUTE)).unwrap_or(u32::MAX).max(1)
                    }
                    Moment::Start => 0,
                };
                due.push(Due { appointment: appointment.clone(), moment, minutes });
            }
        }
    }
    due
}

/// When the next moment opens, `None` when none is ahead.
pub fn next_at(
    appointments: &[Appointment],
    lead_minutes: u32,
    fired: &Fired,
    now_ms: u64,
) -> Option<u64> {
    appointments
        .iter()
        .flat_map(|a| MOMENTS.map(|m| (a, m)))
        .filter(|(a, m)| !fired.contains(&a.id, *m))
        .map(|(a, m)| window(a, m, lead_minutes).0)
        .filter(|at| *at > now_ms)
        .min()
}

/// The toast while Nib's window is closed, in the person's language.
pub fn toast_for(due: &Due, english: bool) -> Toast {
    let title = &due.appointment.title;
    let n = due.minutes;
    let body = match (english, title.is_empty(), n) {
        (false, true, 0) => "Ein Termin beginnt jetzt.".to_owned(),
        (false, true, 1) => "In 1 Minute beginnt ein Termin.".to_owned(),
        (false, true, _) => format!("In {n} Minuten beginnt ein Termin."),
        (false, false, 0) => format!("„{title}“ beginnt jetzt."),
        (false, false, 1) => format!("„{title}“ beginnt in 1 Minute."),
        (false, false, _) => format!("„{title}“ beginnt in {n} Minuten."),
        (true, true, 0) => "An appointment starts now.".to_owned(),
        (true, true, 1) => "An appointment starts in 1 minute.".to_owned(),
        (true, true, _) => format!("An appointment starts in {n} minutes."),
        (true, false, 0) => format!("“{title}” starts now."),
        (true, false, 1) => format!("“{title}” starts in 1 minute."),
        (true, false, _) => format!("“{title}” starts in {n} minutes."),
    };
    let heading = if english { "Appointment" } else { "Termin" };
    Toast { title: heading.to_owned(), body, action: None }
}

// ---- The scheduler ------------------------------------------------------------

#[derive(Default)]
struct State {
    /// Bumped on every reschedule; an older task stays quiet.
    generation: u64,
    task: Option<JoinHandle<()>>,
}

/// Managed state: at most one task waiting for the next reminder.
#[derive(Clone, Default)]
pub struct Reminders {
    state: Arc<Mutex<State>>,
}

impl Reminders {
    /// Replaces the schedule with `appointments` (`None`: nothing). `epoch`
    /// is the store's when they were read; a sign-out since drops them.
    pub fn schedule<R: Runtime>(
        &self,
        app: &AppHandle<R>,
        epoch: u64,
        appointments: Option<Vec<Appointment>>,
    ) {
        let mut state = lock(&self.state);
        state.generation = state.generation.wrapping_add(1);
        if let Some(task) = state.task.take() {
            task.abort();
        }
        let Some(appointments) = appointments.filter(|list| !list.is_empty()) else { return };
        let generation = state.generation;
        let reminders = self.clone();
        let app = app.clone();
        state.task = Some(tauri::async_runtime::spawn(async move {
            while let Some(wait) = reminders.look(&app, generation, epoch, &appointments) {
                tokio::time::sleep(wait).await;
            }
        }));
    }

    /// Drops the schedule (sign-out, the switch or the setting off).
    pub fn clear(&self) {
        let mut state = lock(&self.state);
        state.generation = state.generation.wrapping_add(1);
        if let Some(task) = state.task.take() {
            task.abort();
        }
    }

    /// One look at the clock: announces what is due, answers how long to
    /// sleep (`None`: stop).
    fn look<R: Runtime>(
        &self,
        app: &AppHandle<R>,
        generation: u64,
        epoch: u64,
        appointments: &[Appointment],
    ) -> Option<Duration> {
        if lock(&self.state).generation != generation {
            return None;
        }
        let store = app.try_state::<AppStore>()?;
        if store.epoch() != epoch || !store.is_bound() {
            return None;
        }
        let lead = nib_pet::reminder_lead(&store)?;
        let now = now_ms();
        let mut fired = store.read::<Fired>(FIRED_KEY).unwrap_or_default();
        let mut changed = fired.prune(now);
        let english = store.account().is_some_and(|a| a.locale.starts_with("en"));
        let due = due_now(appointments, lead, &fired, now);
        for (due, to_nib) in to_announce(due) {
            announce(app, &due, to_nib, english);
            fired.add(&due.appointment, due.moment);
            changed = true;
        }
        if changed {
            if let Err(error) = store.set(FIRED_KEY, &fired) {
                log::warn!("cannot keep the announced reminders: {error}");
            }
        }
        let next = next_at(appointments, lead, &fired, now)?;
        Some(Duration::from_millis(next - now).min(STEP))
    }
}

/// What is due in one look, each with whether Nib may say it. Nib shows one
/// bubble at a time, so it gets one, a start before a lead time (only the
/// start's bubble waits for the person); the others are toasts.
fn to_announce(mut due: Vec<Due>) -> impl Iterator<Item = (Due, bool)> {
    due.sort_by_key(|d| d.moment != Moment::Start);
    due.into_iter().enumerate().map(|(index, d)| (d, index == 0))
}

/// Nib says it when `to_nib`; with its window closed or a bubble waiting,
/// and for the others, a toast does.
fn announce<R: Runtime>(app: &AppHandle<R>, due: &Due, to_nib: bool, english: bool) {
    let say = Say::reminder(&due.appointment.title, due.minutes, None);
    if to_nib && nib_pet::say(app, say) {
        return;
    }
    if let Err(error) = notify::notify(app, &toast_for(due, english)) {
        log::warn!("cannot raise the appointment's toast: {error}");
    }
}

/// Sign-out: nothing scheduled any more (the store, with the fired set, is wiped).
pub fn shutdown<R: Runtime>(app: &AppHandle<R>) {
    if let Some(reminders) = app.try_state::<Reminders>() {
        reminders.clear();
    }
}

// ---- The poll target ------------------------------------------------------------

/// Reads the upcoming appointments while `features.calendar_reminders` is on
/// and the person turned reminders on.
#[derive(Default)]
pub struct CalendarTarget {
    /// A `pending` answer was asked again with `refresh_calendar=true`;
    /// not again until an answer was complete.
    refreshed: AtomicBool,
}

/// A 2xx answer's appointments; a 401 or 429 is told apart, anything else fails.
fn read_upcoming(reply: &Reply) -> Result<(Vec<Appointment>, bool), PollError> {
    if !(200..300).contains(&reply.status) {
        json_reply::<serde_json::Value>(reply)?;
    }
    parse_upcoming(&reply.body)
}

fn upcoming_path(refresh: bool) -> String {
    let refresh = if refresh { "&refresh_calendar=true" } else { "" };
    format!("{UPCOMING_PATH}?hours={HOURS}{refresh}")
}

impl CalendarTarget {
    async fn run(&self, ctx: &Ctx<'_>) -> Result<Outcome, PollError> {
        let epoch = ctx.store.epoch();
        if nib_pet::reminder_lead(ctx.store).is_none() {
            ctx.sink.appointments(epoch, None);
            return Ok(Outcome::Again(Some(INTERVAL)));
        }
        let reply = ctx.fetch.get(&upcoming_path(false)).await?;
        if reply.status == 403 {
            return Ok(Outcome::Disabled);
        }
        let (appointments, pending) = read_upcoming(&reply)?;
        if !pending {
            self.refreshed.store(false, Ordering::SeqCst);
            ctx.sink.appointments(epoch, Some(appointments));
            return Ok(Outcome::Again(Some(INTERVAL)));
        }
        // What is cached reminds already; the refresh may add to it.
        ctx.sink.appointments(epoch, Some(appointments));
        if self.refreshed.swap(true, Ordering::SeqCst) {
            return Ok(Outcome::Again(Some(INTERVAL)));
        }
        let reply = ctx.fetch.get(&upcoming_path(true)).await?;
        if reply.status == 403 {
            return Ok(Outcome::Disabled);
        }
        let (appointments, _) = read_upcoming(&reply)?;
        ctx.sink.appointments(epoch, Some(appointments));
        Ok(Outcome::Again(Some(INTERVAL)))
    }
}

impl PollTarget for CalendarTarget {
    fn feature(&self) -> &'static str {
        "calendar_reminders"
    }

    fn poll<'a>(&'a self, ctx: &'a Ctx<'a>) -> BoxFuture<'a, Result<Outcome, PollError>> {
        Box::pin(self.run(ctx))
    }

    fn disabled(&self, sink: &dyn Sink) {
        self.refreshed.store(false, Ordering::SeqCst);
        sink.appointments(u64::MAX, None);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    use crate::dictation::catalog::DictationConfig;
    use crate::error::AppResult;
    use crate::folders::tests::TempDir;
    use crate::poller::{Fetch, FetchError};
    use crate::store::tests::store_in;

    const T0: u64 = 1_797_240_600_000; // 2026-12-14T09:30:00Z
    const MIN: u64 = 60_000;

    fn appointment(id: &str, start_ms: u64, minutes: u64) -> Appointment {
        Appointment {
            id: id.into(),
            title: "Seminar".into(),
            start_ms,
            end_ms: start_ms + minutes * MIN,
        }
    }

    fn fired_moments(due: &[Due]) -> Vec<(&str, Moment, u32)> {
        due.iter().map(|d| (d.appointment.id.as_str(), d.moment, d.minutes)).collect()
    }

    #[test]
    fn parses_timed_appointments_and_skips_all_day_ones() -> Result<(), PollError> {
        let body = serde_json::json!({
            "success": true,
            "appointments": [
                { "id": "a1", "title": "  Seminar\nStatistik ", "start": "2026-12-14T09:30:00Z",
                  "end": "2026-12-14T11:00:00Z", "all_day": false, "location": "HS 1" },
                { "id": "d1", "title": "Exkursion", "start": "2026-12-14T23:00:00Z",
                  "end": "2026-12-15T23:00:00Z", "all_day": true },
                { "id": "", "title": "no id", "start": "2026-12-14T09:30:00Z",
                  "end": "2026-12-14T09:30:00Z", "all_day": false },
                { "id": "b1", "title": "bad", "start": "morgen", "end": "morgen", "all_day": false },
                { "id": "c1", "title": "", "start": "2026-12-14T10:00:00Z",
                  "end": "2026-12-14T09:00:00Z", "all_day": false }
            ],
            "truncated": false,
            "pending": true
        });
        let (list, pending) = parse_upcoming(body.to_string().as_bytes())?;
        assert!(pending);
        assert_eq!(
            list,
            [
                Appointment {
                    id: "a1".into(),
                    title: "Seminar Statistik".into(),
                    start_ms: T0,
                    end_ms: T0 + 90 * MIN
                },
                Appointment {
                    id: "c1".into(),
                    title: String::new(),
                    start_ms: T0 + 30 * MIN,
                    end_ms: T0 + 30 * MIN
                },
            ],
            "all-day ones are skipped; an end before the start is the start"
        );
        Ok(())
    }

    #[test]
    fn appointments_due_together_are_all_announced() {
        let list = [appointment("soon", T0 + 10 * MIN, 60), appointment("now", T0, 60)];
        let due = due_now(&list, 10, &Fired::default(), T0);
        let announced: Vec<_> =
            to_announce(due).map(|(d, to_nib)| (d.appointment.id, to_nib)).collect();
        assert_eq!(
            announced,
            [("now".to_owned(), true), ("soon".to_owned(), false)],
            "Nib gets the start, the other is a toast"
        );
    }

    #[test]
    fn reminds_at_the_lead_time_and_at_the_start_once_each() {
        let list = [appointment("a1", T0, 60)];
        let mut fired = Fired::default();
        assert!(due_now(&list, 10, &fired, T0 - 11 * MIN).is_empty());
        assert_eq!(next_at(&list, 10, &fired, T0 - 11 * MIN), Some(T0 - 10 * MIN));

        let lead = due_now(&list, 10, &fired, T0 - 10 * MIN);
        assert_eq!(fired_moments(&lead), [("a1", Moment::Lead, 10)]);
        fired.add(&list[0], Moment::Lead);
        assert!(due_now(&list, 10, &fired, T0 - 10 * MIN + 1000).is_empty(), "once");
        assert_eq!(next_at(&list, 10, &fired, T0 - 9 * MIN), Some(T0));

        let start = due_now(&list, 10, &fired, T0);
        assert_eq!(fired_moments(&start), [("a1", Moment::Start, 0)]);
        fired.add(&list[0], Moment::Start);
        assert!(due_now(&list, 10, &fired, T0 + 1000).is_empty());
        assert_eq!(next_at(&list, 10, &fired, T0 + 1000), None, "nothing left");
    }

    #[test]
    fn a_late_look_says_the_minutes_that_are_left() {
        let list = [appointment("a1", T0, 60)];
        let due = due_now(&list, 15, &Fired::default(), T0 - 15 * MIN + 30_000);
        assert_eq!(fired_moments(&due), [("a1", Moment::Lead, 15)], "14.5 minutes round up");
    }

    #[test]
    fn a_moment_long_past_is_skipped_but_the_start_while_it_runs() {
        let list = [appointment("a1", T0, 60)];
        let fired = Fired::default();
        // The app starts 5 minutes before: the lead time passed 5 minutes ago.
        assert!(due_now(&list, 10, &fired, T0 - 5 * MIN).is_empty());
        assert_eq!(next_at(&list, 10, &fired, T0 - 5 * MIN), Some(T0));
        // It starts 20 minutes into the appointment: the start is still told.
        let running = due_now(&list, 10, &fired, T0 + 20 * MIN);
        assert_eq!(fired_moments(&running), [("a1", Moment::Start, 0)]);
        // After its end (and the grace): nothing.
        assert!(due_now(&list, 10, &fired, T0 + 61 * MIN + 1).is_empty());

        // Without an end, the start has only its grace.
        let short = [appointment("b1", T0, 0)];
        assert_eq!(due_now(&short, 10, &fired, T0 + MIN).len(), 1);
        assert!(due_now(&short, 10, &fired, T0 + MIN + 1).is_empty());
    }

    #[test]
    fn the_fired_set_is_pruned_after_the_end_and_capped() {
        let mut fired = Fired::default();
        fired.add(&appointment("a1", T0, 30), Moment::Lead);
        fired.add(&appointment("a1", T0, 30), Moment::Lead);
        fired.add(&appointment("b1", T0, 90), Moment::Start);
        assert_eq!(fired.0.len(), 2, "no duplicates");
        assert!(!fired.prune(T0 + 31 * MIN));
        assert!(fired.prune(T0 + 31 * MIN + 1), "a1 ended a minute ago");
        assert!(!fired.contains("a1", Moment::Lead));
        assert!(fired.contains("b1", Moment::Start));

        for n in 0..FIRED_MAX + 10 {
            fired.add(&appointment(&format!("x{n}"), T0, 10), Moment::Start);
        }
        assert_eq!(fired.0.len(), FIRED_MAX);
        assert!(!fired.contains("b1", Moment::Start), "the oldest went first");
    }

    #[test]
    fn the_fired_set_survives_a_restart_in_the_cores_namespace() -> AppResult<()> {
        let dir = TempDir::new();
        let store = store_in(&dir.0);
        store.bind_account(store.epoch(), "alice", "de");
        let mut fired = Fired::default();
        fired.add(&appointment("a1", T0, 30), Moment::Lead);
        store.set(FIRED_KEY, &fired)?;
        assert_eq!(store.read::<Fired>(FIRED_KEY), Some(fired.clone()));
        let list = [appointment("a1", T0, 30)];
        assert!(due_now(&list, 10, &fired, T0 - 10 * MIN).is_empty(), "not again after a restart");
        assert!(!crate::store::web_may_access(FIRED_KEY));
        Ok(())
    }

    #[test]
    fn toasts_speak_the_persons_language() {
        let due = |title: &str, minutes| Due {
            appointment: Appointment { title: title.into(), ..appointment("a1", T0, 30) },
            moment: if minutes == 0 { Moment::Start } else { Moment::Lead },
            minutes,
        };
        let de = toast_for(&due("Seminar", 10), false);
        assert_eq!(
            (de.title.as_str(), de.body.as_str()),
            ("Termin", "„Seminar“ beginnt in 10 Minuten.")
        );
        assert_eq!(toast_for(&due("Seminar", 0), false).body, "„Seminar“ beginnt jetzt.");
        assert_eq!(toast_for(&due("", 1), false).body, "In 1 Minute beginnt ein Termin.");
        assert_eq!(toast_for(&due("Seminar", 5), true).body, "“Seminar” starts in 5 minutes.");
        assert_eq!(toast_for(&due("", 0), true).body, "An appointment starts now.");
        assert_eq!(de.action, None, "the app has no calendar page");
    }

    // ---- The poll target ----

    #[derive(Default)]
    struct Script {
        replies: Mutex<Vec<Reply>>,
        asked: Mutex<Vec<String>>,
    }

    impl Fetch for Script {
        fn get<'a>(&'a self, path: &'a str) -> BoxFuture<'a, Result<Reply, FetchError>> {
            lock(&self.asked).push(path.to_owned());
            let reply = lock(&self.replies).pop();
            Box::pin(async move { reply.ok_or(FetchError::Offline) })
        }
    }

    fn reply(status: u16, body: &serde_json::Value) -> Reply {
        Reply {
            status,
            retry_after: Some(Duration::from_secs(90)),
            body: body.to_string().into_bytes(),
        }
    }

    fn upcoming(ids: &[&str], pending: bool) -> serde_json::Value {
        let appointments: Vec<_> = ids
            .iter()
            .map(|id| {
                serde_json::json!({ "id": id, "title": "Seminar", "start": "2026-12-14T09:30:00Z",
                                          "end": "2026-12-14T10:30:00Z", "all_day": false })
            })
            .collect();
        serde_json::json!({ "success": true, "appointments": appointments, "truncated": false, "pending": pending })
    }

    #[derive(Default)]
    struct Got(Mutex<Vec<Option<Vec<String>>>>);

    impl Sink for Got {
        fn toast(&self, _: Toast) {}
        fn unread(&self, _: Option<u32>) {}
        fn dictation_config(&self, _: u64, _: Option<DictationConfig>) {}
        fn appointments(&self, _: u64, list: Option<Vec<Appointment>>) {
            lock(&self.0).push(list.map(|l| l.into_iter().map(|a| a.id).collect()));
        }
    }

    fn got(sink: &Got) -> Vec<Option<Vec<String>>> {
        std::mem::take(&mut *lock(&sink.0))
    }

    fn ids(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| (*s).to_owned()).collect()
    }

    async fn poll(
        target: &CalendarTarget,
        script: &Script,
        store: &AppStore,
        sink: &Got,
    ) -> Result<Outcome, PollError> {
        target.run(&Ctx { fetch: script, store, sink }).await
    }

    fn signed_in(dir: &TempDir, reminders: bool) -> AppResult<AppStore> {
        let store = store_in(&dir.0);
        store.bind_account(store.epoch(), "alice", "de");
        store.set(nib_pet::REMINDERS_KEY, &reminders)?;
        Ok(store)
    }

    #[tokio::test]
    async fn asks_nothing_while_the_person_has_reminders_off() -> AppResult<()> {
        let dir = TempDir::new();
        let store = signed_in(&dir, false)?;
        let (target, script, sink) = (CalendarTarget::default(), Script::default(), Got::default());
        assert_eq!(poll(&target, &script, &store, &sink).await, Ok(Outcome::Again(Some(INTERVAL))));
        assert!(lock(&script.asked).is_empty());
        assert_eq!(got(&sink), [None], "and drops what was scheduled");
        Ok(())
    }

    #[tokio::test]
    async fn a_pending_calendar_is_refreshed_once() -> AppResult<()> {
        let dir = TempDir::new();
        let store = signed_in(&dir, true)?;
        let (target, script, sink) = (CalendarTarget::default(), Script::default(), Got::default());
        // Replies pop from the end.
        *lock(&script.replies) = vec![
            reply(200, &upcoming(&["a1", "b1"], false)),
            reply(200, &upcoming(&["a1"], true)),
            reply(200, &upcoming(&["a1", "b1"], true)),
            reply(200, &upcoming(&["a1"], true)),
        ];
        assert_eq!(poll(&target, &script, &store, &sink).await, Ok(Outcome::Again(Some(INTERVAL))));
        assert_eq!(got(&sink), [Some(ids(&["a1"])), Some(ids(&["a1", "b1"]))]);
        assert_eq!(
            std::mem::take(&mut *lock(&script.asked)),
            [
                "api/v1/calendar/upcoming/?hours=6",
                "api/v1/calendar/upcoming/?hours=6&refresh_calendar=true"
            ]
        );

        // Still pending at the next poll: no second refresh.
        poll(&target, &script, &store, &sink)
            .await
            .map_err(|e| crate::error::AppError::Internal(format!("{e:?}")))?;
        assert_eq!(
            std::mem::take(&mut *lock(&script.asked)),
            ["api/v1/calendar/upcoming/?hours=6"]
        );
        assert_eq!(got(&sink), [Some(ids(&["a1"]))]);

        // Complete again: a later pending one may be refreshed once more.
        poll(&target, &script, &store, &sink)
            .await
            .map_err(|e| crate::error::AppError::Internal(format!("{e:?}")))?;
        assert!(!target.refreshed.load(Ordering::SeqCst));
        Ok(())
    }

    #[tokio::test]
    async fn stops_on_403_and_waits_out_a_429() -> AppResult<()> {
        let dir = TempDir::new();
        let store = signed_in(&dir, true)?;
        let (target, script, sink) = (CalendarTarget::default(), Script::default(), Got::default());
        let refused =
            serde_json::json!({ "success": false, "code": "calendar_reminders_disabled" });
        *lock(&script.replies) = vec![reply(403, &refused), reply(429, &refused)];
        assert_eq!(
            poll(&target, &script, &store, &sink).await,
            Err(PollError::RateLimited(Some(Duration::from_secs(90))))
        );
        assert_eq!(poll(&target, &script, &store, &sink).await, Ok(Outcome::Disabled));
        target.disabled(&sink);
        assert_eq!(got(&sink), [None], "the schedule goes with the switch");
        Ok(())
    }
}
