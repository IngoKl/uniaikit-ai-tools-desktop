//! Keeping to the age limits while the app runs (docs/architecture.md#local-data).
//!
//! Three things on this PC age out after 30 days: the earlier versions of
//! files a chat replaced (`folders`), the audio of a recording (`meetings`)
//! and the messages of Nib's transcript (`nib.transcript` in the store). All
//! are checked a short while after start and then every day, so
//! a PC that never restarts and a transcript Nib never opens again stay within
//! the limit as well. The sweeps are best effort and never raise an error.

use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde_json::Value;
use tauri::{AppHandle, Manager};

use crate::folders::Folders;
use crate::meetings::Meetings;
use crate::store::{AppStore, Update};

/// The store key of Nib's transcript (`src/features/nib/transcript.ts`).
pub const TRANSCRIPT_KEY: &str = "nib.transcript";
/// How long a transcript message stays; the same number as
/// `TRANSCRIPT_KEEP_DAYS` in `src/features/nib/transcript.ts`.
pub const KEEP_TRANSCRIPT: Duration = Duration::from_secs(30 * 24 * 3600);
/// The first run after start (the account is not bound before `/me` answered).
const FIRST_RUN_AFTER: Duration = Duration::from_secs(60);
/// The wait between runs.
const EVERY: Duration = Duration::from_secs(24 * 3600);
/// The wait when nobody is signed in yet, so the transcript could not be read.
const RETRY_UNBOUND: Duration = Duration::from_secs(5 * 60);

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
}

/// Days since 1970-01-01 of a civil date (proleptic Gregorian).
fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let era = year.div_euclid(400);
    let year_of_era = year.rem_euclid(400);
    let shifted_month = (month + 9) % 12;
    let day_of_year = (153 * shifted_month + 2) / 5 + day - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    era * 146_097 + day_of_era - 719_468
}

/// Milliseconds since the epoch of an ISO 8601 time with a zone
/// (`2026-12-21T10:20:30.123Z`, `…+01:00`), the form `Date.toISOString` and
/// the app write. `None` for anything else.
fn parse_time_ms(text: &str) -> Option<i64> {
    let bytes = text.as_bytes();
    let number = |from: usize, to: usize| -> Option<i64> {
        let digits = bytes.get(from..to)?;
        if digits.iter().all(u8::is_ascii_digit) {
            std::str::from_utf8(digits).ok()?.parse().ok()
        } else {
            None
        }
    };
    let separators = [(4, b'-'), (7, b'-'), (10, b'T'), (13, b':'), (16, b':')];
    if separators.iter().any(|&(at, expected)| bytes.get(at) != Some(&expected)) {
        return None;
    }
    let (year, month, day) = (number(0, 4)?, number(5, 7)?, number(8, 10)?);
    let (hour, minute, second) = (number(11, 13)?, number(14, 16)?, number(17, 19)?);
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) || hour > 23 || minute > 59 {
        return None;
    }
    let mut at = 19;
    let mut millis = 0;
    if bytes.get(at) == Some(&b'.') {
        let end =
            (at + 1..bytes.len()).find(|&i| !bytes[i].is_ascii_digit()).unwrap_or(bytes.len());
        if end == at + 1 {
            return None;
        }
        // Milliseconds: the first three digits, padded.
        let fraction = &text[at + 1..end];
        millis = format!("{fraction:0<3}")[..3].parse().ok()?;
        at = end;
    }
    let offset_minutes = match bytes.get(at..)? {
        b"Z" => 0,
        rest if rest.len() == 6 && (rest[0] == b'+' || rest[0] == b'-') && rest[3] == b':' => {
            let hours = number(at + 1, at + 3)?;
            let minutes = number(at + 4, at + 6)?;
            let total = hours * 60 + minutes;
            if rest[0] == b'+' {
                total
            } else {
                -total
            }
        }
        _ => return None,
    };
    let seconds = days_from_civil(year, month, day) * 86_400 + hour * 3_600 + minute * 60 + second
        - offset_minutes * 60;
    Some(seconds * 1_000 + millis)
}

/// Nib's transcript without the messages older than `keep` at `now_ms`.
/// [`Update::Keep`] when nothing changes, [`Update::Remove`] when nothing is
/// left (the key goes, as the web view does for an empty transcript). A message whose time
/// cannot be read stays: its age is unknown, not over the limit (the same rule
/// as `pruneTranscript`).
fn prune_transcript(value: Option<Value>, now_ms: i64, keep: Duration) -> Update {
    let Some(Value::Object(mut transcript)) = value else { return Update::Keep };
    let Some(Value::Array(messages)) = transcript.get("messages") else { return Update::Keep };
    let oldest = now_ms.saturating_sub(i64::try_from(keep.as_millis()).unwrap_or(i64::MAX));
    let kept: Vec<Value> = messages
        .iter()
        .filter(|message| {
            message
                .get("at")
                .and_then(Value::as_str)
                .and_then(parse_time_ms)
                .is_none_or(|at| at >= oldest)
        })
        .cloned()
        .collect();
    if kept.len() == messages.len() {
        return Update::Keep;
    }
    if kept.is_empty() {
        return Update::Remove;
    }
    transcript.insert("messages".into(), Value::Array(kept));
    Update::Set(Value::Object(transcript))
}

/// Drops the aged messages of the signed-in account's Nib transcript. Does
/// nothing while nobody is signed in; answers whether the store was bound.
pub fn prune_nib_transcript(store: &AppStore) -> bool {
    if !store.is_bound() {
        return false;
    }
    let now = now_ms();
    if let Err(error) =
        store.update_value(TRANSCRIPT_KEY, |value| prune_transcript(value, now, KEEP_TRANSCRIPT))
    {
        log::warn!("Nib's transcript could not be pruned: {}", error.code());
    }
    true
}

/// One pass: the file versions, the audio, then the transcript. Answers how
/// long to wait before the next pass.
fn run(app: &AppHandle) -> Duration {
    if let Some(folders) = app.try_state::<Folders>() {
        if let Ok(instance) = folders.get() {
            instance.sweep_old_versions();
        }
    }
    if let Some(meetings) = app.try_state::<Meetings>() {
        meetings.sweep_old_audio();
    }
    let bound = app.try_state::<AppStore>().is_some_and(|store| prune_nib_transcript(&store));
    wait_after(bound)
}

/// The wait before the next pass: a day, or a few minutes while nobody is
/// signed in, so a transcript is pruned soon after the account is known.
fn wait_after(bound: bool) -> Duration {
    if bound {
        EVERY
    } else {
        RETRY_UNBOUND
    }
}

/// Starts the periodic passes; the app's whole lifetime.
pub fn start(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(FIRST_RUN_AFTER).await;
        loop {
            let handle = app.clone();
            let wait = tauri::async_runtime::spawn_blocking(move || run(&handle))
                .await
                .unwrap_or(RETRY_UNBOUND);
            tokio::time::sleep(wait).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const DAY: i64 = 24 * 3600 * 1000;

    #[test]
    fn iso_times_are_read_like_the_web_view_writes_them() {
        assert_eq!(parse_time_ms("1970-01-01T00:00:00.000Z"), Some(0));
        assert_eq!(parse_time_ms("1970-01-02T00:00:00Z"), Some(DAY));
        assert_eq!(parse_time_ms("2026-12-21T10:20:30.123Z"), Some(1_797_848_430_123));
        assert_eq!(parse_time_ms("2000-03-01T00:00:00.5Z"), Some(951_868_800_500));
        // An offset counts: 01:00 at +01:00 is midnight UTC.
        assert_eq!(parse_time_ms("1970-01-01T01:00:00+01:00"), Some(0));
        assert_eq!(parse_time_ms("1969-12-31T19:00:00-05:00"), Some(0));
    }

    #[test]
    fn anything_else_is_not_a_time() {
        for bad in ["", "yesterday", "2026-12-21", "2026-12-21T10:20:30", "2026-13-21T10:20:30Z"] {
            assert_eq!(parse_time_ms(bad), None, "{bad}");
        }
    }

    fn transcript(times: &[&str]) -> Value {
        let messages: Vec<Value> = times
            .iter()
            .enumerate()
            .map(
                |(i, at)| json!({ "id": i.to_string(), "role": "user", "content": "Hi", "at": at }),
            )
            .collect();
        json!({ "version": 1, "messages": messages })
    }

    fn ids(value: &Value) -> Vec<String> {
        value["messages"]
            .as_array()
            .map(|all| all.iter().filter_map(|m| m["id"].as_str().map(str::to_owned)).collect())
            .unwrap_or_default()
    }

    #[test]
    fn aged_messages_are_dropped_and_the_rest_stays() {
        let now = parse_time_ms("2026-12-21T12:00:00.000Z").unwrap_or_default();
        let value = transcript(&[
            "2026-11-01T12:00:00.000Z",
            "2026-11-21T11:59:59.000Z",
            "2026-11-21T12:00:00.000Z",
            "2026-12-20T12:00:00.000Z",
            "not a time",
        ]);
        let Update::Set(next) = prune_transcript(Some(value), now, KEEP_TRANSCRIPT) else {
            unreachable!("two messages are over the limit");
        };
        // 30 days before 2026-12-21 12:00 is 2026-11-21 12:00, which still counts.
        assert_eq!(ids(&next), ["2", "3", "4"]);
        assert_eq!(next["version"], 1);
    }

    #[test]
    fn a_transcript_within_the_limit_is_left_alone() {
        let now = parse_time_ms("2026-12-21T12:00:00.000Z").unwrap_or_default();
        let value = transcript(&["2026-12-01T12:00:00.000Z", ""]);
        assert_eq!(prune_transcript(Some(value), now, KEEP_TRANSCRIPT), Update::Keep);
        assert_eq!(prune_transcript(None, now, KEEP_TRANSCRIPT), Update::Keep);
        assert_eq!(prune_transcript(Some(json!([1])), now, KEEP_TRANSCRIPT), Update::Keep);
        let odd = Some(json!({ "messages": 3 }));
        assert_eq!(prune_transcript(odd, now, KEEP_TRANSCRIPT), Update::Keep);
    }

    #[test]
    fn a_transcript_with_nothing_left_is_removed() {
        let now = parse_time_ms("2026-12-21T12:00:00.000Z").unwrap_or_default();
        let value = transcript(&["2020-01-01T00:00:00.000Z"]);
        assert_eq!(prune_transcript(Some(value), now, KEEP_TRANSCRIPT), Update::Remove);
    }

    #[test]
    fn the_store_prunes_without_the_nib_view() -> crate::error::AppResult<()> {
        let dir = crate::folders::tests::TempDir::new();
        let store = crate::store::tests::store_in(&dir.0);
        assert!(!prune_nib_transcript(&store), "nobody is signed in");
        store.bind_account(store.epoch(), "42", "de");
        let old = "2020-01-01T00:00:00.000Z";
        let fresh = "2999-01-01T00:00:00.000Z";
        store.set_value(TRANSCRIPT_KEY, &transcript(&[old, fresh]))?;
        store.set_value("nib.other", &json!("kept"))?;

        assert!(prune_nib_transcript(&store));

        let stored = store.get_value(TRANSCRIPT_KEY)?.unwrap_or_default();
        assert_eq!(ids(&stored), ["1"]);
        assert_eq!(store.get::<String>("nib.other")?.as_deref(), Some("kept"));
        store.set_value(TRANSCRIPT_KEY, &transcript(&[old]))?;
        assert!(prune_nib_transcript(&store));
        assert_eq!(store.get_value(TRANSCRIPT_KEY)?, None);
        Ok(())
    }

    #[test]
    fn the_wait_is_a_day_once_signed_in_and_short_before() {
        assert_eq!(wait_after(true), EVERY);
        assert!(wait_after(false) < EVERY);
    }
}
