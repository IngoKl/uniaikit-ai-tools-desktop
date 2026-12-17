//! App updates from GitHub Releases (docs/architecture.md#updates).
//!
//! `tauri-plugin-updater` reads `latest.json` from the endpoint in
//! `tauri.conf.json` (`plugins.updater`), checks the installer's minisign
//! signature against the public key there and runs the NSIS installer
//! (passive: a progress bar, no questions), which restarts the app. All of
//! it runs in the core: the web view gets no `updater:*` permission, only
//! [`update_check`](crate::commands::update_check) and
//! [`update_install`](crate::commands::update_install).
//!
//! A build locked to one instance (`UNIAIKIT_PLATFORM_URL`) never updates
//! from the public releases: their installer is not locked and would drop
//! the lock. Whoever ships a locked build ships its updates too.
//!
//! The core checks shortly after start and then twice a day, independent of
//! the instance and of sign-in (so not a `PollTarget`), and raises one toast
//! per new version.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, PoisonError};
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_updater::{Update, UpdaterExt};

use crate::config;
use crate::error::{AppError, AppResult};
use crate::meetings::Meetings;
use crate::notify::{self, Toast};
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
}

impl From<&Update> for UpdateInfo {
    fn from(update: &Update) -> Self {
        Self {
            version: update.version.clone(),
            current_version: update.current_version.clone(),
            notes: update.body.clone().filter(|notes| !notes.trim().is_empty()),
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
    /// The last version a toast announced, so each gets one toast.
    announced: Mutex<Option<String>>,
    /// Set while an update downloads or installs; a second install is refused.
    installing: AtomicBool,
}

impl Updates {
    /// Whether `version` was not announced yet; remembers it.
    fn first_announcement(&self, version: &str) -> bool {
        let mut announced = self.announced.lock().unwrap_or_else(PoisonError::into_inner);
        if announced.as_deref() == Some(version) {
            return false;
        }
        *announced = Some(version.to_owned());
        true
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
    let updater = app.updater_builder().timeout(CHECK_TIMEOUT).build().map_err(failed)?;
    let update = updater.check().await.map_err(failed)?;
    Ok(update.as_ref().map(UpdateInfo::from))
}

/// Downloads, verifies and installs the newest version. On Windows the
/// installer takes over and this process ends; it returns only on failure
/// (or on other systems, where the app restarts itself).
pub async fn install(app: &AppHandle) -> AppResult<()> {
    if !enabled() {
        return Err(AppError::UpdatesDisabled);
    }
    let updates = app.state::<Updates>();
    if updates.installing.swap(true, Ordering::SeqCst) {
        return Err(AppError::UpdateInProgress);
    }
    let result = download_and_install(app).await;
    updates.installing.store(false, Ordering::SeqCst);
    result?;
    app.restart()
}

async fn download_and_install(app: &AppHandle) -> AppResult<()> {
    let handle = app.clone();
    let updater = app
        .updater_builder()
        .timeout(CHECK_TIMEOUT)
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
    update.timeout = Some(DOWNLOAD_TIMEOUT);
    log::info!("installing update {} over {}", update.version, update.current_version);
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
    // Only fails when the installer cannot start (an antivirus, a full disk).
    update.install(bytes).map_err(|error| AppError::UpdateInstallFailed(error.to_string()))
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
    if !app.state::<Updates>().first_announcement(&info.version) {
        return;
    }
    if let Err(error) = notify::notify(app, &toast(info)) {
        log::warn!("cannot announce the update: {error}");
    }
}

fn toast(info: &UpdateInfo) -> Toast {
    Toast {
        title: "Update verfügbar".to_owned(),
        body: format!(
            "UniAiKit {} ist bereit. In den Einstellungen kannst Du es installieren.",
            info.version
        ),
        action: Some(SETTINGS_ROUTE.to_owned()),
    }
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
        UpdateInfo { version: version.to_owned(), current_version: "0.1.0".to_owned(), notes: None }
    }

    #[test]
    fn each_version_is_announced_once() {
        let updates = Updates::default();
        assert!(updates.first_announcement("0.2.0"));
        assert!(!updates.first_announcement("0.2.0"));
        assert!(updates.first_announcement("0.3.0"));
    }

    #[test]
    fn the_toast_leads_to_the_settings() {
        let toast = toast(&info("0.2.0"));
        assert!(toast.body.contains("0.2.0"));
        assert_eq!(toast.action.as_deref(), Some(SETTINGS_ROUTE));
        assert!(notify::valid_route(SETTINGS_ROUTE));
    }

    #[test]
    fn info_serialises_camel_case() {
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
