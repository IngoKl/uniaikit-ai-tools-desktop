//! UniAiKit Desktop: the thin native core.
//!
//! It does only what must happen on the PC (docs/architecture.md, „What Lives Where“):
//! sign-in and token storage, the windows and tray, saving result files,
//! local folders for the KI-Chat, the quick bar's shortcut, dictation, the
//! meeting recorder and the background poller. Everything the person sees is the
//! TypeScript UI in `src/`; everything that decides about content,
//! permissions or money is on the platform.

mod activity;
mod auth;
mod autostart;
mod commands;
mod config;
mod course_deadline_reminder;
mod dictation;
mod documents;
mod elevation;
mod error;
mod files;
mod flashcard_reminder;
mod folders;
mod http;
mod instance;
mod learning;
mod meetings;
mod mini_timer;
mod nib_pet;
mod nib_timer;
mod notify;
mod poller;
mod quick_bar;
mod quit;
mod reminders;
mod retention;
mod screen_agent;
mod store;
mod timer;
mod tool_folders;
mod tray;
mod uninstall;
mod updater;
mod webview_profile;
mod window_titles;

use tauri::ipc::CapabilityBuilder;
use tauri::{Manager, WindowEvent};
use tauri_plugin_window_state::StateFlags;
use url::Url;

/// Lets the web views of the main window, the quick bar and the agent pill reach exactly
/// the chosen instance through the HTTP plugin. Added at startup; switching
/// instance restarts the app, so the scope never covers two instances.
fn platform_http_capability(platform: &Url) -> CapabilityBuilder {
    let base = config::base_string(platform);
    CapabilityBuilder::new("platform-http")
        .window(tray::MAIN_WINDOW)
        .window(quick_bar::QUICK_BAR_WINDOW)
        .window(screen_agent::pill::PILL_WINDOW)
        .permission_scoped(
            "http:default",
            vec![serde_json::json!({ "url": format!("{base}/*") })],
            Vec::<serde_json::Value>::new(),
        )
}

/// Builds and runs the app.
///
/// # Panics
/// When Tauri cannot start (no WebView2, broken bundle); there is nothing to
/// recover then.
// The builder lists every plugin, state and command in one place.
#[allow(clippy::expect_used, clippy::too_many_lines)]
pub fn run() {
    let context = tauri::generate_context!();
    // Before the builder: a second start only hands its arguments to the first.
    if std::env::args_os().any(|argument| argument == uninstall::FORGET_SIGN_IN) {
        uninstall::forget_sign_in(&context);
        return;
    }
    // A start by Windows leaves the main window hidden; a restart repeats the
    // arguments without that (`autostart.rs`).
    let mut env = tauri::Env::default();
    let hidden = autostart::take_hidden(&mut env.args_os);
    tauri::Builder::default()
        .manage(env)
        // Must be registered first: a second start only focuses the first, and
        // one by Windows leaves it alone.
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            if !args.iter().any(|arg| arg == autostart::HIDDEN_ARG) {
                tray::show_main_window(app);
            }
        }))
        // The overlay places itself each time it shows; restoring its saved
        // position and visibility put it in odd places and showed it at start.
        .plugin(
            tauri_plugin_window_state::Builder::default()
                // Restoring this would show the main window at a hidden start.
                .with_state_flags(StateFlags::all() - StateFlags::VISIBLE)
                .with_denylist(&[
                    dictation::overlay::OVERLAY_WINDOW,
                    nib_pet::PET_WINDOW,
                    screen_agent::pill::PILL_WINDOW,
                    screen_agent::ink::INK_WINDOW,
                ])
                .build(),
        )
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        // App updates (docs/architecture.md#updates), driven from Rust only (`updater.rs`).
        .plugin(tauri_plugin_updater::Builder::new().build())
        // Dictation's push-to-talk button, used from Rust only (no `global-shortcut:*` permission).
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .setup(move |app| {
            if !hidden {
                tray::show_main_window(app.handle());
            }
            let file = instance::InstanceFile::in_folder(&app.path().app_config_dir()?);
            let chosen = instance::resolve(config::locked_platform_url(), &file);
            // Without an instance the UI shows the instance picker; no HTTP scope yet.
            let auth = match &chosen {
                Some(instance) => {
                    app.add_capability(platform_http_capability(&instance.url))?;
                    Some(auth::AuthManager::new(
                        instance.url.clone(),
                        commands::client_header(app.handle()),
                        Box::new(auth::store::KeyringStore::for_instance(&instance.url)),
                    )?)
                }
                None => None,
            };
            let path = app.path();
            let own_dirs: Vec<_> =
                [path.app_local_data_dir(), path.app_data_dir(), path.app_config_dir()]
                    .into_iter()
                    .filter_map(Result::ok)
                    .collect();
            // Local app data (docs/architecture.md#local-data), wiped whenever the grant is forgotten.
            let store = store::AppStore::new(
                &path.app_local_data_dir()?,
                chosen.as_ref().map(|instance| &instance.url),
            );
            // Local folders for the KI-Chat: each account's grants outlive sign-out.
            app.manage(folders::Folders::new(
                chosen.as_ref().map(|instance| &instance.url),
                &path.app_local_data_dir()?,
                &own_dirs,
                &store,
            ));
            // The Lerneinheit timer, kept in the store; it forgets itself on sign-out.
            let timers = timer::Timers::for_app(app.handle(), &store);
            // Nib's own timer (local to this PC), kept in the store as well.
            let nib_timer = nib_timer::NibTimer::for_app(app.handle(), &store);
            // The meeting recorder (docs/architecture.md#meeting-recorder): its recordings outlive sign-out.
            let recordings = meetings::Meetings::new(
                &path.app_local_data_dir()?,
                chosen.as_ref().map(|instance| &instance.url),
            );
            recordings.sweep_old_audio();
            app.manage(recordings);
            if let Some(auth) = &auth {
                // A rotated refresh token the Credential Manager refused lives
                // in memory only: say so, once, before the next start signs out.
                let handle = app.handle().clone();
                let account_store = store.clone();
                auth.on_token_unsaved(move || {
                    let english =
                        account_store.account().is_some_and(|a| a.locale.starts_with("en"));
                    if let Err(error) = notify::notify(&handle, &auth::unsaved_toast(english)) {
                        log::warn!("the unsaved-sign-in toast failed: {error}");
                    }
                });
                let handle = app.handle().clone();
                let store = store.clone();
                let timers = timers.clone();
                let nib_timer = nib_timer.clone();
                auth.on_signed_out(move || {
                    // Stopped and saved before the account is forgotten.
                    if let Some(meetings) = handle.try_state::<meetings::Meetings>() {
                        meetings.shutdown(&handle, Some(meetings::StopReason::SignedOut));
                    }
                    store.wipe();
                    webview_profile::clear(&handle);
                    timers.clear();
                    nib_timer.stop();
                    poller::stop(&handle);
                    if let Some(dictation) = handle.try_state::<dictation::Dictation>() {
                        dictation.shutdown(&handle);
                    }
                });
            }
            app.manage(store);
            app.manage(notify::Notifier::default());
            app.manage(poller::Poller::default());
            // The quick bar's shortcut follows the poller's switch and the settings.
            app.manage(quick_bar::QuickBar::default());
            // Nib on the desktop follows `features.nib` and its setting.
            app.manage(nib_pet::NibPet::default());
            // The planned Lerneinheit's toast, scheduled from the poller's overview reads.
            app.manage(learning::SessionReminder::default());
            // Nib's appointment reminders, scheduled from the poller's reads.
            app.manage(reminders::Reminders::default());
            notify::init(app.handle())?;
            app.manage(instance::Session::new(file, chosen, auth));
            app.manage(files::Saves::default());
            app.manage(tool_folders::ToolFolders::default());
            // Nibdive's run state (`screen_agent/`); the pill's own capability comes with its window.
            app.manage(screen_agent::ScreenAgent::default());
            // Its pill (shortcut follows `features.computer_use` and `settings.desktop_agent`) and its ink.
            app.manage(screen_agent::pill::AgentPill::default());
            app.manage(screen_agent::voice::Voice::default());
            app.manage(screen_agent::ink::Ink::default());
            app.manage(updater::Updates::default());
            app.manage(documents::Documents::default());
            // „Beenden“ in the tray asks first while the editor holds unsaved text.
            app.manage(quit::Quit::default());
            // Dictation (docs/architecture.md#dictation): models are shared by every instance on this PC.
            let vad = path
                .resolve("resources/silero_vad.onnx", tauri::path::BaseDirectory::Resource)
                .ok();
            app.manage(dictation::Dictation::new(&path.app_local_data_dir()?, vad));
            tray::create(app.handle())?;
            app.manage(timers);
            timer::restore_when_signed_in(app.handle());
            app.manage(nib_timer);
            nib_timer::restore_when_signed_in(app.handle());
            // Ends by itself when nobody is signed in; sign-in starts it again.
            poller::start(app.handle());
            // Keeps to the 30-day limits while the app runs (recordings' audio, Nib's transcript).
            retention::start(app.handle());
            // Looks for a newer release now and then; not in a locked build.
            updater::start(app.handle());
            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing the main window keeps the app in the tray („Beenden“ in the
            // tray quits); closing the quick bar hides it, so a run keeps going.
            if let WindowEvent::CloseRequested { api, .. } = event {
                if [tray::MAIN_WINDOW, quick_bar::QUICK_BAR_WINDOW, screen_agent::pill::PILL_WINDOW]
                    .contains(&window.label())
                {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::app_info,
            commands::app_set_unsaved,
            commands::app_quit,
            commands::update_check,
            commands::update_download,
            commands::update_install,
            commands::autostart_get,
            commands::autostart_set,
            commands::instance_probe,
            commands::instance_select,
            commands::auth_access_token,
            commands::auth_refresh,
            commands::auth_has_session,
            commands::auth_sign_in,
            commands::auth_sign_in_cancel,
            commands::auth_sign_out,
            commands::open_external,
            commands::notices_open,
            commands::save_choose,
            commands::save_write,
            commands::save_reveal,
            commands::tool_folder_pick,
            commands::tool_folder_remembered,
            commands::tool_folder_list,
            commands::tool_folder_read,
            commands::tool_folder_relation,
            commands::tool_folder_target,
            commands::tool_folder_open,
            commands::document_open,
            commands::document_save,
            commands::document_save_as,
            commands::document_close,
            commands::folder_add,
            commands::folder_list,
            commands::folder_grants_reset,
            commands::folder_remove,
            commands::folder_execute,
            commands::folder_read_text,
            commands::screen_execute,
            commands::screen_stop,
            commands::agent_pill_open,
            commands::agent_pill_set_state,
            commands::agent_pill_listen,
            commands::agent_pill_listen_cancel,
            commands::agent_pill_microphone,
            commands::agent_pill_hide,
            commands::agent_pill_messages,
            commands::agent_pill_confirm_key,
            commands::agent_pill_notice_seen,
            commands::agent_pill_mark_notice_seen,
            commands::agent_ink_get,
            commands::agent_ink_clear,
            commands::agent_ink_preview,
            commands::store_get,
            commands::store_set,
            commands::inbox_unread_count,
            commands::inbox_set_unread,
            commands::timer_start,
            commands::timer_pause,
            commands::timer_resume,
            commands::timer_stop,
            commands::timer_state,
            commands::dictation_refresh_config,
            commands::dictation_state,
            commands::dictation_set_settings,
            commands::dictation_capture,
            commands::dictation_microphones,
            commands::dictation_mic_test,
            commands::dictation_overlay_stop,
            commands::dictation_overlay_cancel,
            commands::dictation_model_download,
            commands::dictation_model_cancel,
            commands::dictation_model_delete,
            commands::quick_bar_clipboard,
            commands::nib_pet_idle_seconds,
            commands::nib_pet_status,
            commands::nib_pet_open,
            commands::nib_pet_step,
            commands::nib_pet_hide,
            commands::nib_pet_bubble,
            commands::nib_pet_bubble_dismiss,
            commands::nib_pet_bubble_act,
            commands::nib_pet_expand,
            commands::nib_timer_start,
            commands::nib_timer_pause,
            commands::nib_timer_resume,
            commands::nib_timer_stop,
            commands::meeting_devices,
            commands::meeting_start,
            commands::meeting_pause,
            commands::meeting_resume,
            commands::meeting_stop,
            commands::meeting_live,
            commands::meeting_list,
            commands::meeting_get,
            commands::meeting_rename,
            commands::meeting_delete,
            commands::meeting_transcribe,
            commands::meeting_cancel_transcription,
            commands::meeting_transcript,
            commands::meeting_set_transcript,
            commands::meeting_save_analysis,
            commands::meeting_analysis,
            commands::meeting_delete_analysis,
            commands::meeting_export_audio,
            commands::meeting_reveal,
            commands::meeting_document,
            commands::meeting_set_shared,
            commands::meeting_synced,
            commands::meeting_settle,
            commands::meeting_apply_document,
            commands::meeting_unlink,
        ])
        .build(context)
        .expect("UniAiKit Desktop failed to start")
        .run(|app, event| {
            // A running recording is closed properly on „Beenden“; after a
            // crash the next listing repairs it instead.
            if let tauri::RunEvent::Exit = event {
                if let Some(meetings) = app.try_state::<meetings::Meetings>() {
                    meetings.shutdown(app, None);
                }
            }
        });
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_main_window_can_be_zoomed() {
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap_or_default();
        assert_eq!(config["app"]["windows"][0]["zoomHotkeysEnabled"], true);
    }
}
