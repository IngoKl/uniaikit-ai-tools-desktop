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
use crate::dictation::capture::Microphone;
use crate::dictation::settings::DictationSettings;
use crate::dictation::{Dictation, DictationState};
use crate::documents::{self, Documents, OpenedDocument, SavedDocument};
use crate::error::{AppError, AppResult};
use crate::files::{self, SaveFormat, SaveTarget, SavedFile, Saves};
use crate::folders::{self, Folders, LocalFolderGrant, LocalToolOutcome, LocalToolRequest};
use crate::http::{self, Authorized};
use crate::instance::{self, Candidate, Session};
use crate::poller::{self, Poller};
use crate::store::{self, AppStore};
use crate::timer::{TimerSnapshot, Timers};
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
    // Nothing kept for this instance's accounts survives a switch (decision 0007).
    app.state::<AppStore>().wipe();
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
        .await?;
    poller::start(&app);
    Ok(())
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

// ---- The quick bar (`quick_bar.rs`) ---------------------------------------------
// Only the quick bar's capability (`quick-bar`) grants this.

/// The clipboard's text for the quick bar to offer, or `None` (setting off,
/// no text, a password manager's secret). Read when the window asks.
#[tauri::command]
pub async fn quick_bar_clipboard(app: AppHandle) -> AppResult<Option<String>> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::quick_bar::clipboard_offer(app.try_state::<AppStore>().as_deref())
    })
    .await
    .map_err(|e| AppError::Internal(e.to_string()))
}

// ---- Text files the editor opens and saves back (`documents.rs`) ---------------

/// Runs blocking file work off the main thread.
async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> AppResult<T> + Send + 'static,
) -> AppResult<T> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?
}

/// Shows the open dialog and reads the chosen text file; `None` when the
/// person cancels. `filter_label` names the text and Markdown filter.
#[tauri::command]
pub async fn document_open(
    app: AppHandle,
    filter_label: String,
) -> AppResult<Option<OpenedDocument>> {
    let dialog = file_dialog(&app).add_filter(&filter_label, &["md", "markdown", "txt"]);
    let chosen = dialog_answer(|sender| {
        dialog.pick_file(move |chosen| {
            let _ = sender.send(chosen);
        });
    })
    .await?;
    let Some(chosen) = chosen else { return Ok(None) };
    let path = chosen.into_path().map_err(|e| AppError::InvalidArgument(e.to_string()))?;
    let handle = app.clone();
    blocking(move || handle.state::<Documents>().open(path).map(Some)).await
}

/// Writes the text back to the file behind `handle`. With `expected_stamp`
/// a file that changed on disk since is not overwritten (`file_changed`).
#[tauri::command]
pub async fn document_save(
    app: AppHandle,
    handle: String,
    text: String,
    expected_stamp: Option<String>,
) -> AppResult<SavedDocument> {
    blocking(move || app.state::<Documents>().save(&handle, &text, expected_stamp.as_deref())).await
}

/// Shows the save dialog (which asks before it replaces a file) and writes
/// the text there; `None` when the person cancels. `like` names the
/// document whose line breaks the new file keeps.
#[tauri::command]
pub async fn document_save_as(
    app: AppHandle,
    suggested_name: String,
    formats: Vec<SaveFormat>,
    text: String,
    like: Option<String>,
) -> AppResult<Option<SavedDocument>> {
    files::validate_formats(&formats)?;
    documents::check_formats(&formats)?;
    let first = formats.first().map(|f| f.extension.as_str()).unwrap_or_default();
    let stem = files::sanitize_stem(&suggested_name, "Notizen");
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
    let chosen = chosen.into_path().map_err(|e| AppError::InvalidArgument(e.to_string()))?;
    let (path, _) = files::resolve_choice(chosen.clone(), &formats);
    // The dialog asked before replacing only the name it returned; a name the
    // core changed (an extension added) is a file nobody confirmed.
    let confirmed = path == chosen;
    let handle = app.clone();
    blocking(move || {
        handle.state::<Documents>().save_as(path, &text, like.as_deref(), confirmed).map(Some)
    })
    .await
}

/// Forgets a document; later saves naming it are refused.
#[tauri::command]
pub async fn document_close(documents: State<'_, Documents>, handle: String) -> AppResult<()> {
    documents.close(&handle)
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

// ---- The Lerneinheit timer (`timer.rs`) ----------------------------------------
// `async` and on a blocking thread: the timer writes the local store and
// waits for the tray, which runs on the main thread.

async fn on_timer<T: Send + 'static>(
    timers: &Timers,
    work: impl FnOnce(&Timers) -> AppResult<T> + Send + 'static,
) -> AppResult<T> {
    let timers = timers.clone();
    tauri::async_runtime::spawn_blocking(move || work(&timers))
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?
}

/// Starts a Lerneinheit of `minutes` (5–240); one already running is replaced.
#[tauri::command]
pub async fn timer_start(
    timers: State<'_, Timers>,
    label: String,
    minutes: u32,
    project: Option<String>,
) -> AppResult<Option<TimerSnapshot>> {
    on_timer(&timers, move |t| t.start(&label, minutes, project)).await
}

#[tauri::command]
pub async fn timer_pause(timers: State<'_, Timers>) -> AppResult<Option<TimerSnapshot>> {
    on_timer(&timers, |t| Ok(t.pause())).await
}

#[tauri::command]
pub async fn timer_resume(timers: State<'_, Timers>) -> AppResult<Option<TimerSnapshot>> {
    on_timer(&timers, |t| Ok(t.resume())).await
}

/// Ends it: after a minute of work `done` (the wrap-up), before that or
/// when already `done` it is cleared (`null`).
#[tauri::command]
pub async fn timer_stop(timers: State<'_, Timers>) -> AppResult<Option<TimerSnapshot>> {
    on_timer(&timers, |t| Ok(t.stop())).await
}

#[tauri::command]
pub async fn timer_state(timers: State<'_, Timers>) -> AppResult<Option<TimerSnapshot>> {
    on_timer(&timers, |t| Ok(t.state())).await
}

/// A value from the local store; only keys in `store::WEB_NAMESPACES`.
#[tauri::command]
pub async fn store_get(app: AppHandle, key: String) -> AppResult<Option<serde_json::Value>> {
    if !store::web_may_access(&key) {
        return Err(AppError::InvalidArgument("this key is not for the web view".into()));
    }
    let store = poller::ensure_account(&app).await?;
    tauri::async_runtime::spawn_blocking(move || store.get_value(&key))
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?
}

/// Sets a value in the local store (`null` removes it); only keys in
/// `store::WEB_NAMESPACES`.
#[tauri::command]
pub async fn store_set(app: AppHandle, key: String, value: serde_json::Value) -> AppResult<()> {
    if !store::web_may_access(&key) {
        return Err(AppError::InvalidArgument("this key is not for the web view".into()));
    }
    let store = poller::ensure_account(&app).await?;
    tauri::async_runtime::spawn_blocking(move || {
        store.set_value(&key, &value)?;
        // The mini timer follows its setting at once (`mini_timer.rs`).
        if key == crate::mini_timer::SETTING_KEY {
            crate::mini_timer::refresh(&app);
        }
        // So does Nib's desktop window (`nib_pet.rs`).
        if [crate::nib_pet::SETTING_KEY, crate::nib_pet::WANDER_KEY].contains(&key.as_str()) {
            crate::nib_pet::sync(&app);
        }
        // So does the quick bar's shortcut; a combo another app holds is
        // reported (`shortcut_taken`), the setting stays saved.
        if [crate::quick_bar::ENABLED_KEY, crate::quick_bar::SHORTCUT_KEY].contains(&key.as_str()) {
            crate::quick_bar::sync(&app)?;
        }
        Ok(())
    })
    .await
    .map_err(|e| AppError::Internal(e.to_string()))?
}

/// The last unread count the poller saw; `None` while unknown or the inbox is off.
#[tauri::command]
pub fn inbox_unread_count(poller: State<'_, Poller>) -> Option<u32> {
    poller.unread()
}

/// The unread count the platform just answered the UI (after opening,
/// deleting, „Alle gelesen“), so tray and badge follow at once instead of
/// at the next poll. Ignored while no poller runs (signed out).
#[tauri::command]
pub fn inbox_set_unread(app: AppHandle, count: u32) {
    poller::report_unread(&app, count);
}

// ------------------------------------------------------------ dictation
// Decision 0008. The core fetches the platform's dictation settings and
// model catalog itself; the web view names models by catalog id, never a
// URL or a path. Audio and transcripts never pass through these commands.

/// Fetches the platform's dictation settings now (the settings view
/// opened) and answers with the state; the poller keeps them current
/// otherwise. Needs a signed-in account (`store_unavailable`).
#[tauri::command]
pub async fn dictation_refresh_config(
    app: AppHandle,
    dictation: State<'_, Dictation>,
) -> AppResult<DictationState> {
    let dictation = dictation.inner().clone();
    dictation.refresh_config(&app).await
}

#[tauri::command]
pub async fn dictation_state(
    app: AppHandle,
    dictation: State<'_, Dictation>,
) -> AppResult<DictationState> {
    Ok(dictation.state(&app))
}

#[tauri::command]
pub async fn dictation_set_settings(
    app: AppHandle,
    dictation: State<'_, Dictation>,
    settings: DictationSettings,
) -> AppResult<DictationState> {
    poller::ensure_account(&app).await?;
    dictation.set_settings(&app, settings)
}

/// The capture field „Taste festlegen“ opened (`true`) or closed: the
/// current button is not watched meanwhile.
#[tauri::command]
pub async fn dictation_capture(
    app: AppHandle,
    dictation: State<'_, Dictation>,
    active: bool,
) -> AppResult<()> {
    dictation.set_capturing(&app, active);
    Ok(())
}

#[tauri::command]
pub async fn dictation_microphones() -> AppResult<Vec<Microphone>> {
    tauri::async_runtime::spawn_blocking(Dictation::microphones)
        .await
        .map_err(|e| AppError::Internal(e.to_string()))
}

/// Starts (`active`) or stops the microphone test on the chosen
/// microphone; its level comes as `dictation:mic-level` events, no audio
/// is kept. Refused while a dictation records (`microphone_busy`).
#[tauri::command]
pub async fn dictation_mic_test(
    app: AppHandle,
    dictation: State<'_, Dictation>,
    active: bool,
) -> AppResult<()> {
    let dictation = dictation.inner().clone();
    // Opening the microphone blocks for up to a few seconds.
    tauri::async_runtime::spawn_blocking(move || dictation.mic_test(&app, active))
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?
        .map_err(AppError::from)
}

/// „Stopp“ in the overlay pill (the only window granted it): ends the
/// recording and recognises it. Does nothing when nothing records.
#[tauri::command]
pub async fn dictation_overlay_stop(
    app: AppHandle,
    dictation: State<'_, Dictation>,
) -> AppResult<()> {
    dictation.overlay_stop(&app);
    Ok(())
}

/// „Abbrechen“ in the overlay pill (the only window granted it): drops
/// the recording unheard. Does nothing when nothing records.
#[tauri::command]
pub async fn dictation_overlay_cancel(
    app: AppHandle,
    dictation: State<'_, Dictation>,
) -> AppResult<()> {
    dictation.overlay_cancel(&app);
    Ok(())
}

/// Downloads, verifies and unpacks a catalog model; progress comes as
/// `dictation:model` events. Resolves when it is installed.
#[tauri::command]
pub async fn dictation_model_download(
    app: AppHandle,
    dictation: State<'_, Dictation>,
    id: String,
) -> AppResult<()> {
    let dictation = dictation.inner().clone();
    dictation.download_model(&app, &id).await
}

#[tauri::command]
pub async fn dictation_model_cancel(dictation: State<'_, Dictation>, id: String) -> AppResult<()> {
    dictation.cancel_download(&id)
}

#[tauri::command]
pub async fn dictation_model_delete(dictation: State<'_, Dictation>, id: String) -> AppResult<()> {
    let dictation = dictation.inner().clone();
    dictation.delete_model(&id).await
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

// ------------------------------------------------------------ Nib's desktop window
// `nib_pet.rs`; only that window's capability (`nib-pet`) grants these.

/// Seconds since the mouse cursor last moved, for Nib's mood.
#[tauri::command]
pub fn nib_pet_idle_seconds(pet: State<'_, crate::nib_pet::NibPet>) -> u64 {
    pet.idle_seconds()
}

/// What the pet shows besides its mood; then `nib-pet://status` on every change.
#[tauri::command]
pub fn nib_pet_status(pet: State<'_, crate::nib_pet::NibPet>) -> crate::nib_pet::PetStatus {
    pet.status()
}

/// Shows the main window with Nib's chat, the inbox or the newest result;
/// the core picks the route.
#[tauri::command]
pub fn nib_pet_open(
    app: AppHandle,
    pet: State<'_, crate::nib_pet::NibPet>,
    target: crate::nib_pet::OpenTarget,
) {
    crate::notify::open(&app, Some(&pet.route(target)));
}

/// Moves the pet's window `dx` logical pixels along its row; `false` at the edge.
#[tauri::command]
pub fn nib_pet_step(app: AppHandle, dx: i32) -> AppResult<bool> {
    crate::nib_pet::step(&app, dx)
}

/// „Ausblenden“: turns the setting off and closes the window.
#[tauri::command]
pub async fn nib_pet_hide(app: AppHandle) -> AppResult<()> {
    tauri::async_runtime::spawn_blocking(move || crate::nib_pet::hide(&app))
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?
}
