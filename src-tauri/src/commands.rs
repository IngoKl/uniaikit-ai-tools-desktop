//! Commands the web view may call: a thin layer that checks arguments,
//! calls the module that does the work and returns `AppResult`. Keep the
//! names in sync with `src/platform/tauri.ts` (`COMMANDS`).
//!
//! Commands that touch the disk, the credential store or the network are
//! `async`: Tauri runs a synchronous command on the main thread, which
//! would freeze the window while it waits.

// Tauri hands commands owned arguments (`AppHandle`, `State`, `String`).
#![allow(clippy::needless_pass_by_value)]

use serde::Serialize;
use tauri::ipc::{InvokeBody, Request};
use tauri::{AppHandle, Manager, Runtime, State};
use tauri_plugin_dialog::{DialogExt, FileDialogBuilder};
use tauri_plugin_opener::OpenerExt;
use tokio::sync::oneshot;
use url::Url;

use crate::auth::device_name;
use crate::config;
use crate::error::{AppError, AppResult};
use crate::files::{self, SaveFormat, SaveTarget, SavedFile, Saves};
use crate::folders::{self, Folders, LocalFolderGrant, LocalToolOutcome, LocalToolRequest};
use crate::http::{self, Authorized};
use crate::instance::{self, Candidate, Session};
use crate::tray;

/// Header that carries the save token next to the raw bytes of `save_write`.
const SAVE_TOKEN_HEADER: &str = "x-save-token";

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

/// `X-UniAiKit-Client` for requests the core makes itself.
pub fn client_header<R: Runtime>(app: &AppHandle<R>) -> String {
    http::client_header(&app.package_info().version)
}

/// A file dialog in front of the main window.
fn file_dialog(app: &AppHandle) -> FileDialogBuilder<tauri::Wry> {
    let dialog = app.dialog().file();
    match app.get_webview_window(tray::MAIN_WINDOW) {
        Some(window) => dialog.set_parent(&window),
        None => dialog,
    }
}

/// Shows a dialog without blocking: `show` gets the sender its callback
/// answers through, and this waits for the answer.
async fn dialog_answer<T: Send + 'static>(show: impl FnOnce(oneshot::Sender<T>)) -> AppResult<T> {
    let (sender, receiver) = oneshot::channel();
    show(sender);
    receiver.await.map_err(|_| AppError::Internal("the dialog vanished".into()))
}

#[tauri::command]
pub fn app_info(app: AppHandle, session: State<'_, Session>) -> AppInfo {
    AppInfo {
        version: app.package_info().version.to_string(),
        os: http::os_description(),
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
pub async fn auth_has_session(session: State<'_, Session>) -> AppResult<bool> {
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

/// Shows the save dialog. Returns `None` when the person cancels, else a
/// token for the chosen place; the path itself stays in the core.
#[tauri::command]
pub async fn save_choose(
    app: AppHandle,
    saves: State<'_, Saves>,
    suggested_name: String,
    formats: Vec<SaveFormat>,
) -> AppResult<Option<SaveTarget>> {
    files::validate_formats(&formats)?;
    let first = formats.first().map(|f| f.extension.as_str()).unwrap_or_default();
    let stem = files::sanitize_stem(&suggested_name, "Ergebnis");
    let mut dialog = file_dialog(&app).set_file_name(format!("{stem}.{first}"));
    for format in &formats {
        dialog = dialog.add_filter(&format.label, &[format.extension.as_str()]);
    }
    let chosen = dialog_answer(|sender| {
        dialog.save_file(move |chosen| {
            let _ = sender.send(chosen);
        });
    })
    .await?;
    let Some(chosen) = chosen else { return Ok(None) };
    let path = chosen.into_path().map_err(|e| AppError::InvalidArgument(e.to_string()))?;
    let (path, extension) = files::resolve_choice(path, &formats);
    saves.remember(path, extension).map(Some)
}

/// Writes the raw request body to a place chosen with `save_choose`. Never
/// overwrites: an existing name gets a number.
#[tauri::command]
pub async fn save_write(saves: State<'_, Saves>, request: Request<'_>) -> AppResult<SavedFile> {
    let token = request
        .headers()
        .get(SAVE_TOKEN_HEADER)
        .and_then(|value| value.to_str().ok())
        .ok_or_else(|| AppError::InvalidArgument("missing save token".into()))?;
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err(AppError::InvalidArgument("expected raw bytes".into()));
    };
    saves.write(token, bytes)
}

/// Shows a file saved this session in Explorer.
#[tauri::command]
pub fn save_reveal(app: AppHandle, saves: State<'_, Saves>, id: String) -> AppResult<()> {
    let path = saves.saved_path(&id)?;
    app.opener().reveal_item_in_dir(path).map_err(|e| AppError::Internal(e.to_string()))
}

/// Shows the folder dialog and keeps the chosen folder as a grant; `None`
/// when the person cancels.
#[tauri::command]
pub async fn folder_add(
    app: AppHandle,
    folders: State<'_, Folders>,
    writable: bool,
) -> AppResult<Option<LocalFolderGrant>> {
    let folders = folders.get()?;
    let dialog = file_dialog(&app);
    let chosen = dialog_answer(|sender| {
        dialog.pick_folder(move |chosen| {
            let _ = sender.send(chosen);
        });
    })
    .await?;
    let Some(chosen) = chosen else { return Ok(None) };
    let path = chosen.into_path().map_err(|e| AppError::InvalidArgument(e.to_string()))?;
    folders.grants.add(&path, writable, &folders.deny).map(Some)
}

#[tauri::command]
pub async fn folder_list(folders: State<'_, Folders>) -> AppResult<Vec<LocalFolderGrant>> {
    Ok(folders.get()?.grants.list())
}

#[tauri::command]
pub async fn folder_remove(folders: State<'_, Folders>, grant: String) -> AppResult<()> {
    folders.get()?.grants.remove(&grant)
}

/// Runs one `tool_request` on its grant and posts the answer to the
/// platform. A refused call is answered with its code, never run.
#[tauri::command]
pub async fn folder_execute(
    app: AppHandle,
    session: State<'_, Session>,
    folders: State<'_, Folders>,
    request: LocalToolRequest,
) -> AppResult<LocalToolOutcome> {
    let folders = folders.get()?;
    let header = client_header(&app);
    let client = Authorized { http: &folders.http, auth: session.auth()?, client_header: &header };
    folders::execute(folders, &client, request).await
}

/// The text of a file in a grant, for the diff on an approval card; stays
/// on the PC. `None` when it is missing, binary or too large.
#[tauri::command]
pub async fn folder_read_text(
    folders: State<'_, Folders>,
    grant: String,
    path: String,
) -> AppResult<Option<String>> {
    let Some(grant) = folders.get()?.grants.root(&grant) else { return Ok(None) };
    tauri::async_runtime::spawn_blocking(move || folders::tools::read_text(&grant.root, &path))
        .await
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
