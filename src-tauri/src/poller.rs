//! The background poller: one task, while someone is signed in, also when
//! the window lives only in the tray.
//!
//! - It asks the platform through the core's authorized HTTP path
//!   ([`CoreFetch`] → `http::Authorized`), so a token refresh is the
//!   [`AuthManager`](crate::auth::AuthManager)'s single-flight one, never a
//!   second.
//! - It first binds the local store to the account (`GET /api/v1/me/`) and
//!   reads the feature switches (`GET /api/v1/client/config/`, with the token
//!   so they are narrowed to the person; kept [`CONFIG_TTL`]).
//! - Each [`PollTarget`] runs only while its switch is on, at the interval
//!   the server suggests (default [`DEFAULT_INTERVAL`], at least
//!   [`MIN_INTERVAL`]). Errors back off exponentially; a 429 waits at least
//!   its `Retry-After`; without a network it backs off to [`OFFLINE_MAX`]
//!   and so pauses until the network is back.
//! - Targets: [`InboxTarget`] (`GET /api/v1/inbox/summary/`),
//!   [`DictationTarget`] (`GET /api/v1/dictation/config/`, handed to
//!   [`Dictation`]), `learning::LearningTarget` (the Lernbegleitung's
//!   state and overview: the planned session's toast), and in
//!   `activity.rs` the balance, the running jobs and the quick bar's switch,
//!   `reminders::CalendarTarget` (Nib's appointment reminders) and
//!   `flashcard_reminder::FlashcardTarget` (the daily flashcard reminder) and
//!   `course_deadline_reminder::CourseDeadlineTarget` (the course-deadline reminder).
//! - New inbox messages toast unless the person turned inbox toasts or
//!   their kind off ([`InboxToastFilter`]); the count is kept either way.
//!   The UI reports counts the platform answered it ([`report_unread`]).
//!
//! The inbox and dictation routes are in the contract (in the synced
//! `contract/openapi.yaml`): [`InboxSummary`] and
//! [`DictationConfig`](crate::dictation::catalog::DictationConfig) mirror
//! its `InboxSummary` and `DictationConfig` schemas, only the fields read;
//! re-check them when a `npm run contract:sync` changes those schemas.

use std::future::Future;
use std::pin::Pin;
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, Runtime};
use tauri_plugin_http::reqwest::{self, header, Method};
use tokio::sync::watch;
use url::Url;

use crate::config;
use crate::dictation::catalog::DictationConfig;
use crate::dictation::Dictation;
use crate::error::{AppError, AppResult};
use crate::http::{self, Authorized, SendError};
use crate::instance::Session;
use crate::notify::{self, Toast};
use crate::store::{keys, AppStore};
use crate::tray;

/// The interval when the server suggests none.
pub const DEFAULT_INTERVAL: Duration = Duration::from_secs(30);
/// Never poll more often, whatever the server says.
pub const MIN_INTERVAL: Duration = Duration::from_secs(15);
/// Never wait longer between two polls of a working target.
const MAX_INTERVAL: Duration = Duration::from_secs(60 * 60);
/// Longest wait after errors.
pub const MAX_BACKOFF: Duration = Duration::from_secs(15 * 60);
/// Longest wait without a network: the poller checks back this often.
pub const OFFLINE_MAX: Duration = Duration::from_secs(5 * 60);
/// How long the feature switches are trusted.
pub const CONFIG_TTL: Duration = Duration::from_secs(5 * 60);
/// More toasts than this at once become one summary toast.
const MAX_SINGLE_TOASTS: usize = 3;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
/// A summary is a few kilobytes; anything far larger is refused.
const MAX_REPLY_BYTES: usize = 1024 * 1024;

/// Emitted with [`Unread`] whenever the unread count is known or changes.
pub const UNREAD_EVENT: &str = "inbox://unread";

/// The payload of [`UNREAD_EVENT`]; `count` is `None` while the inbox is off.
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct Unread {
    pub count: Option<u32>,
}

pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// What an authorized GET answered.
pub struct Reply {
    pub status: u16,
    pub retry_after: Option<Duration>,
    pub body: Vec<u8>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum FetchError {
    /// No grant, or the platform refused it after a refresh.
    SignedOut,
    /// The request did not reach the platform.
    Offline,
    Failed(String),
}

/// Authorized GETs under the instance. The app's is [`CoreFetch`]; tests
/// script one.
pub trait Fetch: Send + Sync {
    /// `path` is relative to the instance base and may carry a query.
    fn get<'a>(&'a self, path: &'a str) -> BoxFuture<'a, Result<Reply, FetchError>>;
}

/// Where results go: toasts, the unread count and dictation's settings.
pub trait Sink: Send + Sync {
    fn toast(&self, toast: Toast);
    fn unread(&self, count: Option<u32>);
    /// The platform's dictation settings (`None`: off for the person),
    /// fetched in the store's `epoch`: a sign-out since then drops them.
    fn dictation_config(&self, epoch: u64, config: Option<DictationConfig>);
    /// The Lernbegleitung's next planned session (`None`: nothing to
    /// remind of), fetched in the store's `epoch`; see `learning.rs`.
    fn planned_session(&self, _epoch: u64, _session: Option<crate::learning::PlannedSession>) {}
    /// The signed-in account's language, for what has words of its own (the tray, the
    /// small windows' titles).
    fn language(&self, _english: bool) {}
    /// The tray's balance line (`None`: credits off or signed out); see `activity.rs`.
    fn credits(&self, _line: Option<String>) {}
    /// The tray's running-jobs line (`None`: nothing runs).
    fn running(&self, _line: Option<String>) {}
    /// A tool run finished; the app's sink drops it while a window has the focus.
    fn run_finished(&self, toast: Toast) {
        self.toast(toast);
    }
    /// The platform's quick bar switch for the person.
    fn quick_bar(&self, _offered: bool) {}
    /// The platform's Nibdive switch (`features.computer_use`).
    fn computer_use(&self, _offered: bool) {}
    /// The platform's Nib switch for the person, for Nib's desktop window.
    fn nib_pet(&self, _offered: bool) {}
    /// Nib's equipped skin (`equipped_outfit`), for Nib's desktop window.
    fn nib_skin(&self, _slug: Option<String>) {}
    /// A tool run the person started finished (`route` opens its result);
    /// Nib's desktop window cheers or looks puzzled.
    fn pet_run_finished(&self, _succeeded: bool, _route: Option<String>) {}
    /// The upcoming timed appointments for Nib's reminders (`None`:
    /// nothing to remind of), read in the store's `epoch`; see `reminders.rs`.
    fn appointments(&self, _epoch: u64, _list: Option<Vec<crate::reminders::Appointment>>) {}
}

#[derive(Debug, PartialEq, Eq)]
pub enum PollError {
    SignedOut,
    Offline,
    RateLimited(Option<Duration>),
    Failed,
}

impl From<FetchError> for PollError {
    fn from(error: FetchError) -> Self {
        match error {
            FetchError::SignedOut => Self::SignedOut,
            FetchError::Offline => Self::Offline,
            FetchError::Failed(_) => Self::Failed,
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum Outcome {
    /// Done; poll again after the server's interval (if it named one).
    Again(Option<Duration>),
    /// The server says the feature is off for the person (`403`).
    Disabled,
}

/// What a target may use during one poll.
pub struct Ctx<'a> {
    pub fetch: &'a dyn Fetch,
    pub store: &'a AppStore,
    pub sink: &'a dyn Sink,
}

impl Ctx<'_> {
    /// The person's language for the core's own texts.
    pub fn english(&self) -> bool {
        self.store.account().is_some_and(|a| a.locale.starts_with("en"))
    }
}

/// One thing the poller keeps current. Register new ones in [`targets`].
pub trait PollTarget: Send + Sync {
    /// The `ClientConfig.features` switch that turns it on.
    fn feature(&self) -> &'static str;
    fn poll<'a>(&'a self, ctx: &'a Ctx<'a>) -> BoxFuture<'a, Result<Outcome, PollError>>;
    /// Called when the switch goes off (or the server answers `403`).
    fn disabled(&self, _sink: &dyn Sink) {}
}

/// Every target the poller runs.
pub fn targets() -> Vec<Box<dyn PollTarget>> {
    vec![
        Box::new(InboxTarget),
        Box::new(DictationTarget),
        Box::new(crate::learning::LearningTarget),
        Box::new(crate::activity::CreditsTarget::default()),
        Box::new(crate::activity::RunsTarget::default()),
        Box::new(crate::activity::QuickBarTarget),
        Box::new(crate::activity::ComputerUseTarget),
        Box::new(crate::activity::NibPetTarget),
        Box::new(crate::reminders::CalendarTarget::default()),
        Box::new(crate::flashcard_reminder::FlashcardTarget),
        Box::new(crate::course_deadline_reminder::CourseDeadlineTarget),
    ]
}

/// When to poll next, after successes and failures.
#[derive(Debug, Default)]
pub struct Schedule {
    failures: u32,
}

impl Schedule {
    /// After a success: the server's interval, clamped; failures forgotten.
    pub fn success(&mut self, suggested: Option<Duration>) -> Duration {
        self.failures = 0;
        suggested.unwrap_or(DEFAULT_INTERVAL).clamp(MIN_INTERVAL, MAX_INTERVAL)
    }

    /// After a failure: doubling from [`DEFAULT_INTERVAL`], capped; a 429
    /// waits at least its `Retry-After`.
    pub fn failure(&mut self, error: &PollError) -> Duration {
        self.failures = self.failures.saturating_add(1);
        let cap = if *error == PollError::Offline { OFFLINE_MAX } else { MAX_BACKOFF };
        let doubled = DEFAULT_INTERVAL.saturating_mul(1 << self.failures.saturating_sub(1).min(10));
        let wait = doubled.min(cap);
        match error {
            PollError::RateLimited(Some(after)) => (*after).clamp(MIN_INTERVAL, MAX_INTERVAL),
            _ => wait,
        }
    }
}

/// Binds the store to the signed-in account (`GET /api/v1/me/`). The
/// store's epoch is read before the request: if the person signed out (or
/// signed in again) while it was on its way, the answer is dropped and the
/// caller sees `SignedOut`.
pub async fn bind_account(fetch: &dyn Fetch, store: &AppStore) -> Result<(), PollError> {
    #[derive(Deserialize)]
    struct Me {
        user: User,
    }
    #[derive(Deserialize)]
    struct User {
        id: String,
        #[serde(default)]
        locale: String,
    }
    let epoch = store.epoch();
    let reply = fetch.get("api/v1/me/").await?;
    let me: Me = json_reply(&reply)?;
    if me.user.id.is_empty() {
        return Err(PollError::Failed);
    }
    if store.bind_account(epoch, &me.user.id, &me.user.locale) {
        Ok(())
    } else {
        log::info!("the account changed while /me was asked; not binding the store");
        Err(PollError::SignedOut)
    }
}

/// The feature switches for the person (`GET /api/v1/client/config/`).
async fn read_features(fetch: &dyn Fetch) -> Result<serde_json::Value, PollError> {
    #[derive(Deserialize)]
    struct Config {
        #[serde(default)]
        features: serde_json::Value,
    }
    let reply = fetch.get("api/v1/client/config/").await?;
    let config: Config = json_reply(&reply)?;
    Ok(config.features)
}

pub fn json_reply<T: for<'de> Deserialize<'de>>(reply: &Reply) -> Result<T, PollError> {
    match reply.status {
        200..=299 => serde_json::from_slice(&reply.body).map_err(|_| PollError::Failed),
        401 => Err(PollError::SignedOut),
        429 => Err(PollError::RateLimited(reply.retry_after)),
        _ => Err(PollError::Failed),
    }
}

/// What the loop does after a tick.
#[derive(Debug, PartialEq, Eq)]
pub enum Step {
    Sleep(Duration),
    /// Signed out: the poller ends; sign-in starts it again.
    Stop,
}

struct Entry {
    target: Box<dyn PollTarget>,
    due: Option<Instant>,
    schedule: Schedule,
    /// Whether the switch was on last time; `None` before the first look.
    active: Option<bool>,
}

/// The poller's state between ticks.
pub struct Engine {
    fetch: Box<dyn Fetch>,
    store: AppStore,
    sink: Box<dyn Sink>,
    entries: Vec<Entry>,
    features: Option<(Instant, serde_json::Value)>,
    /// After a failed re-read of the switches (old ones kept): not before
    /// this. Backs off with `setup`, so an erroring server is not asked
    /// every second.
    config_retry: Option<Instant>,
    setup: Schedule,
}

impl Engine {
    pub fn new(
        fetch: Box<dyn Fetch>,
        store: AppStore,
        sink: Box<dyn Sink>,
        targets: Vec<Box<dyn PollTarget>>,
    ) -> Self {
        let entries = targets
            .into_iter()
            .map(|target| Entry { target, due: None, schedule: Schedule::default(), active: None })
            .collect();
        Self {
            fetch,
            store,
            sink,
            entries,
            features: None,
            config_retry: None,
            setup: Schedule::default(),
        }
    }

    /// One pass: account, switches, then every target that is due.
    pub async fn tick(&mut self, now: Instant) -> Step {
        if !self.store.is_bound() {
            match bind_account(self.fetch.as_ref(), &self.store).await {
                Ok(()) => {}
                Err(PollError::SignedOut) => return Step::Stop,
                Err(error) => return Step::Sleep(self.setup.failure(&error)),
            }
        }
        let english = self.store.account().is_some_and(|a| a.locale.starts_with("en"));
        self.sink.language(english);
        let stale = self.features.as_ref().is_none_or(|(at, _)| now >= *at + CONFIG_TTL)
            && self.config_retry.is_none_or(|retry| now >= retry);
        if stale {
            match read_features(self.fetch.as_ref()).await {
                Ok(features) => {
                    self.features = Some((now, features));
                    self.config_retry = None;
                }
                Err(PollError::SignedOut) => return Step::Stop,
                // Without any switches, wait and try again.
                Err(error) if self.features.is_none() => {
                    return Step::Sleep(self.setup.failure(&error));
                }
                // Keep the switches we had and back off (a 429 waits its
                // `Retry-After`); their TTL is already past.
                Err(error) => {
                    log::debug!("reading the switches failed ({error:?}); backing off");
                    self.config_retry = Some(now + self.setup.failure(&error));
                }
            }
        }
        if self.config_retry.is_none() {
            self.setup = Schedule::default();
        }
        let (config_at, features) = match &self.features {
            Some((at, features)) => (*at, features.clone()),
            None => return Step::Sleep(DEFAULT_INTERVAL),
        };
        let recheck = self.config_retry.unwrap_or(config_at + CONFIG_TTL);
        let ctx = Ctx { fetch: self.fetch.as_ref(), store: &self.store, sink: self.sink.as_ref() };
        for entry in &mut self.entries {
            if entry.due.is_some_and(|due| due > now) {
                continue;
            }
            let on = features[entry.target.feature()] == serde_json::Value::Bool(true);
            if !on {
                if entry.active == Some(true) {
                    entry.target.disabled(ctx.sink);
                }
                entry.active = Some(false);
                entry.due = Some(recheck.max(now + MIN_INTERVAL));
                continue;
            }
            match entry.target.poll(&ctx).await {
                Ok(Outcome::Again(suggested)) => {
                    entry.active = Some(true);
                    entry.due = Some(now + entry.schedule.success(suggested));
                }
                Ok(Outcome::Disabled) => {
                    if entry.active != Some(false) {
                        entry.target.disabled(ctx.sink);
                    }
                    entry.active = Some(false);
                    entry.due = Some(now + CONFIG_TTL);
                }
                Err(PollError::SignedOut) => return Step::Stop,
                Err(error) => {
                    log::debug!("poll failed ({error:?}); backing off");
                    entry.due = Some(now + entry.schedule.failure(&error));
                }
            }
        }
        let next =
            self.entries.iter().filter_map(|e| e.due).chain([recheck]).min().unwrap_or(recheck);
        Step::Sleep(next.saturating_duration_since(now).max(Duration::from_secs(1)))
    }
}

/// Runs `engine` until stopped or signed out.
pub async fn run(mut engine: Engine, mut stop: watch::Receiver<bool>) {
    loop {
        if *stop.borrow() {
            break;
        }
        let Step::Sleep(wait) = engine.tick(Instant::now()).await else { break };
        match tokio::time::timeout(wait, stop.changed()).await {
            Err(_elapsed) => {}
            Ok(Ok(())) if !*stop.borrow() => {}
            Ok(_) => break,
        }
    }
}

// ---------------------------------------------------------------------------
// The inbox (tag `inbox`).

/// `InboxSummary` as the platform's working tree defines it.
#[derive(Debug, Deserialize)]
pub struct InboxSummary {
    pub unread_count: u32,
    #[serde(default)]
    pub latest: Option<InboxLatest>,
    #[serde(default)]
    pub new: Vec<InboxItem>,
    #[serde(default)]
    pub poll_seconds: Option<u64>,
}

#[derive(Debug, Deserialize)]
pub struct InboxLatest {
    pub id: String,
}

/// A page of `listInbox`, only the messages.
#[derive(Debug, Deserialize)]
struct InboxPage {
    #[serde(default)]
    messages: Vec<InboxItem>,
}

/// The parts of an `InboxMessage` a toast shows.
#[derive(Debug, Deserialize)]
pub struct InboxItem {
    /// Open set (`task`, `assistant`, …); decides whether it may toast.
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub subject: String,
    #[serde(default)]
    pub sender: Option<InboxSender>,
}

#[derive(Debug, Deserialize)]
pub struct InboxSender {
    #[serde(default)]
    pub name: String,
}

/// The inbox route in the UI.
pub const INBOX_ROUTE: &str = "/inbox";
/// What is kept as the last message seen while the inbox holds none, so the
/// first one that arrives counts as new (no message has this id).
const NONE_SEEN: &str = "";
/// The unread messages behind that first arrival (`listInbox`).
const FIRST_MESSAGES_PATH: &str = "api/v1/inbox/?unread=true&limit=20";

/// The person's local choice which new messages toast (Einstellungen →
/// Benachrichtigungen): all of them, none, or all but some kinds. The
/// general switch `settings.notifications` is checked by [`notify::notify`].
#[derive(Debug, PartialEq, Eq)]
pub struct InboxToastFilter {
    on: bool,
    muted: Vec<String>,
}

impl InboxToastFilter {
    pub fn read(store: &AppStore) -> Self {
        Self {
            on: store.read::<bool>(keys::INBOX_TOASTS).unwrap_or(true),
            muted: store.read::<Vec<String>>(keys::INBOX_MUTED_KINDS).unwrap_or_default(),
        }
    }

    pub fn wants(&self, kind: &str) -> bool {
        self.on && !self.muted.iter().any(|muted| muted == kind)
    }
}

/// Keeps the unread count current and announces new messages.
pub struct InboxTarget;

impl InboxTarget {
    fn toasts(new: &[&InboxItem], english: bool) -> Vec<Toast> {
        let action = Some(INBOX_ROUTE.to_owned());
        if new.len() > MAX_SINGLE_TOASTS {
            let count = new.len();
            let title = if english {
                format!("{count} new messages")
            } else {
                format!("{count} neue Nachrichten")
            };
            let body = new
                .iter()
                .take(MAX_SINGLE_TOASTS)
                .map(|item| item.subject.trim())
                .filter(|subject| !subject.is_empty())
                .collect::<Vec<_>>()
                .join(" · ");
            return vec![Toast { title, body, action }];
        }
        new.iter()
            .map(|item| Toast {
                title: if item.subject.trim().is_empty() {
                    (if english { "New message" } else { "Neue Nachricht" }).to_owned()
                } else {
                    item.subject.clone()
                },
                body: item.sender.as_ref().map(|s| s.name.clone()).unwrap_or_default(),
                action: action.clone(),
            })
            .collect()
    }

    async fn run(&self, ctx: &Ctx<'_>) -> Result<Outcome, PollError> {
        let since: Option<String> = ctx.store.read(keys::INBOX_LAST_SEEN);
        let path = match since.as_deref().filter(|id| *id != NONE_SEEN) {
            Some(id) => {
                let id: String = url::form_urlencoded::byte_serialize(id.as_bytes()).collect();
                format!("api/v1/inbox/summary/?since={id}")
            }
            None => "api/v1/inbox/summary/".to_owned(),
        };
        let reply = ctx.fetch.get(&path).await?;
        if reply.status == 403 {
            return Ok(Outcome::Disabled);
        }
        let summary: InboxSummary = json_reply(&reply)?;
        ctx.sink.unread(Some(summary.unread_count));
        // The first run only notes where the inbox stands: history never toasts.
        if since.is_some() {
            // Without a `since` the summary names nothing new: after an empty
            // inbox, everything unread is.
            let first = if since.as_deref() == Some(NONE_SEEN) && summary.latest.is_some() {
                json_reply::<InboxPage>(&ctx.fetch.get(FIRST_MESSAGES_PATH).await?)?.messages
            } else {
                Vec::new()
            };
            let filter = InboxToastFilter::read(ctx.store);
            let wanted: Vec<&InboxItem> =
                summary.new.iter().chain(&first).filter(|item| filter.wants(&item.kind)).collect();
            for toast in Self::toasts(&wanted, ctx.english()) {
                ctx.sink.toast(toast);
            }
        }
        let seen = match &summary.latest {
            Some(latest) => Some(latest.id.as_str()),
            None => since.is_none().then_some(NONE_SEEN),
        };
        if let Some(seen) = seen.filter(|seen| since.as_deref() != Some(seen)) {
            if let Err(error) = ctx.store.set(keys::INBOX_LAST_SEEN, &seen) {
                log::warn!("cannot keep the last seen message: {error}");
            }
        }
        Ok(Outcome::Again(summary.poll_seconds.map(Duration::from_secs)))
    }
}

impl PollTarget for InboxTarget {
    fn feature(&self) -> &'static str {
        "inbox"
    }

    fn poll<'a>(&'a self, ctx: &'a Ctx<'a>) -> BoxFuture<'a, Result<Outcome, PollError>> {
        Box::pin(self.run(ctx))
    }

    fn disabled(&self, sink: &dyn Sink) {
        sink.unread(None);
    }
}

// ---------------------------------------------------------------------------
// Dictation's settings (tag `dictation`).

/// The route of the platform's dictation settings.
pub const DICTATION_CONFIG_PATH: &str = "api/v1/dictation/config/";

/// `GET /api/v1/dictation/config/`: `None` when the platform answers `403`
/// (dictation is off for the person).
async fn get_dictation_config(fetch: &dyn Fetch) -> Result<Option<DictationConfig>, PollError> {
    let reply = fetch.get(DICTATION_CONFIG_PATH).await?;
    if reply.status == 403 {
        return Ok(None);
    }
    json_reply(&reply).map(Some)
}

/// Dictation's settings for a one-off refresh (`dictation_refresh_config`):
/// the switch `features.dictation` first, then the settings.
pub async fn fetch_dictation_config(
    fetch: &dyn Fetch,
) -> Result<Option<DictationConfig>, PollError> {
    let features = read_features(fetch).await?;
    if features["dictation"] != serde_json::Value::Bool(true) {
        return Ok(None);
    }
    get_dictation_config(fetch).await
}

/// Keeps dictation's settings and model catalog current while
/// `features.dictation` is on; the switch going off clears them.
pub struct DictationTarget;

impl DictationTarget {
    async fn run(&self, ctx: &Ctx<'_>) -> Result<Outcome, PollError> {
        let epoch = ctx.store.epoch();
        match get_dictation_config(ctx.fetch).await? {
            Some(config) => {
                ctx.sink.dictation_config(epoch, Some(config));
                Ok(Outcome::Again(Some(CONFIG_TTL)))
            }
            None => Ok(Outcome::Disabled),
        }
    }
}

impl PollTarget for DictationTarget {
    fn feature(&self) -> &'static str {
        "dictation"
    }

    fn poll<'a>(&'a self, ctx: &'a Ctx<'a>) -> BoxFuture<'a, Result<Outcome, PollError>> {
        Box::pin(self.run(ctx))
    }

    fn disabled(&self, sink: &dyn Sink) {
        sink.dictation_config(u64::MAX, None);
    }
}

// ---------------------------------------------------------------------------
// The app's wiring.

/// Managed state: the running poller (at most one) and the last count.
#[derive(Default)]
pub struct Poller {
    running: Mutex<Option<Running>>,
    unread: Mutex<Option<u32>>,
}

struct Running {
    stop: watch::Sender<bool>,
    task: tauri::async_runtime::JoinHandle<()>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Poller {
    /// Starts the task `make` builds, unless one is running. `false` when
    /// one was already running. A task that was told to stop but has not
    /// ended yet is waited for first, so two never overlap.
    pub fn start<F>(&self, make: impl FnOnce(watch::Receiver<bool>) -> F) -> bool
    where
        F: Future<Output = ()> + Send + 'static,
    {
        let mut running = lock(&self.running);
        // A finished task dropped its receiver.
        if running.as_ref().is_some_and(|r| !r.stop.is_closed() && !*r.stop.borrow()) {
            return false;
        }
        let previous = running.take().map(|r| r.task);
        let (stop, receiver) = watch::channel(false);
        let task = make(receiver);
        let task = tauri::async_runtime::spawn(async move {
            if let Some(previous) = previous {
                let _ = previous.await;
            }
            task.await;
        });
        *running = Some(Running { stop, task });
        true
    }

    /// Tells the task to stop (it ends after its current request).
    pub fn stop(&self) {
        if let Some(running) = lock(&self.running).as_ref() {
            let _ = running.stop.send(true);
        }
        *lock(&self.unread) = None;
    }

    pub fn unread(&self) -> Option<u32> {
        *lock(&self.unread)
    }

    /// Whether a poller task runs and was not told to stop.
    fn is_running(&self) -> bool {
        lock(&self.running).as_ref().is_some_and(|r| !r.stop.is_closed() && !*r.stop.borrow())
    }

    fn set_unread(&self, count: Option<u32>) -> bool {
        let mut unread = lock(&self.unread);
        let changed = *unread != count;
        *unread = count;
        changed
    }
}

/// Starts the poller for the current instance, if there is one and none runs.
pub fn start(app: &AppHandle) {
    let Some(base) = app.state::<Session>().instance.as_ref().map(|i| i.url.clone()) else {
        return;
    };
    let fetch = match CoreFetch::new(app, &base) {
        Ok(fetch) => fetch,
        Err(error) => {
            log::error!("no HTTP client for the poller: {error}");
            return;
        }
    };
    let store = app.state::<AppStore>().inner().clone();
    let sink = CoreSink { app: app.clone() };
    app.state::<Poller>().start(move |stop| {
        run(Engine::new(Box::new(fetch), store, Box::new(sink), targets()), stop)
    });
}

/// Stops the poller and clears what it showed (sign-out): the count, the
/// tray's balance and running jobs, the quick bar, Nib's desktop window.
pub fn stop<R: Runtime>(app: &AppHandle<R>) {
    if let Some(poller) = app.try_state::<Poller>() {
        poller.stop();
    }
    publish_unread(app, None);
    tray::set_credits(app, None);
    tray::set_running(app, None);
    tray::set_language(app, false);
    crate::window_titles::set_language(app, false);
    crate::quick_bar::shutdown(app);
    crate::screen_agent::pill::shutdown(app);
    crate::nib_pet::shutdown(app);
    crate::reminders::shutdown(app);
}

/// A count the platform answered the UI (`inbox_set_unread`): taken while
/// the poller runs, so a late answer after sign-out cannot bring it back.
pub fn report_unread<R: Runtime>(app: &AppHandle<R>, count: u32) {
    let Some(poller) = app.try_state::<Poller>() else { return };
    if poller.is_running() && poller.set_unread(Some(count)) {
        publish_unread(app, Some(count));
    }
}

fn publish_unread<R: Runtime>(app: &AppHandle<R>, count: Option<u32>) {
    tray::set_unread(app, count);
    crate::nib_pet::set_unread(app, count);
    if let Err(error) = app.emit_to(tray::MAIN_WINDOW, UNREAD_EVENT, Unread { count }) {
        log::warn!("cannot emit the unread count: {error}");
    }
}

/// Toasts through [`notify::notify`] (honoring the switch); the count to
/// the tray and the UI; dictation's settings to [`Dictation`].
struct CoreSink {
    app: AppHandle,
}

impl Sink for CoreSink {
    fn toast(&self, toast: Toast) {
        if let Err(error) = notify::notify(&self.app, &toast) {
            log::warn!("cannot show a toast: {error}");
        }
    }

    fn unread(&self, count: Option<u32>) {
        let changed = self.app.try_state::<Poller>().is_none_or(|p| p.set_unread(count));
        if changed {
            publish_unread(&self.app, count);
        }
    }

    fn dictation_config(&self, epoch: u64, config: Option<DictationConfig>) {
        if let Some(dictation) = self.app.try_state::<Dictation>() {
            dictation.configure_in(&self.app, epoch, config);
        }
    }

    fn planned_session(&self, epoch: u64, session: Option<crate::learning::PlannedSession>) {
        if let Some(reminder) = self.app.try_state::<crate::learning::SessionReminder>() {
            reminder.schedule(&self.app, epoch, session);
        }
    }

    fn language(&self, english: bool) {
        tray::set_language(&self.app, english);
        crate::window_titles::set_language(&self.app, english);
    }

    fn credits(&self, line: Option<String>) {
        tray::set_credits(&self.app, line);
    }

    fn running(&self, line: Option<String>) {
        tray::set_running(&self.app, line);
    }

    fn run_finished(&self, toast: Toast) {
        // The person is looking at the app: the result shows there.
        let watching =
            [tray::MAIN_WINDOW, crate::quick_bar::QUICK_BAR_WINDOW].into_iter().any(|label| {
                self.app.get_webview_window(label).is_some_and(|w| w.is_focused().unwrap_or(false))
            });
        if !watching {
            self.toast(toast);
        }
    }

    fn quick_bar(&self, offered: bool) {
        crate::quick_bar::set_offered(&self.app, offered);
    }

    fn computer_use(&self, offered: bool) {
        crate::screen_agent::pill::set_offered(&self.app, offered);
    }

    fn nib_pet(&self, offered: bool) {
        crate::nib_pet::set_offered(&self.app, offered);
    }

    fn nib_skin(&self, slug: Option<String>) {
        crate::nib_pet::set_skin(&self.app, slug.as_deref());
    }

    fn pet_run_finished(&self, succeeded: bool, route: Option<String>) {
        crate::nib_pet::run_finished(&self.app, succeeded, route);
    }

    fn appointments(&self, epoch: u64, list: Option<Vec<crate::reminders::Appointment>>) {
        if let Some(reminders) = self.app.try_state::<crate::reminders::Reminders>() {
            reminders.schedule(&self.app, epoch, list);
        }
    }
}

/// GETs with the person's token through `http::Authorized`.
pub struct CoreFetch<R: Runtime> {
    app: AppHandle<R>,
    http: reqwest::Client,
    base: Url,
    header: String,
}

impl<R: Runtime> CoreFetch<R> {
    pub fn new(app: &AppHandle<R>, base: &Url) -> AppResult<Self> {
        Ok(Self {
            app: app.clone(),
            http: http::client(base, REQUEST_TIMEOUT)?,
            base: base.clone(),
            header: http::client_header(&app.package_info().version),
        })
    }

    async fn fetch(&self, path: &str) -> Result<Reply, FetchError> {
        let url = config::endpoint(&self.base, path)
            .ok_or_else(|| FetchError::Failed("bad path".into()))?;
        let session = self.app.state::<Session>();
        let auth = session.auth().map_err(|_| FetchError::SignedOut)?;
        let client = Authorized { http: &self.http, auth, client_header: &self.header };
        let mut response = client.send(Method::GET, &url, None).await.map_err(|e| match e {
            SendError::SignedOut => FetchError::SignedOut,
            SendError::Network(_) | SendError::Auth(AppError::Network(_)) => FetchError::Offline,
            SendError::Auth(error) => FetchError::Failed(error.code().to_owned()),
        })?;
        let status = response.status().as_u16();
        if status == 401 {
            return Err(FetchError::SignedOut);
        }
        let retry_after = response
            .headers()
            .get(header::RETRY_AFTER)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.trim().parse::<u64>().ok())
            .map(Duration::from_secs);
        let mut body = Vec::new();
        while let Some(chunk) =
            response.chunk().await.map_err(|e| FetchError::Failed(e.without_url().to_string()))?
        {
            if body.len() + chunk.len() > MAX_REPLY_BYTES {
                return Err(FetchError::Failed("the answer is too large".into()));
            }
            body.extend_from_slice(&chunk);
        }
        Ok(Reply { status, retry_after, body })
    }
}

impl<R: Runtime> Fetch for CoreFetch<R> {
    fn get<'a>(&'a self, path: &'a str) -> BoxFuture<'a, Result<Reply, FetchError>> {
        Box::pin(self.fetch(path))
    }
}

/// Binds the store for a command of the web view, fetching `/me` if needed.
pub async fn ensure_account<R: Runtime>(app: &AppHandle<R>) -> AppResult<AppStore> {
    let store = app.state::<AppStore>().inner().clone();
    if store.is_bound() {
        return Ok(store);
    }
    let base = app.state::<Session>().instance.as_ref().map(|i| i.url.clone());
    let base = base.ok_or(AppError::StoreUnavailable)?;
    let fetch = CoreFetch::new(app, &base)?;
    match bind_account(&fetch, &store).await {
        Ok(()) => Ok(store),
        Err(PollError::Offline) => Err(AppError::Network("cannot reach the platform".into())),
        Err(_) => Err(AppError::StoreUnavailable),
    }
}

#[cfg(test)]
mod tests {
    use std::collections::VecDeque;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    use super::*;
    use crate::folders::tests::TempDir;
    use crate::store::tests::store_in;

    type Answer = Result<(u16, String), FetchError>;
    /// A path prefix and its answers in turn (the last one repeats).
    type Route = (String, VecDeque<Answer>);

    /// Answers by path prefix from a script; records every request.
    #[derive(Clone, Default)]
    struct FakeFetch {
        routes: Arc<Mutex<Vec<Route>>>,
        seen: Arc<Mutex<Vec<String>>>,
        retry_after: Option<Duration>,
    }

    impl FakeFetch {
        fn on(&self, prefix: &str, answer: Result<(u16, &str), FetchError>) -> &Self {
            let mut routes = lock(&self.routes);
            let answer = answer.map(|(status, body)| (status, body.to_owned()));
            match routes.iter_mut().find(|(p, _)| p == prefix) {
                Some((_, queue)) => queue.push_back(answer),
                None => routes.push((prefix.to_owned(), VecDeque::from([answer]))),
            }
            self
        }
        fn seen(&self) -> Vec<String> {
            lock(&self.seen).clone()
        }
    }

    impl Fetch for FakeFetch {
        fn get<'a>(&'a self, path: &'a str) -> BoxFuture<'a, Result<Reply, FetchError>> {
            lock(&self.seen).push(path.to_owned());
            let mut routes = lock(&self.routes);
            let answer = routes
                .iter_mut()
                .filter(|(prefix, _)| path.starts_with(prefix.as_str()))
                .max_by_key(|(prefix, _)| prefix.len())
                .and_then(|(_, queue)| {
                    // The last answer repeats.
                    if queue.len() > 1 {
                        queue.pop_front()
                    } else {
                        queue.front().map(clone_answer)
                    }
                })
                .unwrap_or(Ok((404, String::new())));
            let retry_after = self.retry_after;
            Box::pin(async move {
                answer.map(|(status, body)| Reply { status, retry_after, body: body.into_bytes() })
            })
        }
    }

    fn clone_answer(answer: &Answer) -> Answer {
        match answer {
            Ok(ok) => Ok(ok.clone()),
            Err(FetchError::SignedOut) => Err(FetchError::SignedOut),
            Err(FetchError::Offline) => Err(FetchError::Offline),
            Err(FetchError::Failed(why)) => Err(FetchError::Failed(why.clone())),
        }
    }

    /// Dictation settings handed to the sink, with their epoch.
    type Handed = (u64, Option<DictationConfig>);

    #[derive(Clone, Default)]
    struct FakeSink {
        toasts: Arc<Mutex<Vec<Toast>>>,
        counts: Arc<Mutex<Vec<Option<u32>>>>,
        dictation: Arc<Mutex<Vec<Handed>>>,
        english: Arc<Mutex<Option<bool>>>,
    }

    impl Sink for FakeSink {
        fn toast(&self, toast: Toast) {
            lock(&self.toasts).push(toast);
        }
        fn language(&self, english: bool) {
            *lock(&self.english) = Some(english);
        }
        fn unread(&self, count: Option<u32>) {
            lock(&self.counts).push(count);
        }
        fn dictation_config(&self, epoch: u64, config: Option<DictationConfig>) {
            lock(&self.dictation).push((epoch, config));
        }
    }

    const ME: &str = r#"{"success": true, "user": {"id": "7", "locale": "de"}}"#;
    const CONFIG_ON: &str = r#"{"success": true, "features": {"inbox": true}}"#;
    const CONFIG_OFF: &str = r#"{"success": true, "features": {"inbox": false}}"#;

    fn summary(unread: u32, latest: &str, new: &[&str]) -> String {
        let items: Vec<_> = new
            .iter()
            .map(|s| {
                serde_json::json!({"id": s, "kind": "system", "subject": s,
                "sender": {"name": "UniAiKit"}, "is_read": false})
            })
            .collect();
        serde_json::json!({"success": true, "unread_count": unread,
            "latest": {"id": latest, "subject": "x", "created_at": "2026-12-13T10:00:00Z"},
            "new": items, "poll_seconds": 20})
        .to_string()
    }

    fn make_engine(dir: &TempDir, fetch: &FakeFetch, sink: &FakeSink) -> (Engine, AppStore) {
        let store = store_in(&dir.0);
        let engine =
            Engine::new(Box::new(fetch.clone()), store.clone(), Box::new(sink.clone()), targets());
        (engine, store)
    }

    /// A finished run as Nib's window hears of it: succeeded, its route.
    type PetRun = (bool, Option<String>);

    #[derive(Clone, Default)]
    struct ActivitySink {
        toasts: Arc<Mutex<Vec<Toast>>>,
        running: Arc<Mutex<Vec<Option<String>>>>,
        credits: Arc<Mutex<Vec<Option<String>>>>,
        quick_bar: Arc<Mutex<Vec<bool>>>,
        nib_pet: Arc<Mutex<Vec<bool>>>,
        skins: Arc<Mutex<Vec<Option<String>>>>,
        pet_runs: Arc<Mutex<Vec<PetRun>>>,
    }

    impl Sink for ActivitySink {
        fn toast(&self, toast: Toast) {
            lock(&self.toasts).push(toast);
        }
        fn unread(&self, _count: Option<u32>) {}
        fn dictation_config(&self, _epoch: u64, _config: Option<DictationConfig>) {}
        fn credits(&self, line: Option<String>) {
            lock(&self.credits).push(line);
        }
        fn running(&self, line: Option<String>) {
            lock(&self.running).push(line);
        }
        fn quick_bar(&self, offered: bool) {
            lock(&self.quick_bar).push(offered);
        }
        fn nib_pet(&self, offered: bool) {
            lock(&self.nib_pet).push(offered);
        }
        fn nib_skin(&self, slug: Option<String>) {
            lock(&self.skins).push(slug);
        }
        fn pet_run_finished(&self, succeeded: bool, route: Option<String>) {
            lock(&self.pet_runs).push((succeeded, route));
        }
    }

    fn runs(list: &[(&str, &str, &str)]) -> String {
        let runs: Vec<_> = list
            .iter()
            .map(|(id, kind, status)| {
                serde_json::json!({"id": id, "kind": kind, "status": status,
                    "tool": {"id": "t", "name": "Zusammenfassen"},
                    "created_at": "2026-12-13T10:00:00Z", "events_url": "x"})
            })
            .collect();
        serde_json::json!({"success": true, "runs": runs, "count": runs.len()}).to_string()
    }

    const CONFIG_ACTIVITY: &str = r#"{"success": true, "features":
        {"desktop_enabled": true, "credits": true, "quick_bar": true, "nib": true}}"#;

    fn activity_engine(dir: &TempDir, fetch: &FakeFetch, sink: &ActivitySink) -> Engine {
        let store = store_in(&dir.0);
        let targets: Vec<Box<dyn PollTarget>> = vec![
            Box::new(crate::activity::CreditsTarget::default()),
            Box::new(crate::activity::RunsTarget::default()),
            Box::new(crate::activity::QuickBarTarget),
            Box::new(crate::activity::NibPetTarget),
        ];
        Engine::new(Box::new(fetch.clone()), store, Box::new(sink.clone()), targets)
    }

    #[tokio::test]
    async fn running_jobs_are_counted_and_a_finished_tool_run_toasts_once() {
        let dir = TempDir::new();
        let (fetch, sink) = (FakeFetch::default(), ActivitySink::default());
        let me = r#"{"success": true, "user": {"id": "7", "locale": "de",
            "credits": {"balance": "12.50"}}}"#;
        fetch
            .on("api/v1/me/", Ok((200, me)))
            .on("api/v1/client/config/", Ok((200, CONFIG_ACTIVITY)));
        // Already running at the first look: noted, and r0 never toasts.
        fetch.on(
            "api/v1/runs/",
            Ok((200, &runs(&[("r1", "tool", "running"), ("c1", "chat_turn", "running")]))),
        );
        fetch.on(
            "api/v1/runs/",
            Ok((200, &runs(&[("r1", "tool", "succeeded"), ("c1", "chat_turn", "succeeded")]))),
        );
        let mut engine = activity_engine(&dir, &fetch, &sink);
        let start = Instant::now();

        let first = engine.tick(start).await;
        assert_eq!(first, Step::Sleep(MIN_INTERVAL), "polled often while jobs run");
        assert_eq!(*lock(&sink.running), [Some("2 Aufträge laufen".to_owned())]);
        assert_eq!(*lock(&sink.credits), [Some("Guthaben: 12 Credits".to_owned())]);
        assert_eq!(*lock(&sink.quick_bar), [true]);
        assert!(lock(&sink.toasts).is_empty());

        engine.tick(start + MIN_INTERVAL).await;
        assert_eq!(lock(&sink.running).last(), Some(&None));
        let toasts = lock(&sink.toasts).clone();
        assert_eq!(toasts.len(), 1, "the chat turn does not toast: {toasts:?}");
        assert_eq!(toasts[0].title, "Fertig: Zusammenfassen");
        assert_eq!(toasts[0].action.as_deref(), Some("/history/r1"));
        assert_eq!(*lock(&sink.pet_runs), [(true, Some("/history/r1".to_owned()))], "Nib cheers");

        engine.tick(start + MIN_INTERVAL * 4).await;
        assert_eq!(lock(&sink.toasts).len(), 1, "a run toasts once");
    }

    #[tokio::test]
    async fn runs_finished_before_the_first_look_never_toast() {
        let dir = TempDir::new();
        let (fetch, sink) = (FakeFetch::default(), ActivitySink::default());
        fetch
            .on("api/v1/me/", Ok((200, ME)))
            .on("api/v1/client/config/", Ok((200, CONFIG_ACTIVITY)));
        fetch.on("api/v1/runs/", Ok((200, &runs(&[("r1", "tool", "failed")]))));
        let mut engine = activity_engine(&dir, &fetch, &sink);

        let step = engine.tick(Instant::now()).await;

        assert!(lock(&sink.toasts).is_empty());
        assert_eq!(*lock(&sink.running), [None]);
        assert_eq!(*lock(&sink.credits), [None], "no wallet: no balance line");
        assert_eq!(step, Step::Sleep(crate::activity::IDLE_INTERVAL));
    }

    #[tokio::test]
    async fn nibs_skin_is_read_only_while_the_desktop_window_is_on() -> AppResult<()> {
        let dir = TempDir::new();
        let (fetch, sink) = (FakeFetch::default(), ActivitySink::default());
        let profile = r#"{"success": true, "nib": {"equipped_outfit": "cyber"}}"#;
        fetch
            .on("api/v1/me/", Ok((200, ME)))
            .on("api/v1/client/config/", Ok((200, CONFIG_ACTIVITY)))
            .on("api/v1/client/config/", Ok((200, CONFIG_ACTIVITY)))
            .on("api/v1/runs/", Ok((200, &runs(&[]))))
            .on("api/v1/runs/", Ok((200, &runs(&[]))))
            .on("api/v1/assistants/nib/", Ok((200, profile)));
        let mut engine = activity_engine(&dir, &fetch, &sink);
        let start = Instant::now();

        engine.tick(start).await;
        assert!(lock(&sink.skins).is_empty(), "window off: no profile read");
        assert!(!fetch.seen().iter().any(|path| path.starts_with("api/v1/assistants/nib/")));

        let settings = store_in(&dir.0);
        settings.bind_account(settings.epoch(), "7", "de");
        settings.set(crate::nib_pet::SETTING_KEY, &true)?;
        engine.tick(start + CONFIG_TTL).await;
        assert_eq!(*lock(&sink.skins), [Some("cyber".to_owned())]);
        Ok(())
    }

    #[tokio::test]
    async fn switches_off_clear_the_balance_and_drop_the_quick_bar_and_nib() {
        let dir = TempDir::new();
        let (fetch, sink) = (FakeFetch::default(), ActivitySink::default());
        let me = r#"{"success": true, "user": {"id": "7", "locale": "en",
            "credits": {"balance": "3.00"}}}"#;
        let off = r#"{"success": true, "features": {"desktop_enabled": true}}"#;
        fetch.on("api/v1/me/", Ok((200, me)));
        fetch.on("api/v1/client/config/", Ok((200, CONFIG_ACTIVITY)));
        fetch.on("api/v1/client/config/", Ok((200, off)));
        fetch.on("api/v1/runs/", Ok((200, &runs(&[]))));
        let mut engine = activity_engine(&dir, &fetch, &sink);
        let start = Instant::now();

        engine.tick(start).await;
        assert_eq!(*lock(&sink.credits), [Some("Balance: 3 credits".to_owned())]);
        engine.tick(start + CONFIG_TTL).await;

        assert_eq!(lock(&sink.credits).last(), Some(&None));
        assert_eq!(*lock(&sink.quick_bar), [true, false]);
        assert_eq!(*lock(&sink.nib_pet), [true, false], "Nib off: its desktop window goes");
    }

    #[tokio::test]
    async fn a_low_balance_toasts_once_until_it_recovers() {
        let dir = TempDir::new();
        let (fetch, sink) = (FakeFetch::default(), ActivitySink::default());
        let me = |balance: &str, low: bool| {
            format!(
                r#"{{"success": true, "user": {{"id": "7", "locale": "de",
                "credits": {{"balance": "{balance}", "low": {low}}}}}}}"#
            )
        };
        // The first answer binds the account; the credits target reads the rest.
        let answers = [("4.00", true), ("4.00", true), ("3.50", true), ("40", false), ("2", true)];
        for (balance, low) in answers {
            fetch.on("api/v1/me/", Ok((200, &me(balance, low))));
        }
        fetch.on("api/v1/client/config/", Ok((200, CONFIG_ACTIVITY)));
        fetch.on("api/v1/runs/", Ok((200, &runs(&[]))));
        let mut engine = activity_engine(&dir, &fetch, &sink);
        let start = Instant::now();

        engine.tick(start).await;
        let toasts = lock(&sink.toasts).clone();
        assert_eq!(toasts.len(), 1, "a first answer that is low warns: {toasts:?}");
        assert_eq!(toasts[0].title, "Dein Guthaben wird knapp");
        assert!(toasts[0].body.starts_with("Noch 4 Credits."), "{}", toasts[0].body);

        engine.tick(start + crate::activity::CREDITS_INTERVAL).await;
        assert_eq!(lock(&sink.toasts).len(), 1, "still low: no second toast");
        engine.tick(start + crate::activity::CREDITS_INTERVAL * 2).await;
        assert_eq!(lock(&sink.toasts).len(), 1, "recovered: no toast");
        engine.tick(start + crate::activity::CREDITS_INTERVAL * 3).await;
        assert_eq!(lock(&sink.toasts).len(), 2, "low again after recovering: warns again");
    }

    #[test]
    fn the_schedule_follows_the_server_and_backs_off() {
        let mut schedule = Schedule::default();
        assert_eq!(schedule.success(None), DEFAULT_INTERVAL);
        assert_eq!(schedule.success(Some(Duration::from_secs(2))), MIN_INTERVAL);
        assert_eq!(schedule.success(Some(Duration::from_secs(60))), Duration::from_secs(60));

        let waits: Vec<_> =
            (0..8).map(|_| schedule.failure(&PollError::Failed).as_secs()).collect();
        assert_eq!(waits, [30, 60, 120, 240, 480, 900, 900, 900]);
        let offline: Vec<_> =
            (0..8).map(|_| Schedule::default().failure(&PollError::Offline).as_secs()).collect();
        assert_eq!(offline[0], 30);
        let mut offline_schedule = Schedule::default();
        let last = (0..10).map(|_| offline_schedule.failure(&PollError::Offline)).last();
        assert_eq!(last, Some(OFFLINE_MAX));

        let mut limited = Schedule::default();
        let retry = PollError::RateLimited(Some(Duration::from_secs(120)));
        assert_eq!(limited.failure(&retry), Duration::from_secs(120));
        let short = PollError::RateLimited(Some(Duration::from_secs(1)));
        assert_eq!(limited.failure(&short), MIN_INTERVAL);
        assert_eq!(schedule.success(None), DEFAULT_INTERVAL, "a success resets");
    }

    #[tokio::test]
    async fn the_accounts_language_reaches_the_tray() {
        let dir = TempDir::new();
        let (fetch, sink) = (FakeFetch::default(), FakeSink::default());
        let me = r#"{"success": true, "user": {"id": "7", "locale": "en"}}"#;
        fetch.on("api/v1/me/", Ok((200, me))).on("api/v1/client/config/", Ok((200, CONFIG_OFF)));
        let (mut engine, _store) = make_engine(&dir, &fetch, &sink);

        engine.tick(Instant::now()).await;

        assert_eq!(*lock(&sink.english), Some(true));
    }

    #[tokio::test]
    async fn the_first_run_seeds_last_seen_without_toasts() {
        let dir = TempDir::new();
        let (fetch, sink) = (FakeFetch::default(), FakeSink::default());
        fetch.on("api/v1/me/", Ok((200, ME))).on("api/v1/client/config/", Ok((200, CONFIG_ON)));
        fetch.on("api/v1/inbox/summary/", Ok((200, &summary(5, "m-9", &[]))));
        let (mut engine, store) = make_engine(&dir, &fetch, &sink);

        let step = engine.tick(Instant::now()).await;

        assert_eq!(step, Step::Sleep(Duration::from_secs(20)));
        assert_eq!(fetch.seen().last().map(String::as_str), Some("api/v1/inbox/summary/"));
        assert_eq!(store.read::<String>(keys::INBOX_LAST_SEEN).as_deref(), Some("m-9"));
        assert!(lock(&sink.toasts).is_empty());
        assert_eq!(*lock(&sink.counts), [Some(5)]);
    }

    #[tokio::test]
    async fn the_first_message_of_an_empty_inbox_toasts() {
        let dir = TempDir::new();
        let (fetch, sink) = (FakeFetch::default(), FakeSink::default());
        fetch.on("api/v1/me/", Ok((200, ME))).on("api/v1/client/config/", Ok((200, CONFIG_ON)));
        let empty = r#"{"success": true, "unread_count": 0, "latest": null, "new": [],
            "poll_seconds": 20}"#;
        fetch.on("api/v1/inbox/summary/", Ok((200, empty)));
        fetch.on("api/v1/inbox/summary/", Ok((200, &summary(1, "7", &[]))));
        fetch.on("api/v1/inbox/summary/?since=7", Ok((200, &summary(1, "7", &[]))));
        let page = r#"{"success": true, "messages": [{"id": "7", "kind": "task",
            "subject": "Aufgabe 1", "sender": {"name": "Prof. Weber"}, "is_read": false}]}"#;
        fetch.on("api/v1/inbox/?unread=true&limit=20", Ok((200, page)));
        let (mut engine, _store) = make_engine(&dir, &fetch, &sink);
        let start = Instant::now();

        engine.tick(start).await;
        engine.tick(start + Duration::from_secs(20)).await;
        engine.tick(start + Duration::from_secs(40)).await;

        let toasts = lock(&sink.toasts).clone();
        assert_eq!(toasts.iter().map(|t| t.title.as_str()).collect::<Vec<_>>(), ["Aufgabe 1"]);
        assert_eq!(toasts[0].body, "Prof. Weber");
    }

    #[tokio::test]
    async fn new_messages_toast_once_each_and_advance_last_seen() {
        let dir = TempDir::new();
        let (fetch, sink) = (FakeFetch::default(), FakeSink::default());
        fetch.on("api/v1/me/", Ok((200, ME))).on("api/v1/client/config/", Ok((200, CONFIG_ON)));
        fetch.on("api/v1/inbox/summary/", Ok((200, &summary(1, "m-1", &[]))));
        fetch.on("api/v1/inbox/summary/?since=m-1", Ok((200, &summary(3, "m-3", &["m-3", "m-2"]))));
        fetch.on("api/v1/inbox/summary/?since=m-3", Ok((200, &summary(3, "m-3", &[]))));
        let (mut engine, store) = make_engine(&dir, &fetch, &sink);
        let start = Instant::now();

        engine.tick(start).await;
        engine.tick(start + Duration::from_secs(20)).await;
        engine.tick(start + Duration::from_secs(40)).await;

        let toasts = lock(&sink.toasts).clone();
        assert_eq!(toasts.len(), 2);
        assert_eq!(toasts[0].title, "m-3");
        assert_eq!(toasts[0].body, "UniAiKit");
        assert_eq!(toasts[0].action.as_deref(), Some(INBOX_ROUTE));
        assert_eq!(store.read::<String>(keys::INBOX_LAST_SEEN).as_deref(), Some("m-3"));
        assert_eq!(*lock(&sink.counts), [Some(1), Some(3), Some(3)]);
        assert!(fetch.seen().contains(&"api/v1/inbox/summary/?since=m-3".to_owned()));
    }

    #[tokio::test]
    async fn many_new_messages_become_one_summary_toast() {
        let dir = TempDir::new();
        let (fetch, sink) = (FakeFetch::default(), FakeSink::default());
        fetch.on("api/v1/me/", Ok((200, ME))).on("api/v1/client/config/", Ok((200, CONFIG_ON)));
        let many = summary(9, "m-5", &["m-5", "m-4", "m-3", "m-2"]);
        fetch.on("api/v1/inbox/summary/?since=m-1", Ok((200, &many)));
        let (mut engine, store) = make_engine(&dir, &fetch, &sink);
        store.bind_account(store.epoch(), "7", "de");
        assert!(store.set(keys::INBOX_LAST_SEEN, &"m-1").is_ok());

        engine.tick(Instant::now()).await;

        let toasts = lock(&sink.toasts).clone();
        assert_eq!(toasts.len(), 1);
        assert_eq!(toasts[0].title, "4 neue Nachrichten");
        assert_eq!(toasts[0].body, "m-5 · m-4 · m-3");
    }

    fn summary_of_kinds(latest: &str, new: &[(&str, &str)]) -> String {
        let items: Vec<_> = new
            .iter()
            .map(|(id, kind)| {
                serde_json::json!({"id": id, "kind": kind, "subject": id,
                "sender": {"name": "UniAiKit"}, "is_read": false})
            })
            .collect();
        serde_json::json!({"success": true, "unread_count": new.len(),
            "latest": {"id": latest, "subject": "x", "created_at": "2026-12-13T10:00:00Z"},
            "new": items, "poll_seconds": 20})
        .to_string()
    }

    #[test]
    fn the_toast_filter_reads_the_settings() -> AppResult<()> {
        let dir = TempDir::new();
        let store = store_in(&dir.0);
        store.bind_account(store.epoch(), "7", "de");
        let filter = InboxToastFilter::read(&store);
        assert!(filter.wants("task") && filter.wants("a-kind-from-the-future"), "on by default");
        store.set(keys::INBOX_MUTED_KINDS, &["announcement"])?;
        let filter = InboxToastFilter::read(&store);
        assert!(filter.wants("task"));
        assert!(!filter.wants("announcement"));
        store.set(keys::INBOX_TOASTS, &false)?;
        assert!(!InboxToastFilter::read(&store).wants("task"));
        Ok(())
    }

    #[tokio::test]
    async fn muted_kinds_do_not_toast_but_still_count() -> AppResult<()> {
        let dir = TempDir::new();
        let (fetch, sink) = (FakeFetch::default(), FakeSink::default());
        fetch.on("api/v1/me/", Ok((200, ME))).on("api/v1/client/config/", Ok((200, CONFIG_ON)));
        let new = summary_of_kinds("m-4", &[("m-4", "announcement"), ("m-3", "task")]);
        fetch.on("api/v1/inbox/summary/?since=m-1", Ok((200, &new)));
        let (mut engine, store) = make_engine(&dir, &fetch, &sink);
        store.bind_account(store.epoch(), "7", "de");
        store.set(keys::INBOX_LAST_SEEN, &"m-1")?;
        store.set(keys::INBOX_MUTED_KINDS, &["announcement"])?;

        engine.tick(Instant::now()).await;

        let titles: Vec<_> = lock(&sink.toasts).iter().map(|t| t.title.clone()).collect();
        assert_eq!(titles, ["m-3"]);
        assert_eq!(*lock(&sink.counts), [Some(2)]);
        assert_eq!(store.read::<String>(keys::INBOX_LAST_SEEN).as_deref(), Some("m-4"));
        Ok(())
    }

    #[tokio::test]
    async fn inbox_toasts_off_keeps_the_count_and_last_seen() -> AppResult<()> {
        let dir = TempDir::new();
        let (fetch, sink) = (FakeFetch::default(), FakeSink::default());
        fetch.on("api/v1/me/", Ok((200, ME))).on("api/v1/client/config/", Ok((200, CONFIG_ON)));
        fetch.on("api/v1/inbox/summary/?since=m-1", Ok((200, &summary(3, "m-3", &["m-3"]))));
        let (mut engine, store) = make_engine(&dir, &fetch, &sink);
        store.bind_account(store.epoch(), "7", "de");
        store.set(keys::INBOX_LAST_SEEN, &"m-1")?;
        store.set(keys::INBOX_TOASTS, &false)?;

        engine.tick(Instant::now()).await;

        assert!(lock(&sink.toasts).is_empty());
        assert_eq!(*lock(&sink.counts), [Some(3)]);
        assert_eq!(store.read::<String>(keys::INBOX_LAST_SEEN).as_deref(), Some("m-3"));
        Ok(())
    }

    #[tokio::test]
    async fn nothing_is_polled_while_the_inbox_is_off() {
        let dir = TempDir::new();
        let (fetch, sink) = (FakeFetch::default(), FakeSink::default());
        fetch.on("api/v1/me/", Ok((200, ME))).on("api/v1/client/config/", Ok((200, CONFIG_OFF)));
        let (mut engine, _store) = make_engine(&dir, &fetch, &sink);

        let step = engine.tick(Instant::now()).await;

        assert_eq!(step, Step::Sleep(CONFIG_TTL));
        assert!(!fetch.seen().iter().any(|p| p.starts_with("api/v1/inbox/")));
        assert!(lock(&sink.counts).is_empty());
    }

    #[tokio::test]
    async fn a_403_turns_the_target_off_and_clears_the_count() {
        let dir = TempDir::new();
        let (fetch, sink) = (FakeFetch::default(), FakeSink::default());
        fetch.on("api/v1/me/", Ok((200, ME))).on("api/v1/client/config/", Ok((200, CONFIG_ON)));
        fetch.on("api/v1/inbox/summary/", Ok((200, &summary(2, "m-1", &[]))));
        fetch.on("api/v1/inbox/summary/?since", Ok((403, r#"{"error": "inbox_disabled"}"#)));
        let (mut engine, _store) = make_engine(&dir, &fetch, &sink);
        let start = Instant::now();

        engine.tick(start).await;
        let step = engine.tick(start + Duration::from_secs(20)).await;

        assert_eq!(*lock(&sink.counts), [Some(2), None]);
        assert!(matches!(step, Step::Sleep(wait) if wait >= Duration::from_secs(60)));
    }

    #[tokio::test]
    async fn errors_back_off_and_429_honors_retry_after() {
        let dir = TempDir::new();
        let sink = FakeSink::default();
        let fetch =
            FakeFetch { retry_after: Some(Duration::from_secs(90)), ..FakeFetch::default() };
        fetch.on("api/v1/me/", Ok((200, ME))).on("api/v1/client/config/", Ok((200, CONFIG_ON)));
        fetch.on("api/v1/inbox/summary/", Ok((429, "{}")));
        let (mut engine, _store) = make_engine(&dir, &fetch, &sink);

        let step = engine.tick(Instant::now()).await;
        assert_eq!(step, Step::Sleep(Duration::from_secs(90)));

        let dir = TempDir::new();
        let fetch = FakeFetch::default();
        fetch.on("api/v1/me/", Ok((200, ME))).on("api/v1/client/config/", Ok((200, CONFIG_ON)));
        fetch.on("api/v1/inbox/summary/", Ok((500, "{}")));
        let (mut engine, _store) = make_engine(&dir, &fetch, &sink);
        let start = Instant::now();
        let first = engine.tick(start).await;
        let second = engine.tick(start + Duration::from_secs(30)).await;
        assert_eq!(first, Step::Sleep(Duration::from_secs(30)));
        assert_eq!(second, Step::Sleep(Duration::from_secs(60)));
    }

    #[tokio::test]
    async fn offline_backs_off_before_anything_is_known() {
        let dir = TempDir::new();
        let (fetch, sink) = (FakeFetch::default(), FakeSink::default());
        fetch.on("api/v1/me/", Err(FetchError::Offline));
        let (mut engine, _store) = make_engine(&dir, &fetch, &sink);
        let start = Instant::now();
        assert_eq!(engine.tick(start).await, Step::Sleep(Duration::from_secs(30)));
        assert_eq!(engine.tick(start).await, Step::Sleep(Duration::from_secs(60)));
    }

    #[tokio::test]
    async fn signed_out_stops_the_poller() {
        let dir = TempDir::new();
        let (fetch, sink) = (FakeFetch::default(), FakeSink::default());
        fetch.on("api/v1/me/", Err(FetchError::SignedOut));
        let (mut engine, _store) = make_engine(&dir, &fetch, &sink);
        assert_eq!(engine.tick(Instant::now()).await, Step::Stop);

        let dir = TempDir::new();
        let fetch = FakeFetch::default();
        fetch.on("api/v1/me/", Ok((200, ME))).on("api/v1/client/config/", Ok((200, CONFIG_ON)));
        fetch.on("api/v1/inbox/summary/", Err(FetchError::SignedOut));
        let (mut engine, _store) = make_engine(&dir, &fetch, &sink);
        assert_eq!(engine.tick(Instant::now()).await, Step::Stop);
    }

    #[tokio::test]
    async fn the_switches_are_read_again_after_their_ttl() {
        let dir = TempDir::new();
        let (fetch, sink) = (FakeFetch::default(), FakeSink::default());
        fetch.on("api/v1/me/", Ok((200, ME)));
        fetch.on("api/v1/client/config/", Ok((200, CONFIG_OFF)));
        fetch.on("api/v1/client/config/", Ok((200, CONFIG_ON)));
        fetch.on("api/v1/inbox/summary/", Ok((200, &summary(0, "m-1", &[]))));
        let (mut engine, _store) = make_engine(&dir, &fetch, &sink);
        let start = Instant::now();

        engine.tick(start).await;
        engine.tick(start + Duration::from_secs(60)).await;
        assert!(!fetch.seen().iter().any(|p| p.starts_with("api/v1/inbox/")));
        engine.tick(start + CONFIG_TTL).await;

        let configs = fetch.seen().iter().filter(|p| p.starts_with("api/v1/client/")).count();
        assert_eq!(configs, 2);
        assert_eq!(*lock(&sink.counts), [Some(0)]);
    }

    #[tokio::test]
    async fn a_failing_switch_reread_backs_off_and_honors_retry_after() {
        let dir = TempDir::new();
        let sink = FakeSink::default();
        let fetch =
            FakeFetch { retry_after: Some(Duration::from_secs(120)), ..FakeFetch::default() };
        fetch.on("api/v1/me/", Ok((200, ME)));
        fetch.on("api/v1/client/config/", Ok((200, CONFIG_OFF)));
        fetch.on("api/v1/client/config/", Ok((500, "{}")));
        let (mut engine, _store) = make_engine(&dir, &fetch, &sink);
        let start = Instant::now();
        let configs = || fetch.seen().iter().filter(|p| p.starts_with("api/v1/client/")).count();

        engine.tick(start).await;
        let after_ttl = start + CONFIG_TTL;
        let first = engine.tick(after_ttl).await;
        assert_eq!(first, Step::Sleep(DEFAULT_INTERVAL));
        assert_eq!(configs(), 2);
        // Not asked again before the backoff runs out, then backing off further.
        engine.tick(after_ttl + Duration::from_secs(1)).await;
        assert_eq!(configs(), 2);
        let second = engine.tick(after_ttl + DEFAULT_INTERVAL).await;
        assert_eq!(second, Step::Sleep(DEFAULT_INTERVAL * 2));
        assert_eq!(configs(), 3);

        let dir = TempDir::new();
        let fetch =
            FakeFetch { retry_after: Some(Duration::from_secs(120)), ..FakeFetch::default() };
        fetch.on("api/v1/me/", Ok((200, ME)));
        fetch.on("api/v1/client/config/", Ok((200, CONFIG_OFF)));
        fetch.on("api/v1/client/config/", Ok((429, "{}")));
        let (mut engine, _store) = make_engine(&dir, &fetch, &sink);
        engine.tick(start).await;
        let step = engine.tick(start + CONFIG_TTL).await;
        assert_eq!(step, Step::Sleep(Duration::from_secs(120)));
    }

    /// A `/me` that answers for alice only after she signed out: the store
    /// is wiped while the request is on its way.
    struct WipeDuringMe {
        store: AppStore,
    }

    impl Fetch for WipeDuringMe {
        fn get<'a>(&'a self, path: &'a str) -> BoxFuture<'a, Result<Reply, FetchError>> {
            let path = path.to_owned();
            Box::pin(async move {
                if path == "api/v1/me/" {
                    self.store.wipe();
                    return Ok(Reply { status: 200, retry_after: None, body: ME.into() });
                }
                Ok(Reply { status: 200, retry_after: None, body: CONFIG_ON.into() })
            })
        }
    }

    #[tokio::test]
    async fn a_me_answer_from_before_a_sign_out_never_binds() {
        let dir = TempDir::new();
        let store = store_in(&dir.0);
        let fetch = WipeDuringMe { store: store.clone() };

        assert_eq!(bind_account(&fetch, &store).await, Err(PollError::SignedOut));
        assert!(!store.is_bound(), "the stale answer did not bind the store");

        // The poller stops instead of writing for the old account.
        let mut engine = Engine::new(
            Box::new(WipeDuringMe { store: store.clone() }),
            store.clone(),
            Box::new(FakeSink::default()),
            targets(),
        );
        assert_eq!(engine.tick(Instant::now()).await, Step::Stop);
        assert!(!store.is_bound());
    }

    const CONFIG_DICTATION: &str = r#"{"success": true, "features": {"dictation": true}}"#;
    const DICTATION: &str = r#"{"success": true, "local": true,
        "server": {"available": false, "tool_id": "transcription-v1"},
        "cleanup": {"available": false, "tool_id": "dictation-cleanup-v1"},
        "max_seconds": 120, "models": []}"#;

    #[tokio::test]
    async fn dictation_settings_follow_the_switch() {
        let dir = TempDir::new();
        let (fetch, sink) = (FakeFetch::default(), FakeSink::default());
        fetch.on("api/v1/me/", Ok((200, ME)));
        fetch.on("api/v1/client/config/", Ok((200, CONFIG_DICTATION)));
        fetch.on(DICTATION_CONFIG_PATH, Ok((200, DICTATION)));
        fetch.on(DICTATION_CONFIG_PATH, Ok((403, r#"{"error": "dictation_disabled"}"#)));
        let (mut engine, store) = make_engine(&dir, &fetch, &sink);
        let start = Instant::now();

        let step = engine.tick(start).await;

        assert_eq!(step, Step::Sleep(CONFIG_TTL));
        {
            let handed = lock(&sink.dictation);
            assert_eq!(handed.len(), 1);
            assert_eq!(handed[0].0, store.epoch(), "fetched in the current epoch");
            assert_eq!(handed[0].1.as_ref().map(DictationConfig::max_seconds), Some(120));
        }
        assert!(!fetch.seen().iter().any(|p| p.starts_with("api/v1/inbox/")));

        // The platform turns it off for the person: the settings are cleared.
        engine.tick(start + CONFIG_TTL).await;
        let handed = lock(&sink.dictation);
        assert_eq!(handed.len(), 2);
        assert_eq!(handed[1].1, None);
    }

    #[tokio::test]
    async fn a_refresh_reads_the_switch_first() {
        let fetch = FakeFetch::default();
        fetch.on("api/v1/client/config/", Ok((200, CONFIG_ON)));
        assert_eq!(fetch_dictation_config(&fetch).await, Ok(None));
        assert!(!fetch.seen().iter().any(|p| p == DICTATION_CONFIG_PATH));

        let fetch = FakeFetch::default();
        fetch.on("api/v1/client/config/", Ok((200, CONFIG_DICTATION)));
        fetch.on(DICTATION_CONFIG_PATH, Ok((200, DICTATION)));
        let config = fetch_dictation_config(&fetch).await;
        assert_eq!(config.map(|c| c.map(|c| c.max_seconds())), Ok(Some(120)));

        let fetch = FakeFetch::default();
        fetch.on("api/v1/client/config/", Err(FetchError::SignedOut));
        assert_eq!(fetch_dictation_config(&fetch).await, Err(PollError::SignedOut));
    }

    #[tokio::test]
    async fn only_one_poller_runs_at_a_time() {
        let poller = Poller::default();
        let live = Arc::new(AtomicUsize::new(0));
        let most = Arc::new(AtomicUsize::new(0));
        let started = Arc::new(AtomicUsize::new(0));
        let make = || {
            let (live, most, started) = (live.clone(), most.clone(), started.clone());
            move |mut stop: watch::Receiver<bool>| async move {
                started.fetch_add(1, Ordering::SeqCst);
                let now = live.fetch_add(1, Ordering::SeqCst) + 1;
                most.fetch_max(now, Ordering::SeqCst);
                let _ = stop.wait_for(|stopped| *stopped).await;
                // A request still in flight when told to stop.
                tokio::time::sleep(Duration::from_millis(30)).await;
                live.fetch_sub(1, Ordering::SeqCst);
            }
        };
        assert!(poller.start(make()));
        assert!(!poller.start(make()), "a second start while running is a no-op");
        poller.stop();
        assert!(poller.start(make()), "sign-in right after sign-out starts again");
        for _ in 0..100 {
            if started.load(Ordering::SeqCst) == 2 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        assert_eq!(started.load(Ordering::SeqCst), 2);
        assert_eq!(most.load(Ordering::SeqCst), 1, "the two never overlapped");
        poller.stop();
    }
}
