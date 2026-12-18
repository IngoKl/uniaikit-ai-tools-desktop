//! Nib's timer: a simple countdown the person starts from Nib's menu on the
//! desktop (`nib_pet.rs`). Local to this PC; nothing of it reaches the
//! platform. Separate from the Lernbegleitung's Lerneinheit timer
//! (`timer.rs`), whose clocks it borrows.
//!
//! - One at a time, 1–240 minutes, `running`, `paused` or `done`.
//! - **Time** is anchored as in `timer.rs`: remaining milliseconds at an
//!   anchor, the monotonic and the wall clock at that anchor; the time passed
//!   is the larger of the two, so a clock set back adds nothing and a PC
//!   that slept still counts the sleep. Only the wall-clock anchor is kept.
//! - **Kept** as `timer.nib` in the local store (per instance and account,
//!   a namespace the web view cannot touch) on every change, never per
//!   second. After a restart a running timer continues; one whose end
//!   passed while the app was closed is `done` and announced then.
//! - **At 0** Nib says „Die Zeit ist um!“ in a bubble that stays until the
//!   person closes it (which clears the timer). While Nib's window is
//!   closed, a toast says it instead and the timer is cleared.
//! - While it runs, the pet shows the time left (`PetStatus.timer`); the
//!   window counts down itself between changes. The core only wakes up for
//!   the end (in steps, so a sleep of the PC is noticed).

use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, Runtime};

use crate::error::{AppError, AppResult};
use crate::nib_pet::{self, BubbleKind, Say};
use crate::notify::{self, Toast};
use crate::store::AppStore;
use crate::timer::{Clock, SystemClock, TimerState};

/// Shortest timer, in minutes.
pub const MINUTES_MIN: u32 = 1;
/// Longest timer, in minutes.
pub const MINUTES_MAX: u32 = 240;
/// Where the timer is kept in the local store (core-only namespace).
pub const STORE_KEY: &str = "timer.nib";

const MS_PER_SECOND: u64 = 1000;
const SECONDS_PER_MINUTE: u32 = 60;
const PERSISTED_VERSION: u8 = 1;
/// The longest the core sleeps before it looks at the clocks again.
const WAKE_STEP: Duration = Duration::from_secs(30);
/// A little past the end, so the end has surely passed when it looks.
const WAKE_SLACK: Duration = Duration::from_millis(20);

/// The timer as the pet sees it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NibTimerSnapshot {
    pub state: TimerState,
    pub total_minutes: u32,
    pub remaining_seconds: u32,
}

/// What the local store keeps.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PersistedNibTimer {
    pub v: u8,
    pub total_seconds: u32,
    pub state: TimerState,
    /// Remaining at the anchor; while paused or done, simply remaining.
    pub remaining_ms: u64,
    pub anchor_wall_ms: u64,
}

pub fn validate_minutes(minutes: u32) -> AppResult<u32> {
    if (MINUTES_MIN..=MINUTES_MAX).contains(&minutes) {
        Ok(minutes)
    } else {
        Err(AppError::InvalidArgument(format!(
            "minutes must be between {MINUTES_MIN} and {MINUTES_MAX}"
        )))
    }
}

fn whole_seconds_up(ms: u64) -> u32 {
    u32::try_from(ms.div_ceil(MS_PER_SECOND)).unwrap_or(u32::MAX)
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

#[derive(Clone, Debug)]
struct Active {
    total_seconds: u32,
    state: TimerState,
    remaining_ms: u64,
    anchor_mono: Duration,
    anchor_wall_ms: u64,
}

/// What a look at the clocks found.
#[derive(Debug, PartialEq, Eq)]
pub enum Poll {
    /// Nothing runs.
    Idle,
    Running {
        remaining_ms: u64,
    },
    /// It just reached 0 and is now `done`.
    Finished(NibTimerSnapshot),
}

/// The state machine; pure apart from its clock.
pub struct NibTimerMachine<C: Clock> {
    clock: C,
    active: Option<Active>,
}

impl<C: Clock> NibTimerMachine<C> {
    pub fn new(clock: C) -> Self {
        Self { clock, active: None }
    }

    fn remaining_ms(&self, active: &Active) -> u64 {
        if active.state != TimerState::Running {
            return active.remaining_ms;
        }
        let mono = self.clock.monotonic().saturating_sub(active.anchor_mono);
        let mono = u64::try_from(mono.as_millis()).unwrap_or(u64::MAX);
        let wall = self.clock.wall_ms().saturating_sub(active.anchor_wall_ms);
        active.remaining_ms.saturating_sub(mono.max(wall))
    }

    /// Moves the anchor to now, keeping the remaining time.
    fn reanchor(&mut self) {
        let Some(active) = self.active.as_ref() else { return };
        let remaining = self.remaining_ms(active);
        let (mono, wall) = (self.clock.monotonic(), self.clock.wall_ms());
        if let Some(active) = self.active.as_mut() {
            active.remaining_ms = remaining;
            active.anchor_mono = mono;
            active.anchor_wall_ms = wall;
        }
    }

    pub fn snapshot(&self) -> Option<NibTimerSnapshot> {
        self.active.as_ref().map(|active| NibTimerSnapshot {
            state: active.state,
            total_minutes: active.total_seconds / SECONDS_PER_MINUTE,
            remaining_seconds: whole_seconds_up(self.remaining_ms(active)),
        })
    }

    /// Starts a new timer; one already there is replaced.
    pub fn start(&mut self, minutes: u32) -> AppResult<NibTimerSnapshot> {
        let total_seconds = validate_minutes(minutes)? * SECONDS_PER_MINUTE;
        self.active = Some(Active {
            total_seconds,
            state: TimerState::Running,
            remaining_ms: u64::from(total_seconds) * MS_PER_SECOND,
            anchor_mono: self.clock.monotonic(),
            anchor_wall_ms: self.clock.wall_ms(),
        });
        self.snapshot().ok_or_else(|| AppError::Internal("timer vanished".into()))
    }

    fn set_state(&mut self, from: TimerState, to: TimerState) {
        if self.active.as_ref().is_some_and(|a| a.state == from) {
            self.reanchor();
            if let Some(active) = self.active.as_mut() {
                active.state = to;
            }
        }
    }

    /// Pauses a running timer (one whose time is up becomes `done`).
    pub fn pause(&mut self) {
        if self.finish_if_due().is_none() {
            self.set_state(TimerState::Running, TimerState::Paused);
        }
    }

    /// Resumes a paused timer; anything else stays as it is.
    pub fn resume(&mut self) {
        self.set_state(TimerState::Paused, TimerState::Running);
    }

    /// Forgets the timer, whatever its state.
    pub fn clear(&mut self) {
        self.active = None;
    }

    /// Forgets a `done` timer (its bubble was closed); others stay.
    pub fn clear_done(&mut self) {
        if self.active.as_ref().is_some_and(|a| a.state == TimerState::Done) {
            self.active = None;
        }
    }

    fn finish_if_due(&mut self) -> Option<NibTimerSnapshot> {
        let active = self.active.as_ref()?;
        if active.state != TimerState::Running || self.remaining_ms(active) > 0 {
            return None;
        }
        let (mono, wall) = (self.clock.monotonic(), self.clock.wall_ms());
        let active = self.active.as_mut()?;
        active.state = TimerState::Done;
        active.remaining_ms = 0;
        active.anchor_mono = mono;
        active.anchor_wall_ms = wall;
        self.snapshot()
    }

    /// Where a running timer stands (moving its anchor to now), or that it
    /// just finished.
    pub fn poll(&mut self) -> Poll {
        if let Some(done) = self.finish_if_due() {
            return Poll::Finished(done);
        }
        if !self.active.as_ref().is_some_and(|a| a.state == TimerState::Running) {
            return Poll::Idle;
        }
        // A sleep seen now stays counted even if the wall clock goes back later.
        self.reanchor();
        self.active.as_ref().map_or(Poll::Idle, |a| Poll::Running { remaining_ms: a.remaining_ms })
    }

    pub fn persisted(&self) -> Option<PersistedNibTimer> {
        self.active.as_ref().map(|active| PersistedNibTimer {
            v: PERSISTED_VERSION,
            total_seconds: active.total_seconds,
            state: active.state,
            remaining_ms: active.remaining_ms,
            anchor_wall_ms: active.anchor_wall_ms,
        })
    }

    /// Takes over a kept timer. A running one continues from its wall-clock
    /// anchor; if its end passed meanwhile it is `done`. A kept value that
    /// makes no sense is dropped.
    pub fn restore(&mut self, kept: &PersistedNibTimer) -> Option<NibTimerSnapshot> {
        self.active = None;
        let minutes = kept.total_seconds / SECONDS_PER_MINUTE;
        if kept.v != PERSISTED_VERSION
            || !kept.total_seconds.is_multiple_of(SECONDS_PER_MINUTE)
            || validate_minutes(minutes).is_err()
        {
            return None;
        }
        let (mono, wall) = (self.clock.monotonic(), self.clock.wall_ms());
        let total_ms = u64::from(kept.total_seconds) * MS_PER_SECOND;
        let mut remaining_ms = kept.remaining_ms.min(total_ms);
        match kept.state {
            TimerState::Running => {
                remaining_ms =
                    remaining_ms.saturating_sub(wall.saturating_sub(kept.anchor_wall_ms));
            }
            TimerState::Done => remaining_ms = 0,
            TimerState::Paused => {}
        }
        self.active = Some(Active {
            total_seconds: kept.total_seconds,
            state: kept.state,
            remaining_ms,
            anchor_mono: mono,
            anchor_wall_ms: wall,
        });
        // Ran out while the app was closed: done.
        self.finish_if_due();
        self.snapshot()
    }
}

/// Where the timer is kept between starts of the app.
pub trait NibTimerStore: Send + Sync {
    /// Whether it can be read now (the local store needs a signed-in account).
    fn available(&self) -> bool {
        true
    }
    fn load(&self) -> AppResult<Option<PersistedNibTimer>>;
    /// `None` forgets it.
    fn save(&self, timer: Option<&PersistedNibTimer>) -> AppResult<()>;
}

/// The local store of the signed-in account, key [`STORE_KEY`].
pub struct AppNibTimerStore(pub AppStore);

impl NibTimerStore for AppNibTimerStore {
    fn available(&self) -> bool {
        self.0.is_bound()
    }

    fn load(&self) -> AppResult<Option<PersistedNibTimer>> {
        self.0.get(STORE_KEY)
    }

    fn save(&self, timer: Option<&PersistedNibTimer>) -> AppResult<()> {
        match timer {
            Some(timer) => self.0.set(STORE_KEY, timer),
            None => self.0.remove(STORE_KEY),
        }
    }
}

/// What a change shows outside the core. Calls come off the main thread.
pub trait NibTimerSink: Send + Sync {
    fn changed(&self, timer: Option<&NibTimerSnapshot>);
    /// The person just started it.
    fn started(&self, _timer: &NibTimerSnapshot) {}
    /// The time is up. `true` when Nib's bubble shows it (the timer stays
    /// `done` until the bubble is closed), `false` when a toast did (the
    /// timer is cleared then).
    fn finished(&self, timer: &NibTimerSnapshot) -> bool;
}

struct Inner {
    machine: NibTimerMachine<Box<dyn Clock>>,
    store: Box<dyn NibTimerStore>,
    /// Bumped on every change; a waker of an older generation stops.
    generation: u64,
    /// Whether the machine holds what the store keeps.
    loaded: bool,
}

struct Shared {
    inner: Mutex<Inner>,
    sink: Box<dyn NibTimerSink>,
    /// Off in tests: they call [`NibTimer::wake`] themselves.
    auto_wake: bool,
}

/// Nib's timer with its store and effects; managed app state. Call its
/// methods off the main thread (the sink may wait for it).
#[derive(Clone)]
pub struct NibTimer {
    shared: Arc<Shared>,
}

impl NibTimer {
    pub fn new(
        clock: Box<dyn Clock>,
        store: Box<dyn NibTimerStore>,
        sink: Box<dyn NibTimerSink>,
        auto_wake: bool,
    ) -> Self {
        Self {
            shared: Arc::new(Shared {
                inner: Mutex::new(Inner {
                    machine: NibTimerMachine::new(clock),
                    store,
                    generation: 0,
                    loaded: false,
                }),
                sink,
                auto_wake,
            }),
        }
    }

    /// The app's timer: real clocks, the local store, the pet and toasts.
    pub fn for_app<R: Runtime>(app: &AppHandle<R>, store: &AppStore) -> Self {
        Self::new(
            Box::new(SystemClock::default()),
            Box::new(AppNibTimerStore(store.clone())),
            Box::new(TauriSink { app: app.clone() }),
            true,
        )
    }

    /// Loads the kept timer (at startup, once the account is known).
    pub fn restore(&self) -> Option<NibTimerSnapshot> {
        let mut inner = lock(&self.shared.inner);
        self.reload(&mut inner);
        inner.machine.snapshot()
    }

    fn reload(&self, inner: &mut Inner) {
        inner.loaded = inner.store.available();
        let kept = if inner.loaded {
            inner.store.load().unwrap_or_else(|error| {
                log::warn!("cannot read Nib's kept timer: {error}");
                None
            })
        } else {
            None
        };
        inner.machine.clear();
        let restored = kept.and_then(|kept| inner.machine.restore(&kept));
        self.publish(inner);
        if let Some(done) = restored.filter(|t| t.state == TimerState::Done) {
            self.announce(inner, &done);
        }
    }

    /// Follows the store: loads once an account is bound, forgets the
    /// timer when the store was wiped (sign-out, instance switch).
    fn sync_store(&self, inner: &mut Inner) {
        if inner.store.available() != inner.loaded {
            self.reload(inner);
        }
    }

    /// Where it stands now, announcing an end that passed (for tests; the
    /// app's waker does this on time).
    #[cfg(test)]
    pub fn state(&self) -> Option<NibTimerSnapshot> {
        let mut inner = lock(&self.shared.inner);
        self.sync_store(&mut inner);
        self.wake_locked(&mut inner);
        inner.machine.snapshot()
    }

    pub fn start(&self, minutes: u32) -> AppResult<NibTimerSnapshot> {
        let mut inner = lock(&self.shared.inner);
        self.sync_store(&mut inner);
        let snapshot = inner.machine.start(minutes)?;
        self.commit(&mut inner);
        self.shared.sink.started(&snapshot);
        Ok(snapshot)
    }

    pub fn pause(&self) -> Option<NibTimerSnapshot> {
        self.change(NibTimerMachine::pause)
    }

    pub fn resume(&self) -> Option<NibTimerSnapshot> {
        self.change(NibTimerMachine::resume)
    }

    /// „Timer beenden“: forgets it, whatever its state.
    pub fn stop(&self) -> Option<NibTimerSnapshot> {
        self.change(NibTimerMachine::clear)
    }

    /// The „Die Zeit ist um!“ bubble was closed.
    pub fn clear_done(&self) {
        self.change(NibTimerMachine::clear_done);
    }

    fn change(
        &self,
        apply: impl FnOnce(&mut NibTimerMachine<Box<dyn Clock>>),
    ) -> Option<NibTimerSnapshot> {
        let mut inner = lock(&self.shared.inner);
        self.sync_store(&mut inner);
        // An end that passed unseen is announced before anything else.
        self.wake_locked(&mut inner);
        let before = inner.machine.persisted();
        apply(&mut inner.machine);
        if inner.machine.persisted() != before {
            self.commit(&mut inner);
        }
        inner.machine.snapshot()
    }

    /// Persists and announces, with the lock held so announcements keep order.
    fn commit(&self, inner: &mut Inner) {
        if let Err(error) = inner.store.save(inner.machine.persisted().as_ref()) {
            log::warn!("cannot keep Nib's timer: {error}");
        }
        self.publish(inner);
    }

    fn publish(&self, inner: &mut Inner) {
        inner.generation += 1;
        self.shared.sink.changed(inner.machine.snapshot().as_ref());
        if self.shared.auto_wake {
            if let Some(delay) = next_wake(inner.machine.snapshot()) {
                self.spawn_waker(inner.generation, delay);
            }
        }
    }

    /// Says that the time is up; clears the timer when only a toast said it.
    fn announce(&self, inner: &mut Inner, done: &NibTimerSnapshot) {
        if !self.shared.sink.finished(done) {
            inner.machine.clear();
            self.commit(inner);
        }
    }

    /// Looks at the clocks: announces an end. Returns when to look again.
    fn wake_locked(&self, inner: &mut Inner) -> Option<Duration> {
        match inner.machine.poll() {
            Poll::Idle => None,
            Poll::Running { remaining_ms } => Some(wake_delay(remaining_ms)),
            Poll::Finished(done) => {
                self.commit(inner);
                self.announce(inner, &done);
                None
            }
        }
    }

    /// One look at the clocks, for tests (the app's waker calls `wake_for`).
    #[cfg(test)]
    pub fn wake(&self) -> Option<Duration> {
        let mut inner = lock(&self.shared.inner);
        self.sync_store(&mut inner);
        self.wake_locked(&mut inner)
    }

    fn wake_for(&self, generation: u64) -> Option<Duration> {
        let mut inner = lock(&self.shared.inner);
        if inner.generation != generation {
            return None;
        }
        self.sync_store(&mut inner);
        if inner.generation != generation {
            return None;
        }
        self.wake_locked(&mut inner)
    }

    fn spawn_waker(&self, generation: u64, first: Duration) {
        let timer = self.clone();
        tauri::async_runtime::spawn(async move {
            let mut delay = first;
            loop {
                tokio::time::sleep(delay).await;
                let timer = timer.clone();
                // The sink may wait for the main thread: not on a runtime worker.
                let next = tauri::async_runtime::spawn_blocking(move || timer.wake_for(generation))
                    .await
                    .ok()
                    .flatten();
                match next {
                    Some(next) => delay = next,
                    None => break,
                }
            }
        });
    }
}

/// How long to sleep before looking at a timer with `remaining_ms` left.
pub fn wake_delay(remaining_ms: u64) -> Duration {
    Duration::from_millis(remaining_ms).min(WAKE_STEP) + WAKE_SLACK
}

fn next_wake(timer: Option<NibTimerSnapshot>) -> Option<Duration> {
    timer
        .filter(|t| t.state == TimerState::Running)
        .map(|t| wake_delay(u64::from(t.remaining_seconds) * MS_PER_SECOND))
}

// ---- In the app: the pet, its bubble and a toast ----------------------------

/// The toast when Nib's window is closed, in the person's language.
pub fn done_toast(total_minutes: u32, english: bool) -> Toast {
    let (title, body) = if english {
        ("Time's up!".to_owned(), format!("Your {total_minutes}-minute timer has ended."))
    } else {
        let unit = if total_minutes == 1 { "Minute" } else { "Minuten" };
        (
            "Die Zeit ist um!".to_owned(),
            format!("Dein Timer über {total_minutes} {unit} ist abgelaufen."),
        )
    };
    Toast { title, body, action: None }
}

struct TauriSink<R: Runtime> {
    app: AppHandle<R>,
}

impl<R: Runtime> NibTimerSink for TauriSink<R> {
    fn changed(&self, timer: Option<&NibTimerSnapshot>) {
        nib_pet::set_nib_timer(&self.app, timer);
    }

    // A passing bubble: it goes by itself.
    fn started(&self, timer: &NibTimerSnapshot) {
        nib_pet::say(&self.app, Say::timer_running(timer.total_minutes));
    }

    fn finished(&self, timer: &NibTimerSnapshot) -> bool {
        if nib_pet::say(&self.app, Say::new(BubbleKind::TimerDone).sticky()) {
            return true;
        }
        let english = self
            .app
            .try_state::<AppStore>()
            .and_then(|store| store.account())
            .is_some_and(|account| account.locale.starts_with("en"));
        if let Err(error) = notify::notify(&self.app, &done_toast(timer.total_minutes, english)) {
            log::warn!("cannot raise Nib's timer toast: {error}");
        }
        false
    }
}

/// How often startup looks again whether the poller has bound the store.
const RESTORE_WAIT: Duration = Duration::from_secs(15);

/// At startup: once the store knows the signed-in account, loads the kept
/// timer, so a running one ends on time even when nobody opens a window.
/// Offline it only watches the local store until the poller binds it.
pub fn restore_when_signed_in<R: Runtime>(app: &AppHandle<R>) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        match crate::poller::ensure_account(&app).await {
            Ok(_) => {}
            Err(AppError::Network(_)) => loop {
                tokio::time::sleep(RESTORE_WAIT).await;
                if app.try_state::<AppStore>().is_some_and(|store| store.is_bound()) {
                    break;
                }
            },
            Err(_) => return,
        }
        let Some(timer) = app.try_state::<NibTimer>().map(|t| t.inner().clone()) else { return };
        let _ = tauri::async_runtime::spawn_blocking(move || timer.restore()).await;
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

    #[derive(Clone, Default)]
    struct TestClock {
        mono_ms: Arc<AtomicU64>,
        wall_ms: Arc<AtomicU64>,
    }

    impl TestClock {
        fn at(wall_ms: u64) -> Self {
            let clock = Self::default();
            clock.wall_ms.store(wall_ms, Ordering::SeqCst);
            clock
        }

        fn advance(&self, ms: u64) {
            self.mono_ms.fetch_add(ms, Ordering::SeqCst);
            self.wall_ms.fetch_add(ms, Ordering::SeqCst);
        }

        fn advance_wall(&self, ms: u64) {
            self.wall_ms.fetch_add(ms, Ordering::SeqCst);
        }

        fn set_wall_back(&self, ms: u64) {
            self.wall_ms.fetch_sub(ms, Ordering::SeqCst);
        }
    }

    impl Clock for TestClock {
        fn monotonic(&self) -> Duration {
            Duration::from_millis(self.mono_ms.load(Ordering::SeqCst))
        }

        fn wall_ms(&self) -> u64 {
            self.wall_ms.load(Ordering::SeqCst)
        }
    }

    const T0: u64 = 1_800_000_000_000;
    const MIN: u64 = 60_000;

    fn machine() -> (NibTimerMachine<TestClock>, TestClock) {
        let clock = TestClock::at(T0);
        (NibTimerMachine::new(clock.clone()), clock)
    }

    fn state(m: &NibTimerMachine<TestClock>) -> Option<(TimerState, u32)> {
        m.snapshot().map(|s| (s.state, s.remaining_seconds))
    }

    #[test]
    fn minutes_are_one_to_two_hundred_forty() {
        assert!(validate_minutes(0).is_err());
        assert_eq!(validate_minutes(1).ok(), Some(1));
        assert_eq!(validate_minutes(240).ok(), Some(240));
        assert!(validate_minutes(241).is_err());
        let (mut m, _) = machine();
        assert!(m.start(0).is_err());
        assert_eq!(m.snapshot(), None, "a refused start leaves nothing");
    }

    #[test]
    fn runs_pauses_resumes_and_finishes_once() -> AppResult<()> {
        let (mut m, clock) = machine();
        let started = m.start(5)?;
        assert_eq!(
            (started.state, started.total_minutes, started.remaining_seconds),
            (TimerState::Running, 5, 300)
        );
        clock.advance(MIN);
        assert_eq!(state(&m), Some((TimerState::Running, 240)));
        m.pause();
        clock.advance(10 * MIN);
        assert_eq!(state(&m), Some((TimerState::Paused, 240)), "paused: the clock stands");
        m.resume();
        clock.advance(2 * MIN);
        assert_eq!(m.poll(), Poll::Running { remaining_ms: 120_000 });
        clock.advance(2 * MIN);
        assert!(matches!(m.poll(), Poll::Finished(s) if s.state == TimerState::Done));
        assert_eq!(m.poll(), Poll::Idle, "done once");
        m.resume();
        assert_eq!(state(&m), Some((TimerState::Done, 0)), "a done timer stays done");
        m.clear_done();
        assert_eq!(m.snapshot(), None);
        Ok(())
    }

    #[test]
    fn pausing_after_the_end_finishes_it() -> AppResult<()> {
        let (mut m, clock) = machine();
        m.start(1)?;
        clock.advance(MIN + 1);
        m.pause();
        assert_eq!(state(&m), Some((TimerState::Done, 0)));
        Ok(())
    }

    #[test]
    fn clear_done_keeps_a_running_timer() -> AppResult<()> {
        let (mut m, _) = machine();
        m.start(3)?;
        m.clear_done();
        assert!(m.snapshot().is_some());
        m.clear();
        assert!(m.snapshot().is_none());
        Ok(())
    }

    #[test]
    fn sleep_counts_and_a_clock_set_back_does_not_add_time() -> AppResult<()> {
        let (mut m, clock) = machine();
        m.start(10)?;
        // The PC slept: the wall clock moved, the monotonic one did not.
        clock.advance_wall(3 * MIN);
        assert_eq!(state(&m), Some((TimerState::Running, 420)));
        m.poll();
        clock.set_wall_back(60 * MIN);
        clock.advance(MIN);
        assert_eq!(state(&m), Some((TimerState::Running, 360)), "monotonic still counts");
        Ok(())
    }

    #[test]
    fn a_restart_continues_from_the_wall_clock() -> AppResult<()> {
        let (mut m, clock) = machine();
        m.start(25)?;
        clock.advance(5 * MIN);
        m.poll();
        let kept = m.persisted().ok_or(AppError::Internal("nothing kept".into()))?;
        let json = serde_json::to_string(&kept).map_err(|e| AppError::Internal(e.to_string()))?;
        let kept: PersistedNibTimer =
            serde_json::from_str(&json).map_err(|e| AppError::Internal(e.to_string()))?;

        // A new process: its monotonic clock starts again at zero.
        let later = TestClock::at(clock.wall_ms() + 3 * MIN);
        let mut next = NibTimerMachine::new(later.clone());
        let restored = next.restore(&kept).ok_or(AppError::Internal("dropped".into()))?;
        assert_eq!((restored.state, restored.remaining_seconds), (TimerState::Running, 17 * 60));
        later.advance(MIN);
        assert_eq!(state(&next), Some((TimerState::Running, 16 * 60)));
        Ok(())
    }

    #[test]
    fn a_paused_timer_survives_a_restart_unchanged() -> AppResult<()> {
        let (mut m, clock) = machine();
        m.start(10)?;
        clock.advance(MIN);
        m.pause();
        let kept = m.persisted().ok_or(AppError::Internal("nothing kept".into()))?;
        let mut next = NibTimerMachine::new(TestClock::at(clock.wall_ms() + 600 * MIN));
        assert_eq!(
            next.restore(&kept).map(|s| (s.state, s.remaining_seconds)),
            Some((TimerState::Paused, 540))
        );
        Ok(())
    }

    #[test]
    fn an_end_while_closed_is_done_on_restart() -> AppResult<()> {
        let (mut m, clock) = machine();
        m.start(5)?;
        let kept = m.persisted().ok_or(AppError::Internal("nothing kept".into()))?;
        let mut next = NibTimerMachine::new(TestClock::at(clock.wall_ms() + 6 * MIN));
        assert_eq!(
            next.restore(&kept).map(|s| (s.state, s.remaining_seconds)),
            Some((TimerState::Done, 0))
        );
        Ok(())
    }

    #[test]
    fn restore_drops_what_makes_no_sense() {
        let (mut m, _) = machine();
        let good = PersistedNibTimer {
            v: PERSISTED_VERSION,
            total_seconds: 300,
            state: TimerState::Paused,
            remaining_ms: 900_000,
            anchor_wall_ms: T0,
        };
        assert_eq!(m.restore(&good).map(|s| s.remaining_seconds), Some(300), "capped at the total");
        for bad in [
            PersistedNibTimer { v: 9, ..good.clone() },
            PersistedNibTimer { total_seconds: 0, ..good.clone() },
            PersistedNibTimer { total_seconds: 90, ..good.clone() },
            PersistedNibTimer { total_seconds: 241 * 60, ..good.clone() },
        ] {
            assert_eq!(m.restore(&bad), None);
            assert_eq!(m.snapshot(), None);
        }
    }

    #[test]
    fn wakes_in_steps_until_the_end() {
        assert_eq!(wake_delay(5_000), Duration::from_millis(5_020));
        assert_eq!(wake_delay(10 * MIN), WAKE_STEP + WAKE_SLACK, "a sleep of the PC is noticed");
    }

    #[test]
    fn the_toast_speaks_the_persons_language() {
        let de = done_toast(25, false);
        assert_eq!(de.title, "Die Zeit ist um!");
        assert_eq!(de.body, "Dein Timer über 25 Minuten ist abgelaufen.");
        assert_eq!(done_toast(1, false).body, "Dein Timer über 1 Minute ist abgelaufen.");
        assert_eq!(done_toast(5, true).body, "Your 5-minute timer has ended.");
        assert_eq!(de.action, None);
    }

    #[test]
    fn the_key_is_the_cores_own() {
        assert!(crate::store::valid_key(STORE_KEY));
        assert!(!crate::store::web_may_access(STORE_KEY), "the web view cannot set the timer");
    }

    // ---- NibTimer: store and effects ----

    #[derive(Default)]
    struct MemoryStore(Mutex<Option<PersistedNibTimer>>);

    impl NibTimerStore for Arc<MemoryStore> {
        fn load(&self) -> AppResult<Option<PersistedNibTimer>> {
            Ok(lock(&self.0).clone())
        }

        fn save(&self, timer: Option<&PersistedNibTimer>) -> AppResult<()> {
            *lock(&self.0) = timer.cloned();
            Ok(())
        }
    }

    #[derive(Default)]
    struct Recorder {
        events: Mutex<Vec<String>>,
        /// Whether Nib's window shows the end (else a toast does).
        pet_open: AtomicBool,
    }

    impl NibTimerSink for Arc<Recorder> {
        fn changed(&self, timer: Option<&NibTimerSnapshot>) {
            let line = timer
                .map_or("none".to_owned(), |t| format!("{:?} {}", t.state, t.remaining_seconds));
            lock(&self.events).push(line);
        }

        fn finished(&self, _: &NibTimerSnapshot) -> bool {
            let open = self.pet_open.load(Ordering::SeqCst);
            lock(&self.events).push(if open { "bubble" } else { "toast" }.to_owned());
            open
        }
    }

    fn timer(clock: &TestClock, store: &Arc<MemoryStore>, sink: &Arc<Recorder>) -> NibTimer {
        NibTimer::new(
            Box::new(clock.clone()),
            Box::new(store.clone()),
            Box::new(sink.clone()),
            false,
        )
    }

    fn events(sink: &Recorder) -> Vec<String> {
        std::mem::take(&mut *lock(&sink.events))
    }

    #[test]
    fn keeps_every_change_and_shows_the_end_in_a_bubble() -> AppResult<()> {
        let clock = TestClock::at(T0);
        let store = Arc::new(MemoryStore::default());
        let sink = Arc::new(Recorder::default());
        sink.pet_open.store(true, Ordering::SeqCst);
        let t = timer(&clock, &store, &sink);
        t.restore();
        events(&sink);

        t.start(2)?;
        assert_eq!(lock(&store.0).as_ref().map(|k| k.state), Some(TimerState::Running));
        t.pause();
        t.resume();
        assert_eq!(events(&sink), ["Running 120", "Paused 120", "Running 120"]);
        t.pause();
        t.pause();
        assert_eq!(events(&sink), ["Paused 120"], "no change, no announcement");
        t.resume();
        clock.advance(2 * MIN);
        assert_eq!(t.wake(), None);
        assert_eq!(events(&sink), ["Running 120", "Done 0", "bubble"]);
        assert_eq!(
            lock(&store.0).as_ref().map(|k| k.state),
            Some(TimerState::Done),
            "kept until closed"
        );

        t.clear_done();
        assert_eq!(events(&sink), ["none"]);
        assert_eq!(*lock(&store.0), None);
        Ok(())
    }

    #[test]
    fn with_the_pet_closed_a_toast_says_it_and_the_timer_goes() -> AppResult<()> {
        let clock = TestClock::at(T0);
        let store = Arc::new(MemoryStore::default());
        let sink = Arc::new(Recorder::default());
        let t = timer(&clock, &store, &sink);
        t.start(1)?;
        events(&sink);
        clock.advance(MIN);
        assert_eq!(t.state(), None);
        assert_eq!(events(&sink), ["Done 0", "toast", "none"]);
        assert_eq!(*lock(&store.0), None);
        Ok(())
    }

    #[test]
    fn an_end_while_the_app_was_closed_is_announced_at_restore() {
        let clock = TestClock::at(T0);
        let store = Arc::new(MemoryStore::default());
        *lock(&store.0) = Some(PersistedNibTimer {
            v: PERSISTED_VERSION,
            total_seconds: 600,
            state: TimerState::Running,
            remaining_ms: 600_000,
            anchor_wall_ms: T0 - 11 * MIN,
        });
        let sink = Arc::new(Recorder::default());
        let t = timer(&clock, &store, &sink);
        assert_eq!(t.restore(), None);
        assert_eq!(events(&sink), ["Done 0", "toast", "none"]);
        assert_eq!(*lock(&store.0), None);
    }

    #[test]
    fn a_running_timer_continues_after_restore_and_stop_forgets_it() {
        let clock = TestClock::at(T0);
        let store = Arc::new(MemoryStore::default());
        *lock(&store.0) = Some(PersistedNibTimer {
            v: PERSISTED_VERSION,
            total_seconds: 600,
            state: TimerState::Running,
            remaining_ms: 600_000,
            anchor_wall_ms: T0 - 4 * MIN,
        });
        let sink = Arc::new(Recorder::default());
        let t = timer(&clock, &store, &sink);
        assert_eq!(t.restore().map(|s| s.remaining_seconds), Some(360));
        assert_eq!(t.wake(), Some(WAKE_STEP + WAKE_SLACK));
        assert_eq!(t.stop(), None);
        assert_eq!(*lock(&store.0), None);
    }
}
