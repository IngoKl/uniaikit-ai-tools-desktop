//! Nib's course-deadline reminder: when a deadline of a course falls
//! tomorrow or today, a toast says so („Kursfrist morgen: Statistik I“) and a
//! click opens the course.
//!
//! - **What is read.** While `features.courses` is on and the person turned
//!   Nib's reminders on (`settings.nib_pet_reminders`), the poller's
//!   [`CourseDeadlineTarget`] reads `GET /api/v1/courses/deadlines/?days=1`
//!   (`listCourseDeadlines`) every [`INTERVAL`]: the person's own deadlines
//!   with `days_left`, counted by the platform in its local days. Otherwise
//!   it asks nothing. `403` drops the target.
//! - **Once a day.** A deadline is told once when it is tomorrow and once
//!   when it is today. What was told is kept as [`TOLD_KEY`] (a namespace the
//!   web view cannot read), as `<course>|<date>|<days_left>`; entries of
//!   past dates are dropped. The store is wiped on sign-out, so a restart
//!   repeats nothing.
//! - **Toasts** follow the person's toast switch like every other toast.
//!   Their words are the core's, in the person's language; the platform's
//!   `label` is not used. A click opens `/kurse/<course>`.

use std::time::Duration;

use serde::Deserialize;

use crate::nib_pet;
use crate::notify::Toast;
use crate::poller::{json_reply, BoxFuture, Ctx, Outcome, PollError, PollTarget};

/// `listCourseDeadlines`: today and tomorrow.
pub const DEADLINES_PATH: &str = "api/v1/courses/deadlines/?days=1";
/// How often the deadlines are read while reminders are on.
pub const INTERVAL: Duration = Duration::from_secs(30 * 60);
/// What was already told (core-only namespace).
pub const TOLD_KEY: &str = "reminders.course_deadlines";
/// The most toasts one poll raises.
const MAX_TOASTS: usize = 3;

#[derive(Debug, Deserialize)]
pub struct WireDeadline {
    pub course_id: String,
    pub course_title: String,
    pub date: String,
    pub days_left: u32,
}

#[derive(Debug, Deserialize)]
struct WireDeadlines {
    deadlines: Vec<WireDeadline>,
}

/// The in-app route a click opens: the course.
pub fn route_for(course_id: &str) -> String {
    format!("/kurse/{course_id}")
}

fn told_key(deadline: &WireDeadline) -> String {
    format!("{}|{}|{}", deadline.course_id, deadline.date, deadline.days_left)
}

pub fn toast_for(deadline: &WireDeadline, english: bool) -> Toast {
    let when = deadline.days_left;
    let title = clip_title(&deadline.course_title);
    let (head, body) = if english {
        let day = if when == 0 { "today" } else { "tomorrow" };
        ("Course Deadline", format!("Course deadline {day}: {title}"))
    } else {
        let day = if when == 0 { "heute" } else { "morgen" };
        ("Kursfrist", format!("Kursfrist {day}: {title}"))
    };
    Toast { title: head.to_owned(), body, action: Some(route_for(&deadline.course_id)) }
}

fn clip_title(title: &str) -> String {
    let title = title.trim();
    if title.chars().count() <= 80 {
        return title.to_owned();
    }
    let mut clipped: String = title.chars().take(79).collect();
    clipped.push('…');
    clipped
}

/// The deadlines still to tell: today or tomorrow, not told yet, by date.
fn to_tell<'a>(deadlines: &'a [WireDeadline], told: &[String]) -> Vec<&'a WireDeadline> {
    deadlines
        .iter()
        .filter(|d| d.days_left <= 1 && !d.course_id.is_empty())
        .filter(|d| !told.contains(&told_key(d)))
        .collect()
}

/// Reminds once a day of the course deadlines that are tomorrow or today.
#[derive(Default)]
pub struct CourseDeadlineTarget;

impl CourseDeadlineTarget {
    async fn run(&self, ctx: &Ctx<'_>) -> Result<Outcome, PollError> {
        if nib_pet::reminder_lead(ctx.store).is_none() {
            return Ok(Outcome::Again(Some(INTERVAL)));
        }
        let reply = ctx.fetch.get(DEADLINES_PATH).await?;
        if reply.status == 403 {
            return Ok(Outcome::Disabled);
        }
        let wire: WireDeadlines = json_reply(&reply)?;
        let mut told = ctx.store.read::<Vec<String>>(TOLD_KEY).unwrap_or_default();
        let fresh = to_tell(&wire.deadlines, &told);
        if fresh.is_empty() {
            return Ok(Outcome::Again(Some(INTERVAL)));
        }
        for deadline in fresh.into_iter().take(MAX_TOASTS) {
            ctx.sink.toast(toast_for(deadline, ctx.english()));
            told.push(told_key(deadline));
        }
        // Keep only what the platform still lists (today and tomorrow), so
        // the list cannot grow and a past deadline is forgotten.
        told.retain(|key| wire.deadlines.iter().any(|d| told_key(d) == *key));
        if let Err(error) = ctx.store.set(TOLD_KEY, &told) {
            log::warn!("cannot keep the course-deadline reminders: {error}");
        }
        Ok(Outcome::Again(Some(INTERVAL)))
    }
}

impl PollTarget for CourseDeadlineTarget {
    fn feature(&self) -> &'static str {
        "courses"
    }

    fn poll<'a>(&'a self, ctx: &'a Ctx<'a>) -> BoxFuture<'a, Result<Outcome, PollError>> {
        Box::pin(self.run(ctx))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    use std::sync::{Mutex, PoisonError};

    use crate::dictation::catalog::DictationConfig;
    use crate::folders::tests::TempDir;
    use crate::poller::{Fetch, FetchError, Reply, Sink};
    use crate::store::tests::store_in;

    fn deadline(course: &str, date: &str, days_left: u32) -> WireDeadline {
        WireDeadline {
            course_id: course.into(),
            course_title: "Statistik I".into(),
            date: date.into(),
            days_left,
        }
    }

    #[test]
    fn the_toast_names_the_course_and_opens_it() {
        let de = toast_for(&deadline("c1", "2026-12-23", 1), false);
        assert_eq!(
            (de.title.as_str(), de.body.as_str()),
            ("Kursfrist", "Kursfrist morgen: Statistik I")
        );
        assert_eq!(de.action.as_deref(), Some("/kurse/c1"));
        assert!(crate::notify::valid_route("/kurse/c1"));
        assert_eq!(toast_for(&deadline("c1", "d", 0), false).body, "Kursfrist heute: Statistik I");
        assert_eq!(
            toast_for(&deadline("c1", "d", 0), true).body,
            "Course deadline today: Statistik I"
        );
        assert_eq!(
            toast_for(&deadline("c1", "d", 1), true).body,
            "Course deadline tomorrow: Statistik I"
        );
    }

    #[test]
    fn only_today_and_tomorrow_that_are_not_told_yet_are_due() {
        let all = [deadline("a", "d1", 0), deadline("b", "d2", 1), deadline("c", "d3", 3)];
        assert_eq!(to_tell(&all, &[]).len(), 2);
        let told = vec!["a|d1|0".to_owned()];
        let left = to_tell(&all, &told);
        assert_eq!(left.len(), 1);
        assert_eq!(left[0].course_id, "b");
    }

    struct Script(Mutex<Vec<(u16, String)>>, Mutex<u32>);

    impl Fetch for Script {
        fn get<'a>(&'a self, _path: &'a str) -> BoxFuture<'a, Result<Reply, FetchError>> {
            *self.1.lock().unwrap_or_else(PoisonError::into_inner) += 1;
            let next = self.0.lock().unwrap_or_else(PoisonError::into_inner).pop();
            Box::pin(async move {
                let (status, body) = next.ok_or(FetchError::Offline)?;
                Ok(Reply { status, retry_after: None, body: body.into_bytes() })
            })
        }
    }

    #[derive(Default)]
    struct Toasts(Mutex<Vec<Toast>>);

    impl Sink for Toasts {
        fn toast(&self, toast: Toast) {
            self.0.lock().unwrap_or_else(PoisonError::into_inner).push(toast);
        }
        fn unread(&self, _: Option<u32>) {}
        fn dictation_config(&self, _: u64, _: Option<DictationConfig>) {}
    }

    fn listed(days_left: &[u32]) -> String {
        let rows: Vec<_> = days_left
            .iter()
            .enumerate()
            .map(|(i, left)| {
                serde_json::json!({ "course_id": format!("c{i}"), "course_title": "Statistik I",
                    "date": "2026-12-23", "days_left": left, "label": "Frist morgen",
                    "due_at": "2026-12-23T10:00:00+01:00", "web_url": "https://x/" })
            })
            .collect();
        serde_json::json!({ "success": true, "deadlines": rows }).to_string()
    }

    async fn poll(
        reminders_on: bool,
        answers: Vec<(u16, String)>,
        told: &[&str],
    ) -> (Result<Outcome, PollError>, Vec<Toast>, u32, Vec<String>) {
        let dir = TempDir::new();
        let store = store_in(&dir.0);
        store.bind_account(store.epoch(), "alice", "de");
        store.set(nib_pet::REMINDERS_KEY, &reminders_on).ok();
        let told: Vec<String> = told.iter().map(|s| (*s).to_owned()).collect();
        store.set(TOLD_KEY, &told).ok();
        let fetch = Script(Mutex::new(answers), Mutex::new(0));
        let sink = Toasts::default();
        let outcome = {
            let ctx = Ctx { fetch: &fetch, store: &store, sink: &sink };
            CourseDeadlineTarget.run(&ctx).await
        };
        let toasts = sink.0.into_inner().unwrap_or_default();
        let asked = *fetch.1.lock().unwrap_or_else(PoisonError::into_inner);
        let kept = store.read::<Vec<String>>(TOLD_KEY).unwrap_or_default();
        (outcome, toasts, asked, kept)
    }

    #[tokio::test]
    async fn a_deadline_toasts_once_and_a_switched_off_reminder_asks_nothing() {
        let (outcome, toasts, asked, kept) = poll(true, vec![(200, listed(&[1]))], &[]).await;
        assert_eq!(outcome, Ok(Outcome::Again(Some(INTERVAL))));
        assert_eq!((toasts.len(), asked), (1, 1));
        assert_eq!(toasts[0].body, "Kursfrist morgen: Statistik I");
        assert_eq!(kept, vec!["c0|2026-12-23|1".to_owned()]);

        let (_, toasts, _, _) = poll(true, vec![(200, listed(&[1]))], &["c0|2026-12-23|1"]).await;
        assert!(toasts.is_empty(), "told already");

        let (_, toasts, _, _) = poll(true, vec![(200, listed(&[0]))], &["c0|2026-12-23|1"]).await;
        assert_eq!(toasts.len(), 1, "the day itself is told once more");

        let (_, toasts, _, _) = poll(true, vec![(200, listed(&[]))], &[]).await;
        assert!(toasts.is_empty(), "no deadline");

        let (_, toasts, asked, _) = poll(false, vec![(200, listed(&[1]))], &[]).await;
        assert_eq!((toasts.len(), asked), (0, 0), "reminders off: no request");
    }

    #[tokio::test]
    async fn at_most_three_toasts_a_poll_and_a_403_turns_the_target_off() {
        let (_, toasts, _, _) = poll(true, vec![(200, listed(&[1, 1, 1, 0, 0]))], &[]).await;
        assert_eq!(toasts.len(), MAX_TOASTS);

        let (outcome, toasts, _, _) = poll(true, vec![(403, "{}".into())], &[]).await;
        assert_eq!(outcome, Ok(Outcome::Disabled));
        assert!(toasts.is_empty());
    }
}
