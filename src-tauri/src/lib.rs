//! UniAiKit Desktop: the thin native core.
//!
//! It does only what must happen on the PC (docs/architecture.md, „What lives where“):
//! sign-in and token storage, the window and tray, saving result files,
//! local folders for the KI-Chat, and (later milestones) hotkeys and the
//! folder watcher. Everything the person sees is the
//! TypeScript UI in `src/`; everything that decides about content,
//! permissions or money is on the platform.

mod auth;
mod commands;
mod config;
mod error;
mod files;
mod folders;
mod http;
mod instance;
mod tray;

use tauri::ipc::CapabilityBuilder;
use tauri::{Manager, WindowEvent};
use url::Url;

/// Lets the web view's HTTP plugin reach exactly the chosen instance. Added
/// at startup; switching instance restarts the app, so the scope never
/// covers two instances.
fn platform_http_capability(platform: &Url) -> CapabilityBuilder {
    let base = config::base_string(platform);
    CapabilityBuilder::new("platform-http").window(tray::MAIN_WINDOW).permission_scoped(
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
#[allow(clippy::expect_used)]
pub fn run() {
    tauri::Builder::default()
        // Must be registered first: a second start only focuses the first.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| tray::show_main_window(app)))
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let file =
                instance::InstanceFile::new(app.path().app_config_dir()?.join("instance.json"));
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
            app.manage(folders::Folders::new(
                chosen.as_ref().map(|instance| &instance.url),
                &path.app_local_data_dir()?,
                &own_dirs,
            ));
            app.manage(instance::Session::new(file, chosen, auth));
            app.manage(files::Saves::default());
            tray::create(app.handle())?;
            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing the window keeps the app in the tray. A setting to turn this off
            // follows with the settings view.
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == tray::MAIN_WINDOW {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::app_info,
            commands::instance_probe,
            commands::instance_select,
            commands::auth_access_token,
            commands::auth_refresh,
            commands::auth_has_session,
            commands::auth_sign_in,
            commands::auth_sign_out,
            commands::open_external,
            commands::save_choose,
            commands::save_write,
            commands::save_reveal,
            commands::folder_add,
            commands::folder_list,
            commands::folder_remove,
            commands::folder_execute,
            commands::folder_read_text,
        ])
        .run(tauri::generate_context!())
        .expect("UniAiKit Desktop failed to start");
}
