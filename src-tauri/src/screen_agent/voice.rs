//! Speaking the task to Nibdive: the pill listens, the speech is recognized
//! on this PC and the text becomes the task.
//!
//! - **Local only.** The audio is recognized with the dictation model
//!   installed on this PC (`Dictation::meeting_model`, the one dictation
//!   uses), never by the platform. Without one, [`Heard::Unavailable`] and
//!   the person types. Audio and text never reach a log or the disk; the
//!   text goes only to the pill, as the answer of its own command (never in
//!   an event: events are not isolated between windows).
//! - **Which microphone.** Dictation's choice (Settings → Dictation), else
//!   the Windows default; the pill names it ([`microphone_name`]).
//! - **When it ends.** The pill listens from the moment it asks: speech
//!   (measured against the room, [`Endpointer`]) followed by
//!   [`END_SILENCE`] of quiet ends it; no speech
//!   within [`NO_SPEECH`] gives [`Heard::Nothing`]; at most [`MAX_SECONDS`].
//! - **Visible and cancelable.** While it listens the core emits the meter
//!   value (`agent-pill:voice-level`, a number only) to the pill, which shows
//!   that it listens; Esc in the pill or typing in the task field cancels
//!   (`agent_pill_listen_cancel`), and so does hiding the pill.
//! - One listening at a time; a second request cancels nothing and is
//!   answered [`Heard::Busy`].

use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, Runtime};

use super::pill::PILL_WINDOW;
use crate::dictation::capture::Recording;
use crate::dictation::Dictation;
use crate::store::{keys, AppStore};

/// The meter value while listening, to the pill only. Carries a number.
pub const LEVEL_EVENT: &str = "agent-pill:voice-level";
/// Quiet after speech that ends the listening.
pub const END_SILENCE: Duration = Duration::from_millis(1200);
/// How long the pill waits for speech to begin.
pub const NO_SPEECH: Duration = Duration::from_secs(8);
/// The longest a spoken task may be.
pub const MAX_SECONDS: u32 = 30;
/// How far above the room's quiet a meter value must be to count as speech
/// (the meter is 0 at −60 dBFS and 1 at 0 dBFS, so 0.15 is 9 dB).
pub const SPEECH_ABOVE_QUIET: f32 = 0.15;
/// A meter value below this is never speech, however quiet the room
/// (about −48 dBFS).
pub const SPEECH_FLOOR: f32 = 0.2;
/// How fast the quiet the endpointer measures may rise per meter value
/// (about every 60 ms) while the room is near it: a little louder room is
/// learned within seconds.
const QUIET_RISE: f32 = 0.004;
/// How fast it may rise during what counts as speech: slowly, so a sentence
/// is not learned as the room (pauses between words bring the quiet back
/// down), but a fan that starts is, within about ten seconds.
const QUIET_RISE_IN_SPEECH: f32 = 0.0005;
/// How often the listening thread looks at the endpointer and the cancel flag.
const POLL_EVERY: Duration = Duration::from_millis(50);

/// What listening gave.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Heard {
    /// The recognized words.
    Text { text: String },
    /// No speech, or nothing recognizable.
    Nothing,
    /// The person canceled (Esc, typing, the pill hidden).
    Canceled,
    /// No dictation model on this PC (or dictation is not offered).
    Unavailable,
    /// The microphone could not be opened.
    Microphone,
    /// Already listening.
    Busy,
    /// Listening as the pill opens is switched off (`auto` only).
    Off,
}

/// Where listening stands, fed one meter value at a time.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Verdict {
    Listening,
    /// Speech came and then quiet: recognize what was said.
    Ended,
    /// No speech in time.
    NoSpeech,
}

/// Ends listening after speech and a quiet moment (pure; tested below).
///
/// Speech is measured against the room, not a fixed loudness: microphones
/// differ by 20 dB and more (a headset next to the mouth, a laptop's array
/// at arm's length), so a fixed threshold misses quiet ones. The quiet is
/// the lowest meter value so far, rising slowly ([`QUIET_RISE`]) when the
/// room gets louder; a value [`SPEECH_ABOVE_QUIET`] above it, and at least
/// [`SPEECH_FLOOR`], is speech.
#[derive(Debug, Default)]
pub struct Endpointer {
    last_speech: Option<Duration>,
    quiet: Option<f32>,
}

impl Endpointer {
    /// `now`: time since listening began; `level`: the meter value.
    pub fn feed(&mut self, now: Duration, level: f32) -> Verdict {
        let quiet = match self.quiet {
            Some(quiet) if level < quiet => level,
            Some(quiet) if level < quiet + SPEECH_ABOVE_QUIET => {
                quiet + QUIET_RISE.min(level - quiet)
            }
            Some(quiet) => quiet + QUIET_RISE_IN_SPEECH,
            None => level,
        };
        self.quiet = Some(quiet);
        let speech = level >= SPEECH_FLOOR && level >= quiet + SPEECH_ABOVE_QUIET;
        if speech {
            self.last_speech = Some(now);
            return Verdict::Listening;
        }
        match self.last_speech {
            Some(at) if now.saturating_sub(at) >= END_SILENCE => Verdict::Ended,
            None if now >= NO_SPEECH => Verdict::NoSpeech,
            _ => Verdict::Listening,
        }
    }
}

/// Managed state: whether the pill listens, and its cancel flag.
#[derive(Default)]
pub struct Voice {
    current: Mutex<Option<Arc<AtomicBool>>>,
}

impl Voice {
    /// Cancels a running listening (Esc, typing, the pill hidden).
    pub fn cancel(&self) {
        if let Some(flag) = self.current.lock().unwrap_or_else(PoisonError::into_inner).as_ref() {
            flag.store(true, Ordering::SeqCst);
        }
    }

    fn begin(&self) -> Option<Arc<AtomicBool>> {
        let mut current = self.current.lock().unwrap_or_else(PoisonError::into_inner);
        if current.is_some() {
            return None;
        }
        let flag = Arc::new(AtomicBool::new(false));
        *current = Some(Arc::clone(&flag));
        Some(flag)
    }

    fn end(&self) {
        *self.current.lock().unwrap_or_else(PoisonError::into_inner) = None;
    }
}

const LISTENING: u8 = 0;
const ENDED: u8 = 1;
const NO_SPEECH_YET: u8 = 2;

/// Whether the pill listens as it opens: off unless the person switched it
/// on (the microphone otherwise opens only from the pill's button).
pub fn listens_on_open(store: Option<&AppStore>) -> bool {
    store.and_then(|store| store.read::<bool>(keys::DESKTOP_AGENT_VOICE)).unwrap_or(false)
}

/// Listens until the person stops speaking, then recognizes the speech on
/// this PC. Never sends audio or text anywhere. `auto`: the pill just
/// opened; then the setting decides ([`Heard::Off`]).
pub async fn listen<R: Runtime>(app: &AppHandle<R>, auto: bool) -> Heard {
    if auto && !listens_on_open(app.try_state::<AppStore>().as_deref()) {
        return Heard::Off;
    }
    let (Some(voice), Some(dictation)) = (app.try_state::<Voice>(), app.try_state::<Dictation>())
    else {
        return Heard::Unavailable;
    };
    let Some(model) = dictation.meeting_model() else { return Heard::Unavailable };
    let Some(cancel) = voice.begin() else { return Heard::Busy };
    let microphone = dictation.microphone();
    let handle = app.clone();
    let recorded =
        tauri::async_runtime::spawn_blocking(move || record(&handle, microphone, &cancel)).await;
    let heard = match recorded {
        Ok(Ok(samples)) => match dictation.transcribe_samples(model, samples).await {
            Ok(text) if !text.trim().is_empty() => Heard::Text { text: text.trim().to_owned() },
            _ => Heard::Nothing,
        },
        Ok(Err(heard)) => heard,
        Err(_) => Heard::Microphone,
    };
    voice.end();
    heard
}

/// The name of the microphone the pill listens with: dictation's choice
/// (Settings → Dictation), or the system default when none is chosen or
/// it is gone. `None` without a microphone or without dictation.
pub fn microphone_name<R: Runtime>(app: &AppHandle<R>) -> Option<String> {
    let dictation = app.try_state::<Dictation>()?;
    crate::dictation::capture::device_name(dictation.microphone().as_deref())
}

/// Records on the calling (blocking) thread until the endpointer ends it,
/// the cap is reached or `cancel` is set.
fn record<R: Runtime>(
    app: &AppHandle<R>,
    microphone: Option<String>,
    cancel: &AtomicBool,
) -> Result<Vec<f32>, Heard> {
    let state = Arc::new(AtomicU8::new(LISTENING));
    let started = Instant::now();
    let on_level = {
        let state = Arc::clone(&state);
        let app = app.clone();
        let endpointer = Mutex::new(Endpointer::default());
        Box::new(move |level: f32| {
            let _ = app.emit_to(PILL_WINDOW, LEVEL_EVENT, level);
            let verdict = endpointer
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .feed(started.elapsed(), level);
            match verdict {
                Verdict::Listening => {}
                Verdict::Ended => state.store(ENDED, Ordering::SeqCst),
                Verdict::NoSpeech => state.store(NO_SPEECH_YET, Ordering::SeqCst),
            }
        })
    };
    let recording =
        Recording::start(microphone, MAX_SECONDS, on_level).map_err(|_| Heard::Microphone)?;
    let cap = Duration::from_secs(u64::from(MAX_SECONDS));
    loop {
        if cancel.load(Ordering::SeqCst) {
            drop(recording);
            return Err(Heard::Canceled);
        }
        match state.load(Ordering::SeqCst) {
            ENDED => break,
            NO_SPEECH_YET => {
                drop(recording);
                return Err(Heard::Nothing);
            }
            _ if started.elapsed() >= cap => break,
            _ => std::thread::sleep(POLL_EVERY),
        }
    }
    recording.finish().map_err(|_| Heard::Microphone)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ms(n: u64) -> Duration {
        Duration::from_millis(n)
    }

    #[test]
    fn quiet_speech_on_a_quiet_microphone_is_heard() {
        // A laptop microphone: the room at −54 dBFS (0.1), speech at −39 (0.35).
        let mut end = Endpointer::default();
        for at in (0..600).step_by(60) {
            assert_eq!(end.feed(ms(at), 0.1), Verdict::Listening);
        }
        for at in (600..2400).step_by(60) {
            assert_eq!(end.feed(ms(at), 0.35), Verdict::Listening);
        }
        assert_eq!(end.feed(ms(3000), 0.1), Verdict::Listening);
        assert_eq!(end.feed(ms(3600), 0.1), Verdict::Ended, "spoke, then quiet");
    }

    #[test]
    fn a_long_sentence_is_not_cut_off() {
        let mut end = Endpointer::default();
        end.feed(ms(0), 0.1);
        let mut at = 60;
        while at < 15_000 {
            assert_eq!(end.feed(ms(at), 0.4), Verdict::Listening, "at {at} ms");
            at += 60;
        }
    }

    #[test]
    fn a_noisy_room_alone_is_no_speech() {
        // A fan at −36 dBFS (0.4): loud, but steady.
        let mut end = Endpointer::default();
        let mut at = 0;
        while at < 8000 {
            assert_eq!(end.feed(ms(at), 0.4), Verdict::Listening);
            at += 60;
        }
        assert_eq!(end.feed(NO_SPEECH, 0.4), Verdict::NoSpeech);
    }

    #[test]
    fn near_silence_is_never_speech() {
        // A muted microphone's hiss rises a little above its own zero.
        let mut end = Endpointer::default();
        end.feed(ms(0), 0.0);
        assert_eq!(end.feed(NO_SPEECH, 0.18), Verdict::NoSpeech);
    }

    #[test]
    fn speech_then_quiet_ends_it() {
        let mut end = Endpointer::default();
        assert_eq!(end.feed(ms(0), 0.1), Verdict::Listening);
        assert_eq!(end.feed(ms(500), 0.8), Verdict::Listening);
        assert_eq!(end.feed(ms(900), 0.7), Verdict::Listening);
        assert_eq!(end.feed(ms(1500), 0.2), Verdict::Listening, "a short pause");
        assert_eq!(end.feed(ms(1700), 0.9), Verdict::Listening, "speaking again");
        assert_eq!(end.feed(ms(2800), 0.2), Verdict::Listening);
        assert_eq!(end.feed(ms(2900), 0.2), Verdict::Ended);
    }

    #[test]
    fn no_speech_in_time_gives_nothing() {
        let mut end = Endpointer::default();
        assert_eq!(end.feed(ms(7900), 0.3), Verdict::Listening);
        assert_eq!(end.feed(NO_SPEECH, 0.3), Verdict::NoSpeech);
    }

    #[test]
    fn only_one_listening_at_a_time_and_cancel_reaches_it() {
        let voice = Voice::default();
        let flag = voice.begin();
        assert!(flag.is_some());
        assert!(voice.begin().is_none(), "busy");
        voice.cancel();
        assert!(flag.is_some_and(|f| f.load(Ordering::SeqCst)));
        voice.end();
        assert!(voice.begin().is_some());
    }

    #[test]
    fn listening_on_open_is_off_unless_switched_on() {
        assert!(crate::store::web_may_access(keys::DESKTOP_AGENT_VOICE));
        let dir = crate::folders::tests::TempDir::new();
        let store = crate::store::tests::store_in(&dir.0);
        store.bind_account(store.epoch(), "alice", "de");
        assert!(!listens_on_open(Some(&store)));
        assert!(!listens_on_open(None));
        assert!(store.set(keys::DESKTOP_AGENT_VOICE, &true).is_ok());
        assert!(listens_on_open(Some(&store)));
        assert!(store.set(keys::DESKTOP_AGENT_VOICE, &false).is_ok());
        assert!(!listens_on_open(Some(&store)));
    }

    #[test]
    fn the_answer_reads_as_tagged_json() {
        let text = serde_json::to_value(Heard::Text { text: "Öffne Word".into() }).ok();
        assert_eq!(text, Some(serde_json::json!({"kind": "text", "text": "Öffne Word"})));
        let none = serde_json::to_value(Heard::Unavailable).ok();
        assert_eq!(none, Some(serde_json::json!({"kind": "unavailable"})));
    }
}
