//! Commands the web view may call. Keep the names in sync with
//! `src/platform/tauri.ts` (`COMMANDS`).

// Tauri hands commands owned arguments (`AppHandle`, `State`, `String`).
#![allow(clippy::needless_pass_by_value)]

use serde::Serialize;
use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;
use url::Url;

use crate::auth::device_name;
use crate::config;
use crate::error::{AppError, AppResult};
use crate::instance::{self, Candidate, Session};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    version: String,
    os: String,
    /// The instance's base URL; `None` until the person has chosen one.
    platform_url: Option<String>,
    /// A locked build talks to one instance and offers no switching.
    instance_locked: bool,
}

/// The OS part of `X-UniAiKit-Client`.
pub fn os_description() -> String {
    std::env::consts::OS.to_owned()
}

/// `X-UniAiKit-Client` for requests the core makes itself.
pub fn client_header(app: &AppHandle) -> String {
    format!("desktop/{} ({}; caps=)", app.package_info().version, os_description())
}

#[tauri::command]
pub fn app_info(app: AppHandle, session: State<'_, Session>) -> AppInfo {
    AppInfo {
        version: app.package_info().version.to_string(),
        os: os_description(),
        platform_url: session.instance.as_ref().map(|i| config::base_string(&i.url)),
        instance_locked: session.is_locked(),
    }
}

/// Checks an address before the person connects to it.
#[tauri::command]
pub async fn instance_probe(app: AppHandle, url: String) -> AppResult<Candidate> {
    instance::probe(&instance::parse(&url)?, &client_header(&app)).await
}

/// Connects to an instance: checks it again, signs out of the current one,
/// saves the choice and restarts the app.
#[tauri::command]
pub async fn instance_select(
    app: AppHandle,
    session: State<'_, Session>,
    url: String,
) -> AppResult<()> {
    if session.is_locked() {
        return Err(AppError::InstanceLocked);
    }
    let url = instance::parse(&url)?;
    if session.instance.as_ref().is_some_and(|current| current.url == url) {
        return Ok(());
    }
    // Never keep an address that is not a UniAiKit instance for the desktop.
    let candidate = instance::probe(&url, &client_header(&app)).await?;
    if !candidate.desktop_enabled {
        return Err(AppError::InstanceDesktopDisabled);
    }
    if let Ok(auth) = session.auth() {
        if let Err(error) = auth.sign_out().await {
            log::warn!("signing out before switching instance failed: {error}");
        }
    }
    session.file.save(&url)?;
    app.restart()
}

#[tauri::command]
pub async fn auth_access_token(session: State<'_, Session>) -> AppResult<Option<String>> {
    session.auth()?.access_token().await
}

#[tauri::command]
pub async fn auth_refresh(session: State<'_, Session>) -> AppResult<Option<String>> {
    session.auth()?.refresh().await
}

#[tauri::command]
pub fn auth_has_session(session: State<'_, Session>) -> AppResult<bool> {
    session.auth()?.has_session()
}

#[tauri::command]
pub async fn auth_sign_in(app: AppHandle, session: State<'_, Session>) -> AppResult<()> {
    session
        .auth()?
        .sign_in(&device_name(), |url| {
            app.opener()
                .open_url(url.as_str(), None::<&str>)
                .map_err(|e| AppError::SignInFailed(format!("cannot open the browser: {e}")))
        })
        .await
}

#[tauri::command]
pub async fn auth_sign_out(session: State<'_, Session>) -> AppResult<()> {
    session.auth()?.sign_out().await
}

/// Opens a link from a result in the default browser. Only web and mail
/// links: a model's output must never launch local files or programs.
#[tauri::command]
pub fn open_external(app: AppHandle, url: String) -> AppResult<()> {
    let parsed = Url::parse(&url).map_err(|_| AppError::InvalidArgument("not a URL".into()))?;
    if !is_safe_external(&parsed) {
        return Err(AppError::InvalidArgument("only http, https and mailto links open".into()));
    }
    app.opener()
        .open_url(parsed.as_str(), None::<&str>)
        .map_err(|e| AppError::Internal(e.to_string()))
}

pub fn is_safe_external(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https" | "mailto")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opens_only_web_and_mail_links() {
        let ok = |raw: &str| Url::parse(raw).map(|u| is_safe_external(&u)).unwrap_or(false);
        assert!(ok("https://example.org"));
        assert!(ok("mailto:someone@example.org"));
        assert!(!ok("file:///C:/Windows/System32/calc.exe"));
        assert!(!ok("ms-settings:privacy"));
        assert!(!ok("javascript:alert(1)"));
    }
}
