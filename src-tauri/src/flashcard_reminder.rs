//! Nib's daily flashcard reminder: once a day, when cards are due, a toast
//! says how many („3 Karten fällig“) and a click opens „Heute lernen“.
//!
//! - **What is read.** While `features.flashcards` is on and the person
//!   turned Nib's reminders on (`settings.nib_pet_reminders`), the poller's
//!   [`FlashcardTarget`] reads `GET /api/v1/flashcards/today/`
//!   (`getFlashcardToday`) every [`INTERVAL`]; only `counts.due` is used
//!   (learning plus review; new cards are not „fällig“). Otherwise it asks
//!   nothing. `403` drops the target.
//! - **Once a day.** After a reminder the next one waits at least
//!   [`GAP`]; the time is kept in the local store as [`LAST_KEY`], a
//!   namespace the web view cannot read, so a restart repeats nothing. The
//!   store is wiped on sign-out. Nothing is said while no card is due.
//! - **Toasts** follow the person's toast switch like every other toast.
//!   The platform's calendar sources for flashcards and courses are
//!   all-day records that `/calendar/upcoming/` leaves out, so this reads
//!   the flashcard route instead, as `course_deadline_reminder.rs` reads the
//!   deadlines' own.

use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Deserialize;

use crate::nib_pet;
use crate::notify::Toast;
use crate::poller::{json_reply, BoxFuture, Ctx, Outcome, PollError, PollTarget};

/// `getFlashcardToday`.
pub const TODAY_PATH: &str = "api/v1/flashcards/today/";
/// How often the due count is read while reminders are on.
pub const INTERVAL: Duration = Duration::from_secs(30 * 60);
/// The least time between two reminders: a day, with a little slack so one
/// done at 9:05 still comes at 9:00 the next day.
pub const GAP: Duration = Duration::from_secs(20 * 60 * 60);
/// When the last reminder was raised (core-only namespace).
pub const LAST_KEY: &str = "reminders.flashcards_last";
/// The in-app route a click opens: „Heute lernen“.
pub const ROUTE: &str = "/karteikarten?today=1";

#[derive(Debug, Deserialize)]
struct WireCounts {
    #[serde(default)]
    due: u32,
}

#[derive(Debug, Deserialize)]
struct WireToday {
    counts: WireCounts,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
}

/// Whether to remind now: cards are due and the last reminder is a [`GAP`] ago.
pub fn should_remind(due: u32, last_ms: Option<u64>, now_ms: u64) -> bool {
    let gap = u64::try_from(GAP.as_millis()).unwrap_or(u64::MAX);
    due > 0 && last_ms.is_none_or(|last| now_ms.saturating_sub(last) >= gap || last > now_ms + gap)
}

pub fn toast_for(due: u32, english: bool) -> Toast {
    let (title, body) = if english {
        let cards =
            if due == 1 { "1 card is due".to_owned() } else { format!("{due} cards are due") };
        ("Flashcards", format!("{cards}. Study now."))
    } else {
        let cards =
            if due == 1 { "1 Karte fällig".to_owned() } else { format!("{due} Karten fällig") };
        ("Karteikarten", format!("{cards}. Jetzt lernen."))
    };
    Toast { title: title.to_owned(), body, action: Some(ROUTE.to_owned()) }
}

/// Reminds once a day of the cards that are due.
#[derive(Default)]
pub struct FlashcardTarget;

impl FlashcardTarget {
    async fn run(&self, ctx: &Ctx<'_>) -> Result<Outcome, PollError> {
        if nib_pet::reminder_lead(ctx.store).is_none() {
            return Ok(Outcome::Again(Some(INTERVAL)));
        }
        let now = now_ms();
        let last = ctx.store.read::<u64>(LAST_KEY);
        // Within the gap nothing can be due to say: skip the request.
        if last.is_some_and(|l| !should_remind(1, Some(l), now)) {
            return Ok(Outcome::Again(Some(INTERVAL)));
        }
        let reply = ctx.fetch.get(TODAY_PATH).await?;
        if reply.status == 403 {
            return Ok(Outcome::Disabled);
        }
        let today: WireToday = json_reply(&reply)?;
        if should_remind(today.counts.due, last, now) {
            ctx.sink.toast(toast_for(today.counts.due, ctx.english()));
            if let Err(error) = ctx.store.set(LAST_KEY, &now) {
                log::warn!("cannot keep the flashcard reminder's time: {error}");
            }
        }
        Ok(Outcome::Again(Some(INTERVAL)))
    }
}

impl PollTarget for FlashcardTarget {
    fn feature(&self) -> &'static str {
        "flashcards"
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

    const T0: u64 = 1_797_240_600_000;
    const HOUR: u64 = 3_600_000;

    #[test]
    fn reminds_only_when_cards_are_due_and_a_day_has_passed() {
        assert!(!should_remind(0, None, T0), "nothing due");
        assert!(should_remind(3, None, T0), "the first one");
        assert!(!should_remind(3, Some(T0), T0 + 10 * HOUR), "once a day");
        assert!(should_remind(3, Some(T0), T0 + 20 * HOUR), "the next day");
        assert!(should_remind(3, Some(T0 + 99 * HOUR), T0), "a clock that went back");
    }

    #[test]
    fn the_toast_counts_the_cards_and_opens_today() {
        let de = toast_for(3, false);
        assert_eq!(
            (de.title.as_str(), de.body.as_str()),
            ("Karteikarten", "3 Karten fällig. Jetzt lernen.")
        );
        assert_eq!(de.action.as_deref(), Some(ROUTE));
        assert!(crate::notify::valid_route(ROUTE));
        assert_eq!(toast_for(1, false).body, "1 Karte fällig. Jetzt lernen.");
        assert_eq!(toast_for(2, true).body, "2 cards are due. Study now.");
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

    fn today(due: u32) -> String {
        serde_json::json!({ "success": true, "items": [], "counts":
            { "new": 5, "learning": 0, "review": due, "due": due, "total": 9 } })
        .to_string()
    }

    async fn poll(
        reminders_on: bool,
        answers: Vec<(u16, String)>,
        last: Option<u64>,
    ) -> (Result<Outcome, PollError>, Vec<Toast>, u32) {
        let dir = TempDir::new();
        let store = store_in(&dir.0);
        store.bind_account(store.epoch(), "alice", "de");
        store.set(nib_pet::REMINDERS_KEY, &reminders_on).ok();
        if let Some(last) = last {
            store.set(LAST_KEY, &last).ok();
        }
        let fetch = Script(Mutex::new(answers), Mutex::new(0));
        let sink = Toasts::default();
        let outcome = {
            let ctx = Ctx { fetch: &fetch, store: &store, sink: &sink };
            FlashcardTarget.run(&ctx).await
        };
        let toasts = sink.0.into_inner().unwrap_or_default();
        let asked = *fetch.1.lock().unwrap_or_else(PoisonError::into_inner);
        (outcome, toasts, asked)
    }

    #[tokio::test]
    async fn a_due_card_toasts_once_and_a_switched_off_reminder_asks_nothing() {
        let (outcome, toasts, asked) = poll(true, vec![(200, today(4))], None).await;
        assert_eq!(outcome, Ok(Outcome::Again(Some(INTERVAL))));
        assert_eq!((toasts.len(), asked), (1, 1));
        assert_eq!(toasts[0].body, "4 Karten fällig. Jetzt lernen.");

        let (_, toasts, asked) = poll(true, vec![(200, today(0))], None).await;
        assert_eq!((toasts.len(), asked), (0, 1), "nothing due");

        let (_, toasts, asked) = poll(false, vec![(200, today(4))], None).await;
        assert_eq!((toasts.len(), asked), (0, 0), "reminders off: no request");

        let (_, toasts, asked) = poll(true, vec![(200, today(4))], Some(now_ms())).await;
        assert_eq!((toasts.len(), asked), (0, 0), "already told today: no request");
    }

    #[tokio::test]
    async fn a_403_turns_the_target_off() {
        let (outcome, toasts, _) = poll(true, vec![(403, "{}".into())], None).await;
        assert_eq!(outcome, Ok(Outcome::Disabled));
        assert!(toasts.is_empty());
    }
}
