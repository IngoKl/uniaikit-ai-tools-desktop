//! The Lerneinheit timer of the Lernbegleitung, owned by the core.
//!
//! A free-length countdown (5–240 minutes) with the states `running`,
//! `paused` and `done`, one at a time. The platform stores nothing of it:
//! each assistant turn carries its state (built by the UI from
//! [`TimerSnapshot`]), and the server's `timer.start` / `timer.stop` page
//! moves drive it through the same commands as the card's buttons.
//!
//! **Time.** While it runs, the remaining time is counted from an anchor:
//! the remaining milliseconds at the anchor, the monotonic time and the wall
//! clock at the anchor. The time passed is the larger of the two clocks'
//! elapsed times, so a wall clock set back never adds time, and a PC that
//! slept (where the monotonic clock may stand still) still counts the
//! sleep, as the web's timer does. Only the wall-clock anchor is persisted;
//! after a restart a running timer continues from it, and one whose end
//! passed while the app was closed is `done` with the wrap-up pending.
//!
//! **Persistence** goes through [`TimerStore`] (the per-instance,
//! per-account local store in the app), written on every state change,
//! never per tick.
//!
//! **Effects** go through [`TimerSink`]: in the app, `timer://tick` every
//! second while running, `timer://state` on every change (to the main
//! window and the optional mini timer window, `mini_timer.rs`), the tray's
//! tooltip and menu, and the toast „Lerneinheit vorbei“ at 0.

use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};
use crate::mini_timer;
use crate::notify::{self, Toast};
use crate::poller;
use crate::store::AppStore;
use crate::tray::{self, TrayMenu, MAIN_WINDOW};
use tauri::menu::{MenuItem, PredefinedMenuItem};
use tauri::{AppHandle, Emitter, Manager, Runtime};

/// Shortest Lerneinheit (the platform's `SESSION_MINUTES_MIN`).
pub const MINUTES_MIN: u32 = 5;
/// Longest Lerneinheit (the platform's `SESSION_MINUTES_MAX`).
pub const MINUTES_MAX: u32 = 240;
/// The platform's `TIMER_LABEL_MAX_CHARS`.
pub const LABEL_MAX_CHARS: usize = 80;
/// A project's slug, as the thread switcher names it.
pub const PROJECT_MAX_CHARS: usize = 64;
/// Ending earlier than this clears the timer instead of asking for the key
/// points, as on the web.
const MIN_WORKED_SECONDS: u32 = 60;

/// The key the timer is kept under in the local store.
pub const STORE_KEY: &str = "timer.learning";
/// Event: every second while running, [`TimerTick`].
pub const TICK_EVENT: &str = "timer://tick";
/// Event: every change (start, pause, resume, done, cleared), `TimerSnapshot | null`.
pub const STATE_EVENT: &str = "timer://state";

const MS_PER_SECOND: u64 = 1000;
const SECONDS_PER_MINUTE: u32 = 60;
/// How much past a full second the next tick fires, so the shown second
/// has surely changed.
const TICK_SLACK: Duration = Duration::from_millis(15);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TimerState {
    Running,
    Paused,
    Done,
}

/// The timer as the UI sees it (TS `LearningTimer`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TimerSnapshot {
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project: Option<String>,
    pub total_minutes: u32,
    pub remaining_seconds: u32,
    /// Time counted down so far; for `done`, the minutes to log.
    pub worked_seconds: u32,
    pub state: TimerState,
    /// When it was started (Unix milliseconds), for `started_at`.
    pub started_at_ms: u64,
}

/// The `timer://tick` payload: kept small, it goes out every second.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TimerTick {
    pub remaining_seconds: u32,
    pub state: TimerState,
}

/// What the local store keeps. `v` lets a later shape be told apart.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PersistedTimer {
    pub v: u8,
    pub label: String,
    #[serde(default)]
    pub project: Option<String>,
    pub total_seconds: u32,
    pub state: TimerState,
    pub started_at_ms: u64,
    /// Remaining at the anchor; while paused or done, simply remaining.
    pub remaining_ms: u64,
    pub anchor_wall_ms: u64,
    #[serde(default)]
    pub worked_seconds: u32,
}

const PERSISTED_VERSION: u8 = 1;

/// Monotonic and wall-clock time; injectable for tests.
pub trait Clock: Send + Sync {
    /// Time since some fixed origin; never goes back.
    fn monotonic(&self) -> Duration;
    /// Unix milliseconds.
    fn wall_ms(&self) -> u64;
}

impl Clock for Box<dyn Clock> {
    fn monotonic(&self) -> Duration {
        (**self).monotonic()
    }

    fn wall_ms(&self) -> u64 {
        (**self).wall_ms()
    }
}

/// The real clocks.
pub struct SystemClock {
    origin: Instant,
}

impl Default for SystemClock {
    fn default() -> Self {
        Self { origin: Instant::now() }
    }
}

impl Clock for SystemClock {
    fn monotonic(&self) -> Duration {
        self.origin.elapsed()
    }

    fn wall_ms(&self) -> u64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
    }
}

/// Where the timer is kept between starts of the app.
pub trait TimerStore: Send + Sync {
    /// Whether it can be read now (the local store needs a signed-in account).
    fn available(&self) -> bool {
        true
    }
    fn load(&self) -> AppResult<Option<PersistedTimer>>;
    /// `None` forgets it.
    fn save(&self, timer: Option<&PersistedTimer>) -> AppResult<()>;
}

/// What a change shows outside the core. Calls come off the main thread.
pub trait TimerSink: Send + Sync {
    fn tick(&self, tick: TimerTick);
    fn changed(&self, timer: Option<&TimerSnapshot>);
    /// The time ran out while the app was running.
    fn finished(&self, timer: &TimerSnapshot);
}

/// For tests.
#[cfg(test)]
#[derive(Default)]
pub struct MemoryStore {
    value: Mutex<Option<PersistedTimer>>,
}

#[cfg(test)]
impl TimerStore for MemoryStore {
    fn load(&self) -> AppResult<Option<PersistedTimer>> {
        Ok(lock(&self.value).clone())
    }

    fn save(&self, timer: Option<&PersistedTimer>) -> AppResult<()> {
        *lock(&self.value) = timer.cloned();
        Ok(())
    }
}

/// The local store of the signed-in account (`store.rs`), key [`STORE_KEY`].
pub struct AppTimerStore(pub AppStore);

impl TimerStore for AppTimerStore {
    fn available(&self) -> bool {
        self.0.is_bound()
    }

    fn load(&self) -> AppResult<Option<PersistedTimer>> {
        self.0.get(STORE_KEY)
    }

    fn save(&self, timer: Option<&PersistedTimer>) -> AppResult<()> {
        match timer {
            Some(timer) => self.0.set(STORE_KEY, timer),
            None => self.0.remove(STORE_KEY),
        }
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    // The guarded values stay consistent between statements; a panic
    // elsewhere does not make them unusable.
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

fn whole_seconds_up(ms: u64) -> u32 {
    u32::try_from(ms.div_ceil(MS_PER_SECOND)).unwrap_or(u32::MAX)
}

/// The label as the platform keeps it: whitespace collapsed, at most 80 characters.
pub fn clean_label(raw: &str) -> String {
    raw.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(LABEL_MAX_CHARS).collect()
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

fn clean_project(raw: Option<String>) -> AppResult<Option<String>> {
    let Some(project) = raw.map(|p| p.trim().to_owned()).filter(|p| !p.is_empty()) else {
        return Ok(None);
    };
    if project.chars().count() > PROJECT_MAX_CHARS || project.chars().any(char::is_control) {
        return Err(AppError::InvalidArgument("not a project slug".into()));
    }
    Ok(Some(project))
}

#[derive(Clone, Debug)]
struct Active {
    label: String,
    project: Option<String>,
    total_seconds: u32,
    state: TimerState,
    started_at_ms: u64,
    remaining_ms: u64,
    anchor_mono: Duration,
    anchor_wall_ms: u64,
    worked_seconds: u32,
}

/// What a tick found.
#[derive(Debug, PartialEq, Eq)]
pub enum Poll {
    /// No timer running.
    Idle,
    Running {
        remaining_ms: u64,
    },
    /// It just reached 0 and is now `done`.
    Finished(TimerSnapshot),
}

/// The state machine; pure apart from its clock.
pub struct TimerMachine<C: Clock> {
    clock: C,
    active: Option<Active>,
}

impl<C: Clock> TimerMachine<C> {
    pub fn new(clock: C) -> Self {
        Self { clock, active: None }
    }

    fn elapsed_ms(&self, active: &Active) -> u64 {
        let mono = self.clock.monotonic().saturating_sub(active.anchor_mono);
        let mono = u64::try_from(mono.as_millis()).unwrap_or(u64::MAX);
        let wall = self.clock.wall_ms().saturating_sub(active.anchor_wall_ms);
        mono.max(wall)
    }

    fn remaining_ms(&self, active: &Active) -> u64 {
        match active.state {
            TimerState::Running => active.remaining_ms.saturating_sub(self.elapsed_ms(active)),
            TimerState::Paused | TimerState::Done => active.remaining_ms,
        }
    }

    /// Moves the anchor to now, keeping the remaining time.
    fn reanchor(&mut self) {
        let now_mono = self.clock.monotonic();
        let now_wall = self.clock.wall_ms();
        if let Some(active) = self.active.as_ref() {
            let remaining = self.remaining_ms(active);
            if let Some(active) = self.active.as_mut() {
                active.remaining_ms = remaining;
                active.anchor_mono = now_mono;
                active.anchor_wall_ms = now_wall;
            }
        }
    }

    fn snapshot_of(&self, active: &Active) -> TimerSnapshot {
        let remaining_seconds = whole_seconds_up(self.remaining_ms(active));
        let worked_seconds = match active.state {
            TimerState::Done => active.worked_seconds,
            TimerState::Running | TimerState::Paused => {
                active.total_seconds.saturating_sub(remaining_seconds)
            }
        };
        TimerSnapshot {
            label: active.label.clone(),
            project: active.project.clone(),
            total_minutes: active.total_seconds / SECONDS_PER_MINUTE,
            remaining_seconds,
            worked_seconds,
            state: active.state,
            started_at_ms: active.started_at_ms,
        }
    }

    pub fn snapshot(&self) -> Option<TimerSnapshot> {
        self.active.as_ref().map(|active| self.snapshot_of(active))
    }

    /// Starts a new timer; one already there is replaced.
    pub fn start(
        &mut self,
        label: &str,
        minutes: u32,
        project: Option<String>,
    ) -> AppResult<TimerSnapshot> {
        let minutes = validate_minutes(minutes)?;
        let project = clean_project(project)?;
        let total_seconds = minutes * SECONDS_PER_MINUTE;
        let now_wall = self.clock.wall_ms();
        let active = Active {
            label: clean_label(label),
            project,
            total_seconds,
            state: TimerState::Running,
            started_at_ms: now_wall,
            remaining_ms: u64::from(total_seconds) * MS_PER_SECOND,
            anchor_mono: self.clock.monotonic(),
            anchor_wall_ms: now_wall,
            worked_seconds: 0,
        };
        let snapshot = self.snapshot_of(&active);
        self.active = Some(active);
        Ok(snapshot)
    }

    /// Pauses a running timer; anything else stays as it is.
    pub fn pause(&mut self) -> Option<TimerSnapshot> {
        if self.finish_if_due().is_none()
            && self.active.as_ref().is_some_and(|a| a.state == TimerState::Running)
        {
            self.reanchor();
            if let Some(active) = self.active.as_mut() {
                active.state = TimerState::Paused;
            }
        }
        self.snapshot()
    }

    /// Resumes a paused timer; anything else stays as it is.
    pub fn resume(&mut self) -> Option<TimerSnapshot> {
        if self.active.as_ref().is_some_and(|a| a.state == TimerState::Paused) {
            self.reanchor();
            if let Some(active) = self.active.as_mut() {
                active.state = TimerState::Running;
            }
        }
        self.snapshot()
    }

    /// Ends the timer. After a minute of work a running or paused one
    /// becomes `done` (the wrap-up asks for the key points); before that,
    /// and for one already `done`, it is cleared (`None`).
    pub fn stop(&mut self) -> Option<TimerSnapshot> {
        self.finish_if_due();
        let active = self.active.as_ref()?;
        let remaining = self.remaining_ms(active);
        let worked = active.total_seconds.saturating_sub(whole_seconds_up(remaining));
        if active.state == TimerState::Done || worked < MIN_WORKED_SECONDS {
            self.active = None;
            return None;
        }
        let now_mono = self.clock.monotonic();
        let now_wall = self.clock.wall_ms();
        if let Some(active) = self.active.as_mut() {
            active.state = TimerState::Done;
            active.remaining_ms = 0;
            active.worked_seconds = worked;
            active.anchor_mono = now_mono;
            active.anchor_wall_ms = now_wall;
        }
        self.snapshot()
    }

    /// Forgets the timer, whatever its state (sign-out, after logging).
    pub fn clear(&mut self) {
        self.active = None;
    }

    /// Turns a running timer whose time is up into `done`.
    fn finish_if_due(&mut self) -> Option<TimerSnapshot> {
        let active = self.active.as_ref()?;
        if active.state != TimerState::Running || self.remaining_ms(active) > 0 {
            return None;
        }
        let now_mono = self.clock.monotonic();
        let now_wall = self.clock.wall_ms();
        let active = self.active.as_mut()?;
        active.state = TimerState::Done;
        active.remaining_ms = 0;
        active.worked_seconds = active.total_seconds;
        active.anchor_mono = now_mono;
        active.anchor_wall_ms = now_wall;
        self.snapshot()
    }

    /// One tick: where a running timer stands (moving its anchor to now), or
    /// that it just finished.
    pub fn poll(&mut self) -> Poll {
        if let Some(done) = self.finish_if_due() {
            return Poll::Finished(done);
        }
        if !self.active.as_ref().is_some_and(|a| a.state == TimerState::Running) {
            return Poll::Idle;
        }
        // Keep what the clocks say now: a sleep seen by this tick stays
        // counted even if the wall clock is set back later.
        self.reanchor();
        self.active
            .as_ref()
            .map_or(Poll::Idle, |active| Poll::Running { remaining_ms: active.remaining_ms })
    }

    pub fn persisted(&self) -> Option<PersistedTimer> {
        let active = self.active.as_ref()?;
        Some(PersistedTimer {
            v: PERSISTED_VERSION,
            label: active.label.clone(),
            project: active.project.clone(),
            total_seconds: active.total_seconds,
            state: active.state,
            started_at_ms: active.started_at_ms,
            remaining_ms: active.remaining_ms,
            anchor_wall_ms: active.anchor_wall_ms,
            worked_seconds: active.worked_seconds,
        })
    }

    /// Takes over a kept timer. A running one continues from its wall-clock
    /// anchor (the monotonic clock of an earlier start means nothing now);
    /// if its end passed meanwhile it is `done`. A kept value that makes no
    /// sense is dropped.
    pub fn restore(&mut self, kept: PersistedTimer) -> Option<TimerSnapshot> {
        let total_ms = u64::from(kept.total_seconds) * MS_PER_SECOND;
        let minutes = kept.total_seconds / SECONDS_PER_MINUTE;
        if kept.v != PERSISTED_VERSION
            || !kept.total_seconds.is_multiple_of(SECONDS_PER_MINUTE)
            || validate_minutes(minutes).is_err()
        {
            self.active = None;
            return None;
        }
        let now_mono = self.clock.monotonic();
        let now_wall = self.clock.wall_ms();
        let mut remaining_ms = kept.remaining_ms.min(total_ms);
        if kept.state == TimerState::Running {
            remaining_ms =
                remaining_ms.saturating_sub(now_wall.saturating_sub(kept.anchor_wall_ms));
        }
        self.active = Some(Active {
            label: clean_label(&kept.label),
            project: clean_project(kept.project).ok().flatten(),
            total_seconds: kept.total_seconds,
            state: kept.state,
            started_at_ms: kept.started_at_ms,
            remaining_ms,
            anchor_mono: now_mono,
            anchor_wall_ms: now_wall,
            worked_seconds: kept.worked_seconds.min(kept.total_seconds),
        });
        if kept.state == TimerState::Done {
            if let Some(active) = self.active.as_mut() {
                active.remaining_ms = 0;
            }
        }
        // Ran out while the app was closed: done, the wrap-up pending.
        self.finish_if_due();
        self.snapshot()
    }
}

/// The delay until the shown remaining second changes.
fn next_tick_delay(remaining_ms: u64) -> Duration {
    let into_second = remaining_ms % MS_PER_SECOND;
    let ms = if into_second == 0 { MS_PER_SECOND } else { into_second };
    Duration::from_millis(ms) + TICK_SLACK
}

struct Inner {
    machine: TimerMachine<Box<dyn Clock>>,
    store: Box<dyn TimerStore>,
    /// Bumped on every change; a ticker of an older generation stops.
    generation: u64,
    /// Whether the machine holds what the store keeps (it was read since
    /// the store became available).
    loaded: bool,
}

struct Shared {
    inner: Mutex<Inner>,
    sink: Box<dyn TimerSink>,
    /// Off in tests: they call [`Timers::tick`] themselves.
    auto_tick: bool,
}

/// The timer with its store and effects; managed app state.
///
/// Every method may block on the tray (it waits for the main thread), so
/// call them off the main thread: from `async` commands or a spawned task.
#[derive(Clone)]
pub struct Timers {
    shared: Arc<Shared>,
}

/// After an operation: what to persist and announce, with the lock still held.
enum Change {
    None,
    State,
}

impl Timers {
    pub fn new(
        clock: Box<dyn Clock>,
        store: Box<dyn TimerStore>,
        sink: Box<dyn TimerSink>,
        auto_tick: bool,
    ) -> Self {
        Self {
            shared: Arc::new(Shared {
                inner: Mutex::new(Inner {
                    machine: TimerMachine::new(clock),
                    store,
                    generation: 0,
                    loaded: false,
                }),
                sink,
                auto_tick,
            }),
        }
    }

    /// The app's timer: real clocks, the local store, events and tray.
    pub fn for_app<R: Runtime>(app: &AppHandle<R>, store: &AppStore) -> Self {
        Self::new(
            Box::new(SystemClock::default()),
            Box::new(AppTimerStore(store.clone())),
            Box::new(TauriSink::new(app.clone())),
            true,
        )
    }

    /// Loads the kept timer (at startup, after sign-in) and announces it.
    pub fn restore(&self) -> Option<TimerSnapshot> {
        let mut inner = lock(&self.shared.inner);
        self.reload_locked(&mut inner);
        inner.machine.snapshot()
    }

    fn reload_locked(&self, inner: &mut Inner) {
        inner.loaded = inner.store.available();
        let kept = if inner.loaded {
            inner.store.load().unwrap_or_else(|error| {
                log::warn!("cannot read the kept timer: {error}");
                None
            })
        } else {
            None
        };
        let before = inner.machine.persisted();
        inner.machine.clear();
        if let Some(kept) = kept {
            inner.machine.restore(kept);
        }
        if inner.machine.persisted() != before {
            self.publish(inner);
        }
    }

    /// Follows the store: loads once an account is bound; forgets the timer
    /// when the store was wiped (sign-out, instance switch).
    fn sync_store(&self, inner: &mut Inner) {
        if inner.store.available() != inner.loaded {
            self.reload_locked(inner);
        }
    }

    pub fn state(&self) -> Option<TimerSnapshot> {
        let mut inner = lock(&self.shared.inner);
        self.sync_store(&mut inner);
        // A tick may not have run yet after the time ran out.
        if let Poll::Finished(done) = inner.machine.poll() {
            self.commit(&mut inner, &Change::State);
            self.shared.sink.finished(&done);
        }
        inner.machine.snapshot()
    }

    pub fn start(
        &self,
        label: &str,
        minutes: u32,
        project: Option<String>,
    ) -> AppResult<Option<TimerSnapshot>> {
        let mut inner = lock(&self.shared.inner);
        self.sync_store(&mut inner);
        let snapshot = inner.machine.start(label, minutes, project)?;
        self.commit(&mut inner, &Change::State);
        Ok(Some(snapshot))
    }

    pub fn pause(&self) -> Option<TimerSnapshot> {
        self.change(|machine| {
            machine.pause();
        })
    }

    pub fn resume(&self) -> Option<TimerSnapshot> {
        self.change(|machine| {
            machine.resume();
        })
    }

    /// Pauses a running timer, resumes a paused one (the tray's item).
    pub fn toggle(&self) -> Option<TimerSnapshot> {
        self.change(|machine| match machine.snapshot().map(|s| s.state) {
            Some(TimerState::Running) => {
                machine.pause();
            }
            Some(TimerState::Paused) => {
                machine.resume();
            }
            _ => {}
        })
    }

    pub fn stop(&self) -> Option<TimerSnapshot> {
        self.change(|machine| {
            machine.stop();
        })
    }

    /// Forgets the timer (sign-out wipes the store with it).
    pub fn clear(&self) {
        self.change(TimerMachine::clear);
    }

    fn change(
        &self,
        apply: impl FnOnce(&mut TimerMachine<Box<dyn Clock>>),
    ) -> Option<TimerSnapshot> {
        let mut inner = lock(&self.shared.inner);
        self.sync_store(&mut inner);
        let before = inner.machine.persisted();
        apply(&mut inner.machine);
        let changed = inner.machine.persisted() != before;
        self.commit(&mut inner, if changed { &Change::State } else { &Change::None });
        inner.machine.snapshot()
    }

    /// Persists, announces and (re)starts the ticker, with the lock held so
    /// announcements keep their order.
    fn commit(&self, inner: &mut Inner, change: &Change) {
        if matches!(change, Change::None) {
            return;
        }
        if let Err(error) = inner.store.save(inner.machine.persisted().as_ref()) {
            log::warn!("cannot keep the timer: {error}");
        }
        self.publish(inner);
    }

    /// Announces the current state and (re)starts the ticker.
    fn publish(&self, inner: &mut Inner) {
        inner.generation += 1;
        let snapshot = inner.machine.snapshot();
        self.shared.sink.changed(snapshot.as_ref());
        if self.shared.auto_tick {
            if let Some(active) =
                inner.machine.active.as_ref().filter(|a| a.state == TimerState::Running)
            {
                let first = next_tick_delay(inner.machine.remaining_ms(active));
                self.spawn_ticker(inner.generation, first);
            }
        }
    }

    /// One tick: announces the remaining time, or the end. Returns when the
    /// next one is due, `None` once nothing runs. The ticker calls `tick_for`.
    #[cfg(test)]
    pub fn tick(&self) -> Option<Duration> {
        let mut inner = lock(&self.shared.inner);
        self.sync_store(&mut inner);
        self.tick_locked(&mut inner)
    }

    fn tick_locked(&self, inner: &mut Inner) -> Option<Duration> {
        match inner.machine.poll() {
            Poll::Idle => None,
            Poll::Running { remaining_ms } => {
                self.shared.sink.tick(TimerTick {
                    remaining_seconds: whole_seconds_up(remaining_ms),
                    state: TimerState::Running,
                });
                Some(next_tick_delay(remaining_ms))
            }
            Poll::Finished(done) => {
                self.shared.sink.tick(TimerTick { remaining_seconds: 0, state: TimerState::Done });
                self.commit(inner, &Change::State);
                self.shared.sink.finished(&done);
                None
            }
        }
    }

    fn tick_for(&self, generation: u64) -> Option<Duration> {
        let mut inner = lock(&self.shared.inner);
        if inner.generation != generation {
            return None;
        }
        self.sync_store(&mut inner);
        if inner.generation != generation {
            return None;
        }
        self.tick_locked(&mut inner)
    }

    /// Called from `commit`, under the lock: `first` comes from the caller.
    fn spawn_ticker(&self, generation: u64, first: Duration) {
        let timers = self.clone();
        tauri::async_runtime::spawn(async move {
            let mut delay = first;
            loop {
                tokio::time::sleep(delay).await;
                let timers = timers.clone();
                // The sink may wait for the main thread: not on a runtime worker.
                let next =
                    tauri::async_runtime::spawn_blocking(move || timers.tick_for(generation))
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

// ---- In the app: events, tray and toast -------------------------------------

/// Tray menu item ids, handled in [`on_tray_menu`].
const MENU_TOGGLE: &str = "timer_toggle";
const MENU_STOP: &str = "timer_stop";
const MENU_OPEN: &str = "learning_open";
/// The UI's route of the Lernbegleitung.
pub const LEARNING_ROUTE: &str = "/lernen";
/// The tooltip follows the clock in steps of this many seconds.
const TOOLTIP_STEP_SECONDS: u32 = 5;

/// `23:14`, or `1:05:00` from an hour on.
pub fn clock_text(seconds: u32) -> String {
    let (h, m, s) = (seconds / 3600, seconds / 60 % 60, seconds % 60);
    if h > 0 {
        format!("{h}:{m:02}:{s:02}")
    } else {
        format!("{m:02}:{s:02}")
    }
}

/// The tray tooltip's line for the timer.
pub fn tray_line(state: TimerState, remaining_seconds: u32, english: bool) -> String {
    let (name, paused, over) = if english {
        ("Study session", "paused", "Study session over")
    } else {
        ("Lerneinheit", "pausiert", "Lerneinheit vorbei")
    };
    let clock = clock_text(remaining_seconds);
    match state {
        TimerState::Running => format!("{name} · {clock}"),
        TimerState::Paused => format!("{name} · {paused} · {clock}"),
        TimerState::Done => over.to_owned(),
    }
}

/// The words of the timer's tray entries.
struct MenuWords {
    pause: &'static str,
    resume: &'static str,
    stop: &'static str,
    open: &'static str,
}

fn menu_words(english: bool) -> MenuWords {
    if english {
        MenuWords {
            pause: "Pause",
            resume: "Resume",
            stop: "End Study Session",
            open: "Open Learning Companion",
        }
    } else {
        MenuWords {
            pause: "Pausieren",
            resume: "Fortsetzen",
            stop: "Lerneinheit beenden",
            open: "Lernbegleitung öffnen",
        }
    }
}

/// The toast when the time is up.
fn over_toast(label: &str, english: bool) -> Toast {
    let body = match (english, label.is_empty()) {
        (false, true) => "Halte kurz fest, was du geschafft hast.".to_owned(),
        (false, false) => format!("„{label}“ – halte kurz fest, was du geschafft hast."),
        (true, true) => "Take a moment to note what you got done.".to_owned(),
        (true, false) => format!("“{label}” – take a moment to note what you got done."),
    };
    Toast {
        title: tray_line(TimerState::Done, 0, english),
        body,
        action: Some(LEARNING_ROUTE.to_owned()),
    }
}

struct TrayItems<R: Runtime> {
    toggle: MenuItem<R>,
    stop: MenuItem<R>,
    open: MenuItem<R>,
    separator: PredefinedMenuItem<R>,
}

/// Shows the timer in the web view, the tray and as a toast.
pub struct TauriSink<R: Runtime> {
    app: AppHandle<R>,
    items: Mutex<Option<TrayItems<R>>>,
}

impl<R: Runtime> TauriSink<R> {
    pub fn new(app: AppHandle<R>) -> Self {
        Self { app, items: Mutex::new(None) }
    }

    fn english(&self) -> bool {
        self.app
            .try_state::<AppStore>()
            .and_then(|store| store.account())
            .is_some_and(|account| account.locale.starts_with("en"))
    }

    fn add_items(&self) -> tauri::Result<TrayItems<R>> {
        let app = &self.app;
        let words = menu_words(self.english());
        let items = TrayItems {
            toggle: MenuItem::with_id(app, MENU_TOGGLE, words.pause, true, None::<&str>)?,
            stop: MenuItem::with_id(app, MENU_STOP, words.stop, true, None::<&str>)?,
            open: MenuItem::with_id(app, MENU_OPEN, words.open, true, None::<&str>)?,
            separator: PredefinedMenuItem::separator(app)?,
        };
        if let Some(menu) = app.try_state::<TrayMenu<R>>() {
            menu.0.insert_items(&[&items.toggle, &items.stop, &items.open, &items.separator], 0)?;
        }
        Ok(items)
    }

    fn update_menu(&self, timer: Option<&TimerSnapshot>) -> tauri::Result<()> {
        let mut items = lock(&self.items);
        match (timer, items.as_ref()) {
            (None, None) => Ok(()),
            (None, Some(current)) => {
                if let Some(menu) = self.app.try_state::<TrayMenu<R>>() {
                    menu.0.remove(&current.toggle)?;
                    menu.0.remove(&current.stop)?;
                    menu.0.remove(&current.open)?;
                    menu.0.remove(&current.separator)?;
                }
                *items = None;
                Ok(())
            }
            (Some(timer), _) => {
                if items.is_none() {
                    *items = Some(self.add_items()?);
                }
                let Some(current) = items.as_ref() else { return Ok(()) };
                let live = timer.state != TimerState::Done;
                let words = menu_words(self.english());
                let toggle =
                    if timer.state == TimerState::Paused { words.resume } else { words.pause };
                current.toggle.set_text(toggle)?;
                current.toggle.set_enabled(live)?;
                // A finished one is closed with its wrap-up in the window.
                current.stop.set_enabled(live)?;
                Ok(())
            }
        }
    }
}

impl<R: Runtime> TimerSink for TauriSink<R> {
    fn tick(&self, tick: TimerTick) {
        let _ = self.app.emit_to(MAIN_WINDOW, TICK_EVENT, tick);
        let _ = self.app.emit_to(mini_timer::MINI_WINDOW, TICK_EVENT, tick);
        if tick.remaining_seconds.is_multiple_of(TOOLTIP_STEP_SECONDS) {
            let line = tray_line(tick.state, tick.remaining_seconds, self.english());
            tray::set_timer_line(&self.app, Some(line));
        }
    }

    // Never on the main thread: `mini_timer::sync` builds or destroys a
    // window, which waits for the main thread, while the timer's lock is held.
    fn changed(&self, timer: Option<&TimerSnapshot>) {
        let _ = self.app.emit_to(MAIN_WINDOW, STATE_EVENT, timer);
        mini_timer::sync(&self.app, timer);
        let _ = self.app.emit_to(mini_timer::MINI_WINDOW, STATE_EVENT, timer);
        crate::nib_pet::set_timer(&self.app, timer);
        let english = self.english();
        let line = timer.map(|t| tray_line(t.state, t.remaining_seconds, english));
        tray::set_timer_line(&self.app, line);
        if let Err(error) = self.update_menu(timer) {
            log::warn!("cannot update the tray menu: {error}");
        }
    }

    fn finished(&self, timer: &TimerSnapshot) {
        let toast = over_toast(&timer.label, self.english());
        if let Err(error) = notify::notify(&self.app, &toast) {
            log::warn!("cannot raise the timer's toast: {error}");
        }
    }
}

/// How often startup looks again whether the poller has bound the store.
const RESTORE_WAIT: Duration = Duration::from_secs(15);

/// At startup: once the store knows the signed-in account, loads the kept
/// timer, so a running one continues (tray, ticks, toast) even when the
/// window is never opened. One `/me` request through the poller's binding;
/// offline it only watches the local store until the poller (the one loop
/// that talks to the platform) has bound it. Signed out it stops: the next
/// call after sign-in picks the timer up.
pub fn restore_when_signed_in<R: Runtime>(app: &AppHandle<R>) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        match poller::ensure_account(&app).await {
            Ok(_) => {}
            Err(AppError::Network(_)) => loop {
                tokio::time::sleep(RESTORE_WAIT).await;
                if app.try_state::<AppStore>().is_some_and(|store| store.is_bound()) {
                    break;
                }
            },
            Err(_) => return,
        }
        let Some(timers) = app.try_state::<Timers>().map(|t| t.inner().clone()) else { return };
        let _ = tauri::async_runtime::spawn_blocking(move || timers.restore()).await;
    });
}

/// The tray's timer items: run off the main thread, the timer may wait for it.
pub fn on_tray_menu<R: Runtime>(app: &AppHandle<R>, id: &str) {
    match id {
        MENU_OPEN => notify::open(app, Some(LEARNING_ROUTE)),
        MENU_TOGGLE | MENU_STOP => {
            let Some(timers) = app.try_state::<Timers>() else { return };
            let timers = timers.inner().clone();
            let stop = id == MENU_STOP;
            tauri::async_runtime::spawn_blocking(move || {
                if stop {
                    timers.stop();
                } else {
                    timers.toggle();
                }
            });
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    use std::sync::atomic::{AtomicU64, Ordering};

    /// A clock the test moves by hand; both clocks move together unless
    /// told otherwise.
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

    fn machine() -> (TimerMachine<TestClock>, TestClock) {
        let clock = TestClock::at(T0);
        (TimerMachine::new(clock.clone()), clock)
    }

    fn running(machine: &mut TimerMachine<TestClock>, minutes: u32) -> TimerSnapshot {
        machine.start("Kapitel 3", minutes, None).unwrap_or_else(|e| panic!("{e}"))
    }

    #[test]
    fn validates_minutes() {
        let (mut m, _) = machine();
        assert!(m.start("x", 4, None).is_err());
        assert!(m.start("x", 241, None).is_err());
        assert!(m.start("x", 0, None).is_err());
        assert!(m.start("x", 5, None).is_ok());
        assert!(m.start("x", 240, None).is_ok());
        let err = m.start("x", 300, None).err().map(|e| e.code());
        assert_eq!(err, Some("invalid_argument"));
    }

    #[test]
    fn cleans_label_and_project() {
        let (mut m, _) = machine();
        let long = "a ".repeat(100);
        let s = m.start(&format!("  Kapitel \n 3 {long}"), 25, Some(" mathe ".into()));
        let s = s.unwrap_or_else(|e| panic!("{e}"));
        assert!(s.label.starts_with("Kapitel 3 a"));
        assert_eq!(s.label.chars().count(), LABEL_MAX_CHARS);
        assert_eq!(s.project.as_deref(), Some("mathe"));
        assert!(m.start("x", 25, Some("p".repeat(65))).is_err());
        let blank = m.start("x", 25, Some("  ".into())).unwrap_or_else(|e| panic!("{e}"));
        assert_eq!(blank.project, None);
    }

    #[test]
    fn counts_down_while_running() {
        let (mut m, clock) = machine();
        let s = running(&mut m, 25);
        assert_eq!(s.state, TimerState::Running);
        assert_eq!(s.total_minutes, 25);
        assert_eq!(s.remaining_seconds, 25 * 60);
        assert_eq!(s.started_at_ms, T0);
        clock.advance(1500);
        let s = m.snapshot().unwrap_or_else(|| panic!("no timer"));
        // Rounded up, as on the web: 1498.5 s left shows as 1499.
        assert_eq!(s.remaining_seconds, 25 * 60 - 1);
        assert_eq!(s.worked_seconds, 1);
    }

    #[test]
    fn pause_stops_the_clock() {
        let (mut m, clock) = machine();
        running(&mut m, 10);
        clock.advance(2 * MIN);
        let paused = m.pause().unwrap_or_else(|| panic!("no timer"));
        assert_eq!(paused.state, TimerState::Paused);
        assert_eq!(paused.remaining_seconds, 8 * 60);
        clock.advance(30 * MIN);
        assert_eq!(m.snapshot().map(|s| s.remaining_seconds), Some(8 * 60));
        assert_eq!(m.poll(), Poll::Idle);
        let resumed = m.resume().unwrap_or_else(|| panic!("no timer"));
        assert_eq!(resumed.state, TimerState::Running);
        clock.advance(MIN);
        let s = m.snapshot().unwrap_or_else(|| panic!("no timer"));
        assert_eq!(s.remaining_seconds, 7 * 60);
        assert_eq!(s.worked_seconds, 3 * 60);
        // Pausing twice or resuming a running one changes nothing.
        assert_eq!(m.resume().map(|s| s.state), Some(TimerState::Running));
        m.pause();
        assert_eq!(m.pause().map(|s| s.remaining_seconds), Some(7 * 60));
    }

    #[test]
    fn reaches_done_at_zero_once() {
        let (mut m, clock) = machine();
        running(&mut m, 5);
        clock.advance(5 * MIN - 1);
        assert_eq!(m.poll(), Poll::Running { remaining_ms: 1 });
        clock.advance(1);
        let Poll::Finished(done) = m.poll() else { panic!("not finished") };
        assert_eq!(done.state, TimerState::Done);
        assert_eq!(done.remaining_seconds, 0);
        assert_eq!(done.worked_seconds, 5 * 60);
        clock.advance(MIN);
        assert_eq!(m.poll(), Poll::Idle);
        // Pause and resume leave a finished timer alone.
        assert_eq!(m.pause().map(|s| s.state), Some(TimerState::Done));
        assert_eq!(m.resume().map(|s| s.state), Some(TimerState::Done));
    }

    #[test]
    fn stop_after_a_minute_asks_for_the_wrap_up() {
        let (mut m, clock) = machine();
        running(&mut m, 25);
        clock.advance(12 * MIN + 400);
        let done = m.stop().unwrap_or_else(|| panic!("cleared"));
        assert_eq!(done.state, TimerState::Done);
        assert_eq!(done.worked_seconds, 12 * 60);
        // Stopping a finished timer discards it.
        assert_eq!(m.stop(), None);
        assert_eq!(m.snapshot(), None);
    }

    #[test]
    fn stop_within_the_first_minute_clears() {
        let (mut m, clock) = machine();
        running(&mut m, 25);
        clock.advance(59_000);
        assert_eq!(m.stop(), None);
        assert_eq!(m.snapshot(), None);
        assert_eq!(m.stop(), None);
    }

    #[test]
    fn start_replaces_the_running_timer() {
        let (mut m, clock) = machine();
        running(&mut m, 25);
        clock.advance(3 * MIN);
        let s = m.start("Pause", 5, None).unwrap_or_else(|e| panic!("{e}"));
        assert_eq!((s.label.as_str(), s.remaining_seconds), ("Pause", 300));
    }

    #[test]
    fn sleep_counts_and_a_clock_set_back_does_not_add_time() {
        let (mut m, clock) = machine();
        running(&mut m, 30);
        // The PC sleeps 10 minutes: only the wall clock moves.
        clock.advance_wall(10 * MIN);
        assert_eq!(m.snapshot().map(|s| s.remaining_seconds), Some(20 * 60));
        // The next tick keeps it.
        assert_eq!(m.poll(), Poll::Running { remaining_ms: 20 * MIN });
        // The wall clock is set back an hour: the monotonic clock rules.
        clock.set_wall_back(60 * MIN);
        clock.advance(MIN);
        assert_eq!(m.snapshot().map(|s| s.remaining_seconds), Some(19 * 60));
    }

    #[test]
    fn persistence_round_trip() {
        let (mut m, clock) = machine();
        m.start("Kapitel 3", 25, Some("mathe".into())).unwrap_or_else(|e| panic!("{e}"));
        clock.advance(5 * MIN);
        m.pause();
        let kept = m.persisted().unwrap_or_else(|| panic!("nothing kept"));
        let json = serde_json::to_string(&kept).unwrap_or_default();
        let back: PersistedTimer = serde_json::from_str(&json).unwrap_or_else(|e| panic!("{e}"));
        assert_eq!(back, kept);

        // A later start of the app: a new monotonic origin, an hour later.
        let later = TestClock::at(T0 + 65 * MIN);
        let mut again = TimerMachine::new(later);
        let s = again.restore(back).unwrap_or_else(|| panic!("dropped"));
        assert_eq!(s.state, TimerState::Paused);
        assert_eq!(s.remaining_seconds, 20 * 60);
        assert_eq!(s.label, "Kapitel 3");
        assert_eq!(s.project.as_deref(), Some("mathe"));
        assert_eq!(s.started_at_ms, T0);
    }

    #[test]
    fn restart_continues_a_running_timer_from_the_wall_clock() {
        let (mut m, clock) = machine();
        running(&mut m, 25);
        clock.advance(5 * MIN);
        m.pause();
        m.resume();
        let kept = m.persisted().unwrap_or_else(|| panic!("nothing kept"));
        // Closed for 3 minutes.
        let later = TestClock::at(T0 + 8 * MIN);
        let mut again = TimerMachine::new(later.clone());
        let s = again.restore(kept).unwrap_or_else(|| panic!("dropped"));
        assert_eq!(s.state, TimerState::Running);
        assert_eq!(s.remaining_seconds, 17 * 60);
        later.advance(MIN);
        assert_eq!(again.snapshot().map(|s| s.remaining_seconds), Some(16 * 60));
    }

    #[test]
    fn restart_after_the_end_passed_is_done_with_the_wrap_up_pending() {
        let (mut m, _) = machine();
        running(&mut m, 25);
        let kept = m.persisted().unwrap_or_else(|| panic!("nothing kept"));
        let mut again = TimerMachine::new(TestClock::at(T0 + 3 * 60 * MIN));
        let s = again.restore(kept).unwrap_or_else(|| panic!("dropped"));
        assert_eq!(s.state, TimerState::Done);
        assert_eq!(s.remaining_seconds, 0);
        assert_eq!(s.worked_seconds, 25 * 60);
        assert_eq!(again.poll(), Poll::Idle);
    }

    #[test]
    fn restore_drops_what_makes_no_sense() {
        let (mut m, _) = machine();
        running(&mut m, 25);
        let good = m.persisted().unwrap_or_else(|| panic!("nothing kept"));
        let mut again = TimerMachine::new(TestClock::at(T0));
        for bad in [
            PersistedTimer { v: 9, ..good.clone() },
            PersistedTimer { total_seconds: 61, ..good.clone() },
            PersistedTimer { total_seconds: 300 * 60, ..good.clone() },
        ] {
            assert_eq!(again.restore(bad), None);
        }
        // Remaining beyond the total is capped.
        let s = again.restore(PersistedTimer { remaining_ms: u64::MAX, ..good });
        assert_eq!(s.map(|s| s.remaining_seconds), Some(25 * 60));
    }

    #[test]
    fn serializes_for_the_ui() {
        let (mut m, _) = machine();
        let s = running(&mut m, 25);
        let json = serde_json::to_value(&s).unwrap_or_default();
        assert_eq!(json["state"], "running");
        assert_eq!(json["totalMinutes"], 25);
        assert_eq!(json["remainingSeconds"], 1500);
        assert_eq!(json["startedAtMs"], T0);
        assert!(json.get("project").is_none());
        let tick = TimerTick { remaining_seconds: 3, state: TimerState::Done };
        let json = serde_json::to_value(tick).unwrap_or_default();
        assert_eq!(json, serde_json::json!({"remainingSeconds": 3, "state": "done"}));
    }

    #[test]
    fn tray_shows_the_clock() {
        assert_eq!(tray_line(TimerState::Running, 23 * 60 + 14, false), "Lerneinheit · 23:14");
        assert_eq!(tray_line(TimerState::Paused, 65, false), "Lerneinheit · pausiert · 01:05");
        assert_eq!(tray_line(TimerState::Running, 4 * 3600, false), "Lerneinheit · 4:00:00");
        assert_eq!(tray_line(TimerState::Done, 0, false), "Lerneinheit vorbei");
        assert_eq!(tray_line(TimerState::Paused, 65, true), "Study session · paused · 01:05");
        assert_eq!(tray_line(TimerState::Done, 0, true), "Study session over");
        let toast = over_toast("Kapitel 3", true);
        assert_eq!(toast.title, "Study session over");
        assert_eq!(toast.body, "“Kapitel 3” – take a moment to note what you got done.");
    }

    #[test]
    fn tick_delay_follows_the_shown_second() {
        assert_eq!(next_tick_delay(1_500_000), Duration::from_millis(1015));
        assert_eq!(next_tick_delay(1_499_250), Duration::from_millis(265));
    }

    #[derive(Default)]
    struct Recorder {
        events: Mutex<Vec<String>>,
    }

    impl TimerSink for Arc<Recorder> {
        fn tick(&self, tick: TimerTick) {
            lock(&self.events).push(format!("tick {}", tick.remaining_seconds));
        }

        fn changed(&self, timer: Option<&TimerSnapshot>) {
            let what = timer.map_or("none".to_owned(), |t| format!("{:?}", t.state));
            lock(&self.events).push(format!("state {what}"));
        }

        fn finished(&self, timer: &TimerSnapshot) {
            lock(&self.events).push(format!("finished {}", timer.total_minutes));
        }
    }

    struct SharedStore(Arc<MemoryStore>);

    impl TimerStore for SharedStore {
        fn load(&self) -> AppResult<Option<PersistedTimer>> {
            self.0.load()
        }

        fn save(&self, timer: Option<&PersistedTimer>) -> AppResult<()> {
            self.0.save(timer)
        }
    }

    fn timers() -> (Timers, TestClock, Arc<Recorder>, Arc<MemoryStore>) {
        let clock = TestClock::at(T0);
        let recorder = Arc::new(Recorder::default());
        let store = Arc::new(MemoryStore::default());
        let timers = Timers::new(
            Box::new(clock.clone()),
            Box::new(SharedStore(store.clone())),
            Box::new(recorder.clone()),
            false,
        );
        (timers, clock, recorder, store)
    }

    fn events(recorder: &Recorder) -> Vec<String> {
        std::mem::take(&mut *lock(&recorder.events))
    }

    #[test]
    fn timers_persist_and_announce_each_change() {
        let (timers, clock, recorder, store) = timers();
        assert!(timers.start("Lesen", 5, None).is_ok());
        assert_eq!(store.load().ok().flatten().map(|t| t.state), Some(TimerState::Running));
        clock.advance(2 * MIN);
        assert!(timers.tick().is_some());
        timers.pause();
        assert_eq!(store.load().ok().flatten().map(|t| t.remaining_ms), Some(3 * MIN));
        // Nothing to change: no announcement, no write.
        timers.pause();
        assert_eq!(timers.tick(), None);
        timers.toggle();
        assert_eq!(timers.state().map(|s| s.state), Some(TimerState::Running));
        clock.advance(3 * MIN);
        assert_eq!(timers.tick(), None);
        assert_eq!(store.load().ok().flatten().map(|t| t.state), Some(TimerState::Done));
        timers.stop();
        assert_eq!(store.load().ok().flatten(), None);
        assert_eq!(
            events(&recorder),
            [
                "state Running",
                "tick 180",
                "state Paused",
                "state Running",
                "tick 0",
                "state Done",
                "finished 5",
                "state none",
            ]
        );
    }

    #[test]
    fn timers_restore_from_the_store() {
        let (timers, clock, recorder, store) = timers();
        assert!(timers.start("Lesen", 25, None).is_ok());
        let kept = store.load().ok().flatten();
        clock.advance(30 * MIN);
        let (again, _, recorder2, store2) = self::timers();
        assert!(store2.save(kept.as_ref()).is_ok());
        let s = again.restore();
        // The second instance's clock starts at T0: nothing passed yet.
        assert_eq!(s.map(|s| s.state), Some(TimerState::Running));
        assert_eq!(events(&recorder2), ["state Running"]);
        drop(events(&recorder));
        // The first one, read after the end: done, and said so once.
        assert_eq!(timers.state().map(|s| s.state), Some(TimerState::Done));
        assert_eq!(timers.state().map(|s| s.state), Some(TimerState::Done));
        assert_eq!(events(&recorder), ["state Done", "finished 25"]);
        timers.clear();
        assert_eq!(timers.state(), None);
    }
}
