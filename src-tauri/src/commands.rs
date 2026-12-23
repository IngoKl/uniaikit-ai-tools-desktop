//! Commands the web view may call: a thin layer that checks arguments,
//! calls the module that does the work and returns `AppResult`. Keep the
//! names in sync with `src/platform/tauri.ts` (`COMMANDS`).
//!
//! Commands that touch the disk, the credential store or the network are
//! `async`: Tauri runs a synchronous command on the main thread, which
//! would freeze the window while it waits.

// Tauri hands commands owned arguments (`AppHandle`, `State`, `String`).
#![allow(clippy::needless_pass_by_value)]

use std::sync::Arc;

use serde::Serialize;
use tauri::ipc::{InvokeBody, Request};
use tauri::path::BaseDirectory;
use tauri::{AppHandle, Manager, Runtime, State};
use tauri_plugin_dialog::{DialogExt, FileDialogBuilder, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_opener::OpenerExt;
use tokio::sync::oneshot;
use url::Url;

use crate::auth::device_name;
use crate::autostart;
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
use crate::meetings::document::Document as MeetingDocument;
use crate::meetings::storage::SavedAnalysis;
use crate::meetings::{
    self, ExportedAudio, MeetingCode, MeetingDocumentInfo, MeetingLive, MeetingRecording, Meetings,
    SaveAnalysis, StartMeeting, TranscribeMeeting,
};
use crate::poller::{self, Poller};
use crate::quit::Quit;
use crate::screen_agent::ink::{self, AppInk, Ink, InkSet, Messages};
use crate::screen_agent::pill::{self, AgentPill, PillState, PILL_WINDOW};
use crate::screen_agent::{self, voice, ScreenAgent, ScreenRequest};
use crate::store::{self, AppStore};
use crate::timer::{TimerSnapshot, Timers};
use crate::tool_folders::{self, Listing, PickedFolder, Relation, Remembered, Role, ToolFolders};
use crate::tray;
use crate::updater::{self, UpdateInfo};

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
    /// Whether this build updates itself from the releases (not when locked).
    updates_enabled: bool,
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
        updates_enabled: updater::enabled(),
    }
}

/// The view's word on whether something is unsaved, so „Beenden“ in the tray
/// asks first (`quit.rs`).
#[tauri::command]
pub fn app_set_unsaved(quit: State<'_, Quit>, unsaved: bool) {
    quit.report(unsaved);
}

/// Ends the app: the person decided what happens to the unsaved text.
#[tauri::command]
pub fn app_quit(app: AppHandle) {
    app.exit(0);
}

/// Asks the release endpoint for a newer version; `None` when up to date.
#[tauri::command]
pub async fn update_check(app: AppHandle) -> AppResult<Option<UpdateInfo>> {
    updater::check(&app).await
}

/// Downloads the newest version and verifies it, ready for `update_install`.
#[tauri::command]
pub async fn update_download(app: AppHandle) -> AppResult<()> {
    updater::download(&app).await
}

/// Runs the downloaded installer; it restarts the app, so this returns only
/// on failure.
#[tauri::command]
pub async fn update_install(app: AppHandle) -> AppResult<()> {
    updater::install(&app)
}

/// Whether Windows starts the app at sign-in.
#[tauri::command]
pub async fn autostart_get() -> AppResult<bool> {
    blocking(autostart::is_on).await
}

/// Turns the start with Windows on or off.
#[tauri::command]
pub async fn autostart_set(on: bool) -> AppResult<()> {
    blocking(move || autostart::set(on)).await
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
    // Nothing kept for this instance's accounts survives a switch (docs/architecture.md#local-data).
    app.state::<AppStore>().wipe();
    crate::webview_profile::clear(&app);
    // The web view clears asynchronously; give it a moment before the restart ends the process.
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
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
                .map_err(|e| AppError::BrowserUnavailable(e.to_string()))
        })
        .await?;
    poller::start(&app);
    Ok(())
}

/// Ends the wait for the browser; `auth_sign_in` then answers `sign_in_canceled`.
#[tauri::command]
pub fn auth_sign_in_cancel(session: State<'_, Session>) -> AppResult<()> {
    session.auth()?.cancel_sign_in();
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

/// Opens the license texts of everything the installer ships
/// (`scripts/third-party-notices.mjs`) in the person's text editor.
#[tauri::command]
pub fn notices_open(app: AppHandle) -> AppResult<()> {
    let path = app
        .path()
        .resolve("THIRD_PARTY_NOTICES.txt", BaseDirectory::Resource)
        .map_err(|e| AppError::Internal(e.to_string()))?;
    // The resource directory is a `\\?\` path, which the shell does not open.
    app.opener()
        .open_path(dunce::simplified(&path).to_string_lossy(), None::<&str>)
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

// ---- Folders for tools that take files (`tool_folders.rs`) ---------------------

/// Shows the folder dialog for a tool's input or output folder and keeps the
/// choice (also as the tool's last one); `None` when the person cancels.
#[tauri::command]
pub async fn tool_folder_pick(
    app: AppHandle,
    folders: State<'_, ToolFolders>,
    tool_id: String,
    role: Role,
    title: String,
) -> AppResult<Option<PickedFolder>> {
    let title: String = title.chars().take(100).collect();
    let dialog = file_dialog(&app).set_title(title);
    let chosen = dialog_answer(|sender| {
        dialog.pick_folder(move |chosen| {
            let _ = sender.send(chosen);
        });
    })
    .await?;
    let Some(chosen) = chosen else { return Ok(None) };
    let path = chosen.into_path().map_err(|e| AppError::InvalidArgument(e.to_string()))?;
    let picked = folders.register(&path)?;
    // Remembering is a convenience: a store that is not there does not fail the pick.
    if let Ok(store) = poller::ensure_account(&app).await {
        if let Err(error) = tool_folders::remember(&store, &tool_id, role, &path) {
            log::warn!("could not remember a tool folder: {}", error.code());
        }
    }
    Ok(Some(picked))
}

/// The folders the person used last for this tool that still exist.
#[tauri::command]
pub async fn tool_folder_remembered(
    app: AppHandle,
    folders: State<'_, ToolFolders>,
    tool_id: String,
) -> AppResult<Remembered> {
    let Ok(store) = poller::ensure_account(&app).await else { return Ok(Remembered::default()) };
    let (input, output) = tool_folders::remembered_paths(&store, &tool_id);
    Ok(Remembered {
        input: input.map(|path| folders.register(&path)).transpose()?,
        output: output.map(|path| folders.register(&path)).transpose()?,
    })
}

/// The files of a picked input folder that a tool takes (`extensions` like
/// `".pdf"`, empty for every type).
#[tauri::command]
pub async fn tool_folder_list(
    folders: State<'_, ToolFolders>,
    token: String,
    recursive: bool,
    extensions: Vec<String>,
) -> AppResult<Listing> {
    let dir = folders.dir(&token)?;
    blocking(move || tool_folders::list_folder(&dir, recursive, &extensions)).await
}

/// The bytes of one listed file of an input folder, as a raw response.
#[tauri::command]
pub async fn tool_folder_read(
    folders: State<'_, ToolFolders>,
    token: String,
    path: String,
) -> AppResult<tauri::ipc::Response> {
    let dir = folders.dir(&token)?;
    blocking(move || tool_folders::read_file(&dir, &path)).await.map(tauri::ipc::Response::new)
}

/// How the output folder lies to the input folder (same, inside, ...).
#[tauri::command]
pub async fn tool_folder_relation(
    folders: State<'_, ToolFolders>,
    input: String,
    output: String,
) -> AppResult<Relation> {
    let (input, output) = (folders.dir(&input)?, folders.dir(&output)?);
    blocking(move || {
        tool_folders::relation(&input, &output)
            .map_err(|error| AppError::FileReadFailed(error.to_string()))
    })
    .await
}

/// A place in the output folder for a result file, named as the server named
/// it (made safe first; a type that would run is refused). The bytes then go
/// through `save_write`, which never overwrites.
#[tauri::command]
pub async fn tool_folder_target(
    folders: State<'_, ToolFolders>,
    saves: State<'_, Saves>,
    token: String,
    file_name: String,
) -> AppResult<SaveTarget> {
    saves.remember_result(&folders.dir(&token)?, &file_name)
}

/// Shows a picked folder in Explorer.
#[tauri::command]
pub async fn tool_folder_open(
    app: AppHandle,
    folders: State<'_, ToolFolders>,
    token: String,
) -> AppResult<()> {
    let dir = folders.dir(&token)?;
    app.opener()
        .open_path(dir.to_string_lossy(), None::<&str>)
        .map_err(|e| AppError::Internal(e.to_string()))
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
/// document whose line breaks the new file keeps, `others` the documents in
/// the other tabs, whose files are not replaced (`already_open`).
#[tauri::command]
pub async fn document_save_as(
    app: AppHandle,
    suggested_name: String,
    formats: Vec<SaveFormat>,
    text: String,
    like: Option<String>,
    others: Vec<String>,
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
        handle
            .state::<Documents>()
            .save_as(path, &text, like.as_deref(), &others, confirmed)
            .map(Some)
    })
    .await
}

/// Forgets a document; later saves naming it are refused.
#[tauri::command]
pub async fn document_close(documents: State<'_, Documents>, handle: String) -> AppResult<()> {
    documents.close(&handle)
}

/// Shows the folder dialog and keeps the chosen folder as a grant of the
/// signed-in account; `None` when the person cancels.
#[tauri::command]
pub async fn folder_add(
    app: AppHandle,
    folders: State<'_, Folders>,
    writable: bool,
) -> AppResult<Option<LocalFolderGrant>> {
    let folders = folders.get()?;
    poller::ensure_account(&app).await?;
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

/// The signed-in account's grants.
#[tauri::command]
pub async fn folder_list(
    app: AppHandle,
    folders: State<'_, Folders>,
) -> AppResult<Vec<LocalFolderGrant>> {
    let folders = folders.get()?;
    poller::ensure_account(&app).await?;
    Ok(folders.grants.list())
}

/// Whether the grants were lost to a damaged file since this was last
/// asked: `true` once, so the folder bar can tell the person. Call it
/// after `folder_list`, which is what finds the damage.
#[tauri::command]
pub async fn folder_grants_reset(folders: State<'_, Folders>) -> AppResult<bool> {
    Ok(folders.get()?.grants.take_reset())
}

#[tauri::command]
pub async fn folder_remove(
    app: AppHandle,
    folders: State<'_, Folders>,
    grant: String,
) -> AppResult<()> {
    let folders = folders.get()?;
    poller::ensure_account(&app).await?;
    folders.grants.remove(&grant)
}

/// Runs one `tool_request` on its grant and posts the answer to the
/// platform. A refused call is answered with its code, never run. A call
/// that needs the person (`folders::tools::destructive`) first asks in a
/// dialog shown from here, in every folder mode (BUG-0351); the web view
/// cannot answer it.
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
    folders::execute(folders, &client, request, confirm_dialog(app.clone())).await
}

/// The core's own yes/no dialog for a folder call that needs the person, in
/// front of the main window and in their language. Called on a blocking
/// thread (`blocking_show`).
fn confirm_dialog(app: AppHandle) -> folders::Confirm {
    Box::new(move |what, root| {
        let english = app
            .try_state::<AppStore>()
            .and_then(|store| store.account())
            .is_some_and(|account| account.locale.starts_with("en"));
        let prompt = folders::confirm::prompt(what, root, english);
        let dialog = app
            .dialog()
            .message(prompt.message)
            .title(prompt.title)
            .kind(MessageDialogKind::Warning)
            .buttons(MessageDialogButtons::OkCancelCustom(prompt.yes, prompt.no));
        let dialog = match app.get_webview_window(tray::MAIN_WINDOW) {
            Some(window) => dialog.parent(&window),
            None => dialog,
        };
        dialog.blocking_show()
    })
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

/// Runs one `screen_act` request (actions, then a frame only if the screen
/// changed) and posts the answer to the platform. The web view gets `{ok,
/// code}` only, never a frame. The monitor to work on is the one under the
/// pill (or under the cursor before the pill exists). The cursor is placed
/// through the pill window, which is on screen while the agent works (the
/// main window is often hidden in the tray); only without a pill the main
/// window serves.
#[tauri::command]
pub async fn screen_execute(
    app: AppHandle,
    session: State<'_, Session>,
    folders: State<'_, Folders>,
    agent: State<'_, ScreenAgent>,
    request: ScreenRequest,
) -> AppResult<LocalToolOutcome> {
    let folders = folders.get()?;
    let header = client_header(&app);
    let client = Authorized { http: &folders.http, auth: session.auth()?, client_header: &header };
    let window = app
        .get_webview_window(PILL_WINDOW)
        .or_else(|| app.get_webview_window(tray::MAIN_WINDOW))
        .ok_or_else(|| AppError::Internal("the pill and the main window are gone".into()))?;
    let anchor_app = app.clone();
    let anchor = move || {
        anchor_app
            .get_webview_window(PILL_WINDOW)
            .and_then(|pill| {
                let at = pill.outer_position().ok()?;
                let size = pill.outer_size().ok()?;
                let half = |side: u32| i32::try_from(side / 2).unwrap_or(0);
                Some((at.x + half(size.width), at.y + half(size.height)))
            })
            .unwrap_or_else(screen_agent::guard_cursor)
    };
    let pointer = Box::new(screen_agent::input::WindowPointer(window));
    let ink = Arc::new(AppInk { app: app.clone() });
    let pill = app
        .get_webview_window(PILL_WINDOW)
        .map(|window| Box::new(window) as Box<dyn pill::Cover + Send>);
    screen_agent::execute(&agent, &client, &folders.base, anchor, pointer, ink, pill, request).await
}

/// Stops Nibdive: the running batch ends at its next action
/// boundary and lets go of every key and button it holds. The agent's ink
/// is removed from the screen.
#[tauri::command]
pub async fn screen_stop(app: AppHandle, agent: State<'_, ScreenAgent>) -> AppResult<()> {
    agent.stop();
    ink::clear_all(&app);
    Ok(())
}

// ---- The agent pill and its ink (`screen_agent/pill.rs`, `ink.rs`) ----------------

/// Opens Nibdive's pill for a new task, as the shortcut does (the Nib
/// view's „Nibdive starten“). Main window only. `false` when the platform
/// does not offer the agent; nothing opens then.
#[tauri::command]
pub async fn agent_pill_open(app: AppHandle) -> AppResult<bool> {
    tauri::async_runtime::spawn_blocking(move || pill::open_for_task(&app))
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?
}

/// Switches the pill to `state` (`input`, `working`, `confirm`, `done`,
/// `done_details`): its size and whether it may take the focus. `height` is
/// how tall the pill's content is (logical px); the window grows to it
/// within the state's bounds.
#[tauri::command]
pub async fn agent_pill_set_state(
    app: AppHandle,
    state: PillState,
    height: Option<f64>,
) -> AppResult<()> {
    pill::set_state(&app, state, height)
}

/// Listens for a spoken task and answers the words, recognized on this PC
/// with the installed dictation model (`screen_agent/voice.rs`); nothing is
/// sent anywhere. `auto`: the pill just opened, so the person's setting
/// (`settings.desktop_agent_voice`) decides. The pill only.
#[tauri::command]
pub async fn agent_pill_listen(app: AppHandle, auto: bool) -> AppResult<voice::Heard> {
    Ok(voice::listen(&app, auto).await)
}

/// The name of the microphone the pill listens with (dictation's choice or
/// the system default), for the pill to show. The pill only.
#[tauri::command]
pub async fn agent_pill_microphone(app: AppHandle) -> AppResult<Option<String>> {
    tauri::async_runtime::spawn_blocking(move || voice::microphone_name(&app))
        .await
        .map_err(|e| AppError::Internal(format!("the microphone lookup did not finish: {e}")))
}

/// Cancels the pill's listening (Esc, typing). The pill only.
#[tauri::command]
pub async fn agent_pill_listen_cancel(voice: State<'_, voice::Voice>) -> AppResult<()> {
    voice.cancel();
    Ok(())
}

/// Hides the pill. A run that is still going is stopped and the ink goes.
#[tauri::command]
pub async fn agent_pill_hide(app: AppHandle) -> AppResult<()> {
    pill::hide(&app)
}

/// What the agent said since the last call (`says`, drained) and the texts
/// of the marks standing now (`ink`, for the live region). The pill pulls
/// this when `agent-pill:changed` arrives; nothing travels in the event.
#[tauri::command]
pub async fn agent_pill_messages(ink: State<'_, Ink>) -> AppResult<Messages> {
    Ok(ink.messages())
}

/// The answer the person gave with Ctrl+Alt+Y / Ctrl+Alt+N (`true` = Ja),
/// cleared on the way out; `None` when there is none or no confirmation is
/// pending. The pill pulls it when the payload-less `agent-pill:confirm-key`
/// arrives: the event decides nothing, only this answer does.
#[tauri::command]
pub async fn agent_pill_confirm_key(pill: State<'_, AgentPill>) -> AppResult<Option<bool>> {
    Ok(pill.take_answer())
}

/// Whether the person read Nibdive's first-use notice. The pill's only
/// window into the local store (it gets no `store_get`).
#[tauri::command]
pub async fn agent_pill_notice_seen(app: AppHandle) -> AppResult<bool> {
    let store = poller::ensure_account(&app).await?;
    tauri::async_runtime::spawn_blocking(move || {
        store.get::<bool>(store::keys::DESKTOP_AGENT_NOTICE_SEEN).map(|seen| seen == Some(true))
    })
    .await
    .map_err(|e| AppError::Internal(e.to_string()))?
}

/// Remembers that the person read the first-use notice. The pill's only
/// write to the local store (it gets no `store_set`).
#[tauri::command]
pub async fn agent_pill_mark_notice_seen(app: AppHandle) -> AppResult<()> {
    let store = poller::ensure_account(&app).await?;
    tauri::async_runtime::spawn_blocking(move || {
        store.set(store::keys::DESKTOP_AGENT_NOTICE_SEEN, &true)
    })
    .await
    .map_err(|e| AppError::Internal(e.to_string()))?
}

/// The marks to draw, in the ink window's CSS pixels. Only the ink window
/// may call this (it pulls when `agent-ink:changed` arrives).
#[tauri::command]
pub async fn agent_ink_get(ink: State<'_, Ink>) -> AppResult<InkSet> {
    Ok(ink.set())
}

/// Removes all ink and hides the ink window (the pill calls it when the
/// done state fades).
#[tauri::command]
pub async fn agent_ink_clear(app: AppHandle) -> AppResult<()> {
    ink::clear_all(&app);
    Ok(())
}

/// Marks where the call waiting for the person's yes would act (numbered
/// crosshairs in the ink window), so the person sees the real targets and
/// not only the model's words. `None` removes the preview. Only the pill
/// may call this; it takes the call's arguments and draws nothing from text.
#[tauri::command]
pub async fn agent_ink_preview(
    app: AppHandle,
    agent: State<'_, ScreenAgent>,
    args: Option<serde_json::Map<String, serde_json::Value>>,
) -> AppResult<()> {
    let geometry = agent.last_geometry();
    // A call that does not plan is refused when it runs; there is nothing to mark.
    let steps = match (&args, &geometry) {
        (Some(args), Some(geometry)) => screen_agent::actions::ScreenArgs::parse(args)
            .and_then(|parsed| parsed.plan(Some(geometry)))
            .ok(),
        _ => None,
    };
    ink::show_preview(&app, geometry.as_ref(), steps.as_deref());
    Ok(())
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
        // And Nibdive's shortcut (`screen_agent/pill.rs`).
        if [store::keys::DESKTOP_AGENT, store::keys::DESKTOP_AGENT_SHORTCUT].contains(&key.as_str())
        {
            pill::sync(&app)?;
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
// docs/architecture.md#dictation. The core fetches the platform's dictation settings and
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
/// recording and recognizes it. Does nothing when nothing records.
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

/// The bubble Nib shows now (after `nib-pet://bubble`); its route stays here.
#[tauri::command]
pub fn nib_pet_bubble(
    pet: State<'_, crate::nib_pet::NibPet>,
) -> Option<crate::nib_pet::BubbleView> {
    pet.bubble()
}

/// Closes bubble `id` (×, Escape, or its time ran out). Closing „Die Zeit
/// ist um!“ clears Nib's timer.
#[tauri::command]
pub async fn nib_pet_bubble_dismiss(app: AppHandle, id: u64) -> AppResult<()> {
    blocking(move || {
        let gone = app.try_state::<crate::nib_pet::NibPet>().and_then(|pet| pet.dismiss(id));
        after_bubble(&app, gone.as_ref());
        Ok(())
    })
    .await
}

/// The bubble's action: the core opens its route in the main window.
#[tauri::command]
pub async fn nib_pet_bubble_act(app: AppHandle, id: u64) -> AppResult<()> {
    blocking(move || {
        let gone = crate::nib_pet::act(&app, id);
        after_bubble(&app, gone.as_ref());
        Ok(())
    })
    .await
}

fn after_bubble(app: &AppHandle, gone: Option<&crate::nib_pet::Say>) {
    if gone.is_some_and(|say| say.kind == crate::nib_pet::BubbleKind::TimerDone) {
        if let Some(timer) = app.try_state::<crate::nib_timer::NibTimer>() {
            timer.clear_done();
        }
    }
}

/// Grows the pet's window for a bubble or its menu, or shrinks it back;
/// returns how far (logical px) Nib sits right of the window's middle.
#[tauri::command]
pub fn nib_pet_expand(app: AppHandle, expanded: bool) -> AppResult<i32> {
    crate::nib_pet::expand(&app, expanded)
}

// ---- Nib's timer (`nib_timer.rs`): local to this PC, from Nib's menu --------
// On a blocking thread: it writes the local store and may wait for the main thread.

async fn on_nib_timer<T: Send + 'static>(
    timer: &crate::nib_timer::NibTimer,
    work: impl FnOnce(&crate::nib_timer::NibTimer) -> AppResult<T> + Send + 'static,
) -> AppResult<T> {
    let timer = timer.clone();
    blocking(move || work(&timer)).await
}

/// Starts Nib's timer (1–240 minutes); one already there is replaced.
#[tauri::command]
pub async fn nib_timer_start(
    timer: State<'_, crate::nib_timer::NibTimer>,
    minutes: u32,
) -> AppResult<crate::nib_timer::NibTimerSnapshot> {
    on_nib_timer(&timer, move |t| t.start(minutes)).await
}

#[tauri::command]
pub async fn nib_timer_pause(
    timer: State<'_, crate::nib_timer::NibTimer>,
) -> AppResult<Option<crate::nib_timer::NibTimerSnapshot>> {
    on_nib_timer(&timer, |t| Ok(t.pause())).await
}

#[tauri::command]
pub async fn nib_timer_resume(
    timer: State<'_, crate::nib_timer::NibTimer>,
) -> AppResult<Option<crate::nib_timer::NibTimerSnapshot>> {
    on_nib_timer(&timer, |t| Ok(t.resume())).await
}

/// „Timer beenden“: forgets it.
#[tauri::command]
pub async fn nib_timer_stop(
    timer: State<'_, crate::nib_timer::NibTimer>,
) -> AppResult<Option<crate::nib_timer::NibTimerSnapshot>> {
    on_nib_timer(&timer, |t| Ok(t.stop())).await
}

// ---------------------------------------------------------------- The meeting recorder
// `meetings/` (docs/architecture.md#meeting-recorder). The web view names a recording only by id;
// the audio stays in the core.

fn meeting_root(meetings: &Meetings, store: &AppStore) -> AppResult<std::path::PathBuf> {
    meetings.root(store).map_err(AppError::from)
}

/// Runs blocking recorder work off the main thread.
async fn meeting_blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, MeetingCode> + Send + 'static,
) -> AppResult<T> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?
        .map_err(AppError::from)
}

/// The microphones and the output devices whose sound can be recorded.
#[tauri::command]
pub async fn meeting_devices() -> AppResult<meetings::capture::MeetingDevices> {
    tauri::async_runtime::spawn_blocking(meetings::capture::devices)
        .await
        .map_err(|e| AppError::Internal(e.to_string()))
}

/// Starts recording (`meeting_busy` while one runs).
#[tauri::command]
pub async fn meeting_start(
    app: AppHandle,
    meetings: State<'_, Meetings>,
    store: State<'_, AppStore>,
    request: StartMeeting,
) -> AppResult<MeetingRecording> {
    let root = meeting_root(&meetings, &store)?;
    let meetings = meetings.inner().clone();
    // Opening the devices blocks for up to a few seconds.
    meeting_blocking(move || meetings.start(&app, &root, &request)).await
}

#[tauri::command]
pub async fn meeting_pause(app: AppHandle, meetings: State<'_, Meetings>) -> AppResult<()> {
    let meetings = meetings.inner().clone();
    meeting_blocking(move || meetings.pause(&app, true)).await
}

#[tauri::command]
pub async fn meeting_resume(app: AppHandle, meetings: State<'_, Meetings>) -> AppResult<()> {
    let meetings = meetings.inner().clone();
    meeting_blocking(move || meetings.pause(&app, false)).await
}

/// Ends the running recording and answers it, saved; `None` when none runs.
#[tauri::command]
pub async fn meeting_stop(
    app: AppHandle,
    meetings: State<'_, Meetings>,
) -> AppResult<Option<MeetingRecording>> {
    let meetings = meetings.inner().clone();
    meeting_blocking(move || Ok(meetings.stop(&app, None))).await
}

#[tauri::command]
pub fn meeting_live(meetings: State<'_, Meetings>) -> Option<MeetingLive> {
    meetings.live()
}

#[tauri::command]
pub async fn meeting_list(
    meetings: State<'_, Meetings>,
    store: State<'_, AppStore>,
) -> AppResult<Vec<MeetingRecording>> {
    let root = meeting_root(&meetings, &store)?;
    let meetings = meetings.inner().clone();
    meeting_blocking(move || Ok(meetings.list(&root))).await
}

#[tauri::command]
pub async fn meeting_get(
    meetings: State<'_, Meetings>,
    store: State<'_, AppStore>,
    id: String,
) -> AppResult<MeetingRecording> {
    let root = meeting_root(&meetings, &store)?;
    let meetings = meetings.inner().clone();
    meeting_blocking(move || meetings.get(&root, &id)).await
}

#[tauri::command]
pub async fn meeting_rename(
    app: AppHandle,
    meetings: State<'_, Meetings>,
    store: State<'_, AppStore>,
    id: String,
    title: String,
) -> AppResult<MeetingRecording> {
    let root = meeting_root(&meetings, &store)?;
    let meetings = meetings.inner().clone();
    meeting_blocking(move || meetings.rename(&app, &root, &id, &title)).await
}

/// Moves a recording to the Recycle Bin.
#[tauri::command]
pub async fn meeting_delete(
    app: AppHandle,
    meetings: State<'_, Meetings>,
    store: State<'_, AppStore>,
    id: String,
) -> AppResult<()> {
    let root = meeting_root(&meetings, &store)?;
    let meetings = meetings.inner().clone();
    meeting_blocking(move || meetings.delete(&app, &root, &id)).await
}

/// Starts or resumes the transcription; the core uploads the parts itself.
#[tauri::command]
pub async fn meeting_transcribe(
    app: AppHandle,
    meetings: State<'_, Meetings>,
    store: State<'_, AppStore>,
    id: String,
    request: TranscribeMeeting,
) -> AppResult<MeetingRecording> {
    let root = meeting_root(&meetings, &store)?;
    let meetings = meetings.inner().clone();
    meeting_blocking(move || meetings.transcribe(&app, &root, &id, request)).await
}

#[tauri::command]
pub fn meeting_cancel_transcription(meetings: State<'_, Meetings>, id: String) -> AppResult<()> {
    meetings.cancel_transcription(&id).map_err(AppError::from)
}

#[tauri::command]
pub async fn meeting_transcript(
    meetings: State<'_, Meetings>,
    store: State<'_, AppStore>,
    id: String,
) -> AppResult<Option<String>> {
    let root = meeting_root(&meetings, &store)?;
    meeting_blocking(move || Meetings::transcript(&root, &id)).await
}

#[tauri::command]
pub async fn meeting_set_transcript(
    app: AppHandle,
    meetings: State<'_, Meetings>,
    store: State<'_, AppStore>,
    id: String,
    text: String,
) -> AppResult<MeetingRecording> {
    let root = meeting_root(&meetings, &store)?;
    let meetings = meetings.inner().clone();
    meeting_blocking(move || meetings.set_transcript(&app, &root, &id, &text)).await
}

#[tauri::command]
pub async fn meeting_save_analysis(
    app: AppHandle,
    meetings: State<'_, Meetings>,
    store: State<'_, AppStore>,
    id: String,
    analysis: SaveAnalysis,
) -> AppResult<SavedAnalysis> {
    let root = meeting_root(&meetings, &store)?;
    let meetings = meetings.inner().clone();
    meeting_blocking(move || meetings.save_analysis(&app, &root, &id, &analysis)).await
}

#[tauri::command]
pub async fn meeting_analysis(
    meetings: State<'_, Meetings>,
    store: State<'_, AppStore>,
    id: String,
    analysis_id: String,
) -> AppResult<String> {
    let root = meeting_root(&meetings, &store)?;
    meeting_blocking(move || Meetings::analysis(&root, &id, &analysis_id)).await
}

#[tauri::command]
pub async fn meeting_delete_analysis(
    app: AppHandle,
    meetings: State<'_, Meetings>,
    store: State<'_, AppStore>,
    id: String,
    analysis_id: String,
) -> AppResult<()> {
    let root = meeting_root(&meetings, &store)?;
    let meetings = meetings.inner().clone();
    meeting_blocking(move || meetings.delete_analysis(&app, &root, &id, &analysis_id)).await
}

/// Shows the save dialog and writes the whole recording there as one WAV
/// file; `None` when canceled. Never overwrites (a number is added).
#[tauri::command]
pub async fn meeting_export_audio(
    app: AppHandle,
    meetings: State<'_, Meetings>,
    store: State<'_, AppStore>,
    id: String,
    suggested_name: String,
) -> AppResult<Option<ExportedAudio>> {
    let root = meeting_root(&meetings, &store)?;
    if meetings.is_recording(&id) {
        return Err(MeetingCode::Busy.into());
    }
    let dir = Meetings::folder(&root, &id)?;
    let stem = files::sanitize_stem(&suggested_name, "Aufnahme");
    let dialog = file_dialog(&app).set_file_name(format!("{stem}.wav")).add_filter("WAV", &["wav"]);
    let chosen = dialog_answer(|sender| {
        dialog.save_file(move |chosen| {
            let _ = sender.send(chosen);
        });
    })
    .await?;
    let Some(chosen) = chosen else { return Ok(None) };
    let path = chosen.into_path().map_err(|e| AppError::InvalidArgument(e.to_string()))?;
    let wav = [SaveFormat { extension: "wav".into(), label: "WAV".into() }];
    let (path, _) = files::resolve_choice(path, &wav);
    meeting_blocking(move || meetings::export_audio(&dir, &path))
        .await
        .map(|file_name| Some(ExportedAudio { file_name }))
}

/// Opens the recording's folder in Explorer.
#[tauri::command]
pub async fn meeting_reveal(
    app: AppHandle,
    meetings: State<'_, Meetings>,
    store: State<'_, AppStore>,
    id: String,
) -> AppResult<()> {
    let root = meeting_root(&meetings, &store)?;
    let dir = Meetings::folder(&root, &id)?;
    app.opener()
        .open_path(dir.to_string_lossy(), None::<&str>)
        .map_err(|e| AppError::Internal(e.to_string()))
}

// Sharing with the platform. The sync itself runs in the UI
// with the platform client; these keep the recording's side of it.

/// The recording in the platform's meeting format, with its sync state.
#[tauri::command]
pub async fn meeting_document(
    meetings: State<'_, Meetings>,
    store: State<'_, AppStore>,
    id: String,
) -> AppResult<MeetingDocumentInfo> {
    let root = meeting_root(&meetings, &store)?;
    let meetings = meetings.inner().clone();
    meeting_blocking(move || meetings.document(&root, &id)).await
}

#[tauri::command]
pub async fn meeting_set_shared(
    app: AppHandle,
    meetings: State<'_, Meetings>,
    store: State<'_, AppStore>,
    id: String,
    shared: bool,
) -> AppResult<MeetingRecording> {
    let root = meeting_root(&meetings, &store)?;
    let meetings = meetings.inner().clone();
    meeting_blocking(move || meetings.set_shared(&app, &root, &id, shared)).await
}

/// The platform took the recording's document at `revision`.
#[tauri::command]
pub async fn meeting_synced(
    app: AppHandle,
    meetings: State<'_, Meetings>,
    store: State<'_, AppStore>,
    id: String,
    revision: u64,
) -> AppResult<MeetingRecording> {
    let root = meeting_root(&meetings, &store)?;
    let meetings = meetings.inner().clone();
    meeting_blocking(move || meetings.synced(&app, &root, &id, revision)).await
}

/// Records the platform's revision when its copy holds the same content as
/// the recording; `None` when they differ (a real conflict).
#[tauri::command]
pub async fn meeting_settle(
    app: AppHandle,
    meetings: State<'_, Meetings>,
    store: State<'_, AppStore>,
    id: String,
    document: MeetingDocument,
) -> AppResult<Option<MeetingRecording>> {
    let root = meeting_root(&meetings, &store)?;
    let meetings = meetings.inner().clone();
    meeting_blocking(move || meetings.settle(&app, &root, &id, &document)).await
}

/// Takes the platform's copy of the recording.
#[tauri::command]
pub async fn meeting_apply_document(
    app: AppHandle,
    meetings: State<'_, Meetings>,
    store: State<'_, AppStore>,
    id: String,
    document: MeetingDocument,
) -> AppResult<MeetingRecording> {
    let root = meeting_root(&meetings, &store)?;
    let meetings = meetings.inner().clone();
    meeting_blocking(move || meetings.apply(&app, &root, &id, &document)).await
}

/// The platform no longer has the meeting; the recording stays, unshared.
#[tauri::command]
pub async fn meeting_unlink(
    app: AppHandle,
    meetings: State<'_, Meetings>,
    store: State<'_, AppStore>,
    id: String,
) -> AppResult<MeetingRecording> {
    let root = meeting_root(&meetings, &store)?;
    let meetings = meetings.inner().clone();
    meeting_blocking(move || meetings.unlink(&app, &root, &id)).await
}
