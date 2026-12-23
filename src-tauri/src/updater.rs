//! App updates from GitHub Releases (docs/architecture.md#updates).
//!
//! `tauri-plugin-updater` reads `latest.json` from the endpoint in
//! `tauri.conf.json` (`plugins.updater`), checks the installer's minisign
//! signature against the public key there and runs the NSIS installer
//! (passive: a progress bar, no questions), which restarts the app. All of
//! it runs in the core: the web view gets no `updater:*` permission, only
//! [`update_check`](crate::commands::update_check),
//! [`update_download`](crate::commands::update_download) and
//! [`update_install`](crate::commands::update_install). Two steps, because
//! the installer ends the app: between them the person saves what is open.
//!
//! A build locked to one instance (`UNIAIKIT_PLATFORM_URL`) never updates
//! from the public releases: their installer is not locked and would drop
//! the lock. Whoever ships a locked build ships its updates too.
//!
//! The core checks shortly after start and then twice a day, independent of
//! the instance and of sign-in (so not a `PollTarget`), and raises one toast
//! per new release.
//!
//! A release is newer when its version is higher, or when it has the same
//! version and a later `pub_date` than this build's own release: a version
//! published again (a fix without a new number) still reaches the apps on
//! it. `scripts/release.mjs` bakes the release's `pub_date` into the build
//! as `UNIAIKIT_RELEASE_DATE` (Unix seconds) and writes the same instant
//! into `latest.json`, so a build never sees its own release as newer. A
//! build without it (a developer build) only takes higher versions.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use serde::Serialize;
use tauri::webview::cookie::time::OffsetDateTime;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_updater::{RemoteRelease, Update, UpdaterBuilder, UpdaterExt};

use crate::config;
use crate::error::{AppError, AppResult};
use crate::meetings::Meetings;
use crate::notify::{self, Toast};
use crate::store::AppStore;
use crate::tray;

/// Emitted to the main window with [`UpdateAvailable`] when a check finds a
/// newer version.
pub const AVAILABLE_EVENT: &str = "update://available";
/// Emitted to the main window with [`UpdateProgress`] while the installer
/// downloads.
pub const PROGRESS_EVENT: &str = "update://progress";

/// Where the toast leads: the settings, which show the update.
const SETTINGS_ROUTE: &str = "/settings";
/// The first check waits until the app has settled.
const FIRST_CHECK_AFTER: Duration = Duration::from_secs(30);
/// The app lives in the tray for days; it looks again this often.
const CHECK_EVERY: Duration = Duration::from_secs(12 * 60 * 60);
/// A check that hangs (sleep, a changed network) gives up after this.
const CHECK_TIMEOUT: Duration = Duration::from_secs(30);
/// The whole download, generous for a slow line; a stalled one ends here.
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(15 * 60);
/// Progress goes out at most every this many bytes while the size is unknown.
const PROGRESS_STEP_BYTES: u64 = 256 * 1024;

/// When this build's release was published (Unix seconds), from
/// `UNIAIKIT_RELEASE_DATE` at build time; `None` in a developer build.
fn own_release_date() -> Option<i64> {
    option_env!("UNIAIKIT_RELEASE_DATE").and_then(|date| date.trim().parse().ok())
}

/// Whether `release` should replace the running build: a higher version, or
/// the same version published after this build's release.
fn is_newer<V: Ord>(
    current: &V,
    remote: &V,
    remote_date: Option<i64>,
    own_date: Option<i64>,
) -> bool {
    match remote.cmp(current) {
        std::cmp::Ordering::Greater => true,
        std::cmp::Ordering::Less => false,
        std::cmp::Ordering::Equal => match (remote_date, own_date) {
            (Some(remote_date), Some(own_date)) => remote_date > own_date,
            _ => false,
        },
    }
}

/// The updater with the endpoint's timeout and [`is_newer`] as comparator.
fn updater_builder(app: &AppHandle) -> UpdaterBuilder {
    app.updater_builder().timeout(CHECK_TIMEOUT).version_comparator(
        |current, release: RemoteRelease| {
            let remote_date = release.pub_date.map(OffsetDateTime::unix_timestamp);
            is_newer(&current, &release.version, remote_date, own_release_date())
        },
    )
}

/// A newer version than the running one, as the UI shows it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    /// The new version, e.g. `0.2.0`.
    pub version: String,
    /// The running version.
    pub current_version: String,
    /// The release notes from `latest.json`; plain text for the UI.
    pub notes: Option<String>,
    /// When the release was published (Unix seconds); tells a version
    /// published again apart from the first time. Not sent to the UI.
    #[serde(skip)]
    pub published: Option<i64>,
}

impl From<&Update> for UpdateInfo {
    fn from(update: &Update) -> Self {
        Self {
            version: update.version.clone(),
            current_version: update.current_version.clone(),
            notes: update.body.clone().filter(|notes| !notes.trim().is_empty()),
            published: update.date.map(OffsetDateTime::unix_timestamp),
        }
    }
}

/// The payload of [`AVAILABLE_EVENT`]: only the version number.
#[derive(Clone, Debug, Serialize)]
pub struct UpdateAvailable {
    pub version: String,
}

/// The payload of [`PROGRESS_EVENT`]: bytes so far and, when known, in all.
#[derive(Clone, Debug, Serialize)]
pub struct UpdateProgress {
    pub downloaded: u64,
    pub total: Option<u64>,
}

/// What the updater keeps between checks.
#[derive(Default)]
pub struct Updates {
    /// The last release (version and publication) a toast announced, so
    /// each gets one toast.
    announced: Mutex<Option<(String, Option<i64>)>>,
    /// Set while an update downloads; a second download is refused.
    downloading: AtomicBool,
    /// The verified installer, from [`download`] until [`install`] runs it.
    ready: Mutex<Option<(Update, Vec<u8>)>>,
}

impl Updates {
    /// Whether this release was not announced yet; remembers it.
    fn first_announcement(&self, version: &str, published: Option<i64>) -> bool {
        let mut announced = self.announced.lock().unwrap_or_else(PoisonError::into_inner);
        let release = (version.to_owned(), published);
        if announced.as_ref() == Some(&release) {
            return false;
        }
        *announced = Some(release);
        true
    }

    fn ready(&self) -> MutexGuard<'_, Option<(Update, Vec<u8>)>> {
        self.ready.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// Whether this build updates itself: every build but a locked one.
pub fn enabled() -> bool {
    config::locked_platform_url().is_none()
}

#[allow(clippy::needless_pass_by_value)] // Used as `map_err(failed)`.
fn failed(error: tauri_plugin_updater::Error) -> AppError {
    AppError::UpdateFailed(error.to_string())
}

/// Asks the release endpoint for a newer version.
pub async fn check(app: &AppHandle) -> AppResult<Option<UpdateInfo>> {
    if !enabled() {
        return Err(AppError::UpdatesDisabled);
    }
    let updater = updater_builder(app).build().map_err(failed)?;
    let update = updater.check().await.map_err(failed)?;
    Ok(update.as_ref().map(UpdateInfo::from))
}

/// Downloads the newest version and verifies it. The installer then waits
/// for [`install`]; a release that waits already is not downloaded again.
pub async fn download(app: &AppHandle) -> AppResult<()> {
    if !enabled() {
        return Err(AppError::UpdatesDisabled);
    }
    let updates = app.state::<Updates>();
    if updates.downloading.swap(true, Ordering::SeqCst) {
        return Err(AppError::UpdateInProgress);
    }
    let result = download_newest(app, &updates).await;
    updates.downloading.store(false, Ordering::SeqCst);
    result
}

async fn download_newest(app: &AppHandle, state: &Updates) -> AppResult<()> {
    let handle = app.clone();
    let updater = updater_builder(app)
        // The updater ends the process with `exit(0)`, past `RunEvent::Exit`:
        // close a running recording properly first, as „Beenden“ does.
        .on_before_exit(move || {
            if let Some(meetings) = handle.try_state::<Meetings>() {
                meetings.shutdown(&handle, None);
            }
        })
        .build()
        .map_err(failed)?;
    // Checked again here, so the installer is the newest and carries the hook.
    let Some(mut update) = updater.check().await.map_err(failed)? else {
        return Err(AppError::NoUpdate);
    };
    let found = UpdateInfo::from(&update);
    if state.ready().as_ref().is_some_and(|(waiting, _)| UpdateInfo::from(waiting) == found) {
        return Ok(());
    }
    update.timeout = Some(DOWNLOAD_TIMEOUT);
    log::info!("downloading update {} over {}", update.version, update.current_version);
    let progress = app.clone();
    let mut meter = ProgressMeter::default();
    // `download` checks the signature; a mismatch fails here, before anything runs.
    let bytes = update
        .download(
            |chunk, total| {
                if let Some(step) = meter.advance(chunk as u64, total) {
                    let _ = progress.emit_to(tray::MAIN_WINDOW, PROGRESS_EVENT, step);
                }
            },
            || log::info!("update downloaded and verified"),
        )
        .await
        .map_err(failed)?;
    *state.ready() = Some((update, bytes));
    Ok(())
}

/// Runs the installer [`download`] left. On Windows it takes over and this
/// process ends; it returns only on failure (or on other systems, where the
/// app restarts itself).
pub fn install(app: &AppHandle) -> AppResult<()> {
    let ready = app.state::<Updates>().ready().take();
    let Some((update, bytes)) = ready else { return Err(AppError::NoUpdate) };
    log::info!("installing update {} over {}", update.version, update.current_version);
    // Only fails when the installer cannot start (an antivirus, a full disk).
    update.install(bytes).map_err(|error| AppError::UpdateInstallFailed(error.to_string()))?;
    app.restart()
}

/// Counts the download and says when a progress event is worth sending:
/// about once per percent, or every [`PROGRESS_STEP_BYTES`] without a size.
#[derive(Default)]
struct ProgressMeter {
    downloaded: u64,
    sent: Option<u64>,
}

impl ProgressMeter {
    fn advance(&mut self, chunk: u64, total: Option<u64>) -> Option<UpdateProgress> {
        self.downloaded = self.downloaded.saturating_add(chunk);
        let mark = match total {
            Some(total) if total > 0 => self.downloaded.saturating_mul(100) / total,
            _ => self.downloaded / PROGRESS_STEP_BYTES,
        };
        if self.sent == Some(mark) {
            return None;
        }
        self.sent = Some(mark);
        Some(UpdateProgress { downloaded: self.downloaded, total })
    }
}

/// Tells the person about a newer version: an event for an open settings
/// view and, once per version, a toast that leads there.
fn announce(app: &AppHandle, info: &UpdateInfo) {
    let _ = app.emit_to(
        tray::MAIN_WINDOW,
        AVAILABLE_EVENT,
        UpdateAvailable { version: info.version.clone() },
    );
    if !app.state::<Updates>().first_announcement(&info.version, info.published) {
        return;
    }
    let english = app
        .try_state::<AppStore>()
        .and_then(|store| store.account())
        .is_some_and(|account| account.locale.starts_with("en"));
    if let Err(error) = notify::notify(app, &toast(info, english)) {
        log::warn!("cannot announce the update: {error}");
    }
}

/// In the account's language; German while nobody is signed in.
fn toast(info: &UpdateInfo, english: bool) -> Toast {
    let version = &info.version;
    let (title, body) = if english {
        ("Update available", format!("UniAiKit {version} is ready. Install it in Settings."))
    } else {
        (
            "Update verfügbar",
            format!(
                "UniAiKit {version} ist bereit. In den Einstellungen kannst du es installieren."
            ),
        )
    };
    Toast { title: title.to_owned(), body, action: Some(SETTINGS_ROUTE.to_owned()) }
}

/// Starts the background checks; does nothing in a locked build.
pub fn start(app: &AppHandle) {
    if !enabled() {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(FIRST_CHECK_AFTER).await;
        loop {
            match check(&app).await {
                Ok(Some(info)) => announce(&app, &info),
                Ok(None) => {}
                // Offline or GitHub unreachable: try again next time.
                Err(error) => log::info!("update check failed: {error}"),
            }
            tokio::time::sleep(CHECK_EVERY).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn info(version: &str) -> UpdateInfo {
        UpdateInfo {
            version: version.to_owned(),
            current_version: "0.1.0".to_owned(),
            notes: None,
            published: None,
        }
    }

    /// A version as `(major, minor, patch)`; `is_newer` only needs `Ord`.
    fn v(version: &str) -> (u32, u32, u32) {
        let mut parts = version.split('.').map(|part| part.parse().unwrap_or_default());
        let mut next = || parts.next().unwrap_or_default();
        (next(), next(), next())
    }

    #[test]
    fn each_release_is_announced_once() {
        let updates = Updates::default();
        assert!(updates.first_announcement("0.2.0", Some(10)));
        assert!(!updates.first_announcement("0.2.0", Some(10)));
        assert!(updates.first_announcement("0.2.0", Some(20)));
        assert!(updates.first_announcement("0.3.0", Some(20)));
    }

    #[test]
    fn a_higher_version_is_newer_whatever_the_dates() {
        assert!(is_newer(&v("0.5.0"), &v("0.6.0"), None, None));
        assert!(is_newer(&v("0.5.0"), &v("0.6.0"), Some(1), Some(100)));
        assert!(!is_newer(&v("0.6.0"), &v("0.5.0"), Some(100), Some(1)));
    }

    #[test]
    fn the_same_version_is_newer_only_when_published_later() {
        assert!(is_newer(&v("0.5.0"), &v("0.5.0"), Some(200), Some(100)));
        // Its own release: the same instant, never an update loop.
        assert!(!is_newer(&v("0.5.0"), &v("0.5.0"), Some(100), Some(100)));
        assert!(!is_newer(&v("0.5.0"), &v("0.5.0"), Some(50), Some(100)));
        // A developer build or a manifest without a date: versions only.
        assert!(!is_newer(&v("0.5.0"), &v("0.5.0"), Some(200), None));
        assert!(!is_newer(&v("0.5.0"), &v("0.5.0"), None, Some(100)));
    }

    #[test]
    fn the_toast_leads_to_the_settings() {
        let english = toast(&info("0.2.0"), true);
        assert_eq!(english.title, "Update available");
        let toast = toast(&info("0.2.0"), false);
        assert_eq!(toast.title, "Update verfügbar");
        assert!(toast.body.contains("0.2.0"));
        assert_eq!(toast.action.as_deref(), Some(SETTINGS_ROUTE));
        assert!(notify::valid_route(SETTINGS_ROUTE));
    }

    #[test]
    fn info_serializes_camel_case() {
        let json = serde_json::to_value(info("0.2.0")).unwrap_or_default();
        assert_eq!(json["version"], "0.2.0");
        assert_eq!(json["currentVersion"], "0.1.0");
        assert!(json["notes"].is_null());
    }

    #[test]
    fn progress_goes_out_about_once_per_percent() {
        let mut meter = ProgressMeter::default();
        let sent = (0..1000).filter_map(|_| meter.advance(10_000, Some(10_000_000))).count();
        // 0 % to 100 %, one each.
        assert_eq!(sent, 101);
        assert_eq!(meter.downloaded, 10_000_000);
        let mut unknown = ProgressMeter::default();
        let sent = (0..100).filter_map(|_| unknown.advance(16 * 1024, None)).count();
        // 1.6 MB without a size: at 0 and after each full 256 KiB.
        assert_eq!(sent, 7);
    }

    #[test]
    fn unlocked_builds_update() {
        // Tests build without UNIAIKIT_PLATFORM_URL.
        assert_eq!(enabled(), option_env!("UNIAIKIT_PLATFORM_URL").is_none());
    }
}
