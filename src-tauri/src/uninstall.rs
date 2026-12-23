//! What the uninstaller asks of the app (`installer/hooks.nsh`).
//!
//! „Delete the application data“ in the uninstaller removes the app's folders.
//! The sign-in is not in them: its token lives in the Windows Credential
//! Manager, under a name only the app knows. So the uninstaller starts the
//! app once more with [`FORGET_SIGN_IN`], and it signs out without a window.

use std::path::Path;
use std::time::Duration;

use url::Url;

use crate::auth::store::{KeyringStore, RefreshTokenStore};
use crate::auth::AuthManager;
use crate::error::AppResult;
use crate::instance::{self, Instance, InstanceFile};
use crate::{config, http};

/// The argument `installer/hooks.nsh` passes.
pub const FORGET_SIGN_IN: &str = "--forget-sign-in";
/// How long the platform may take to revoke the device; the uninstaller
/// waits for it, and the token is gone from this PC before.
const REVOKE_TIMEOUT: Duration = Duration::from_secs(5);

/// Ends the sign-in kept on this PC. Says nothing when it fails: the
/// uninstaller goes on either way.
pub fn forget_sign_in(context: &tauri::Context) {
    let config = dirs::config_dir().map(|dir| dir.join(&context.config().identifier));
    let Some(instance) = config.and_then(|dir| instance_in(&dir)) else { return };
    let store = KeyringStore::for_instance(&instance.url);
    let client_header = http::client_header(&context.package_info().version);
    let _ = tauri::async_runtime::block_on(end_sign_in(
        instance.url,
        client_header,
        store,
        REVOKE_TIMEOUT,
    ));
}

/// The instance the app talked to, by its config folder.
fn instance_in(config_dir: &Path) -> Option<Instance> {
    instance::resolve(config::locked_platform_url(), &InstanceFile::in_folder(config_dir))
}

async fn end_sign_in(
    platform: Url,
    client_header: String,
    store: impl RefreshTokenStore + 'static,
    revoke_timeout: Duration,
) -> AppResult<()> {
    let auth = AuthManager::new(platform, client_header, Box::new(store))?;
    // Out of time: the token is deleted already, only the answer is missing.
    tokio::time::timeout(revoke_timeout, auth.sign_out()).await.unwrap_or(Ok(()))
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use tokio::io::AsyncReadExt;
    use tokio::net::TcpListener;

    use super::*;
    use crate::auth::store::MemoryStore;

    /// The test keeps a hand on the store the sign-out empties.
    struct Shared(Arc<MemoryStore>);

    impl RefreshTokenStore for Shared {
        fn load(&self) -> AppResult<Option<String>> {
            self.0.load()
        }
        fn save(&self, token: &str) -> AppResult<()> {
            self.0.save(token)
        }
        fn delete(&self) -> AppResult<()> {
            self.0.delete()
        }
    }

    #[tokio::test]
    async fn the_sign_in_ends_even_when_the_platform_never_answers() -> AppResult<()> {
        let silent = TcpListener::bind(("127.0.0.1", 0)).await.unwrap_or_else(|_| unreachable!());
        let port = silent.local_addr().map_or(0, |address| address.port());
        let asked = tokio::spawn(async move {
            let (mut socket, _) = silent.accept().await.ok()?;
            let mut request = vec![0; 4096];
            let read = socket.read(&mut request).await.ok()?;
            // Never answered: open until the app hangs up.
            while socket.read(&mut [0; 1024]).await.is_ok_and(|more| more > 0) {}
            Some(String::from_utf8_lossy(&request[..read]).into_owned())
        });
        let platform =
            Url::parse(&format!("http://127.0.0.1:{port}")).unwrap_or_else(|_| unreachable!());
        let store = Arc::new(MemoryStore::default());
        store.save("r1")?;

        let ended = end_sign_in(
            platform,
            "desktop/0.0.0 (test; caps=)".into(),
            Shared(store.clone()),
            Duration::from_millis(300),
        );

        // The uninstaller waits no longer than that, and the token is gone.
        assert!(tokio::time::timeout(Duration::from_secs(5), ended).await.is_ok_and(|r| r.is_ok()));
        assert_eq!(store.load()?, None);
        let request = asked.await.ok().flatten().unwrap_or_default();
        assert!(request.starts_with("POST /oauth/revoke"), "{request}");
        Ok(())
    }

    #[test]
    fn finds_the_instance_where_the_app_keeps_it() -> AppResult<()> {
        let folder =
            std::env::temp_dir().join(format!("uniaikit-uninstall-{}", std::process::id()));
        let url = Url::parse("https://kit.example.org").unwrap_or_else(|_| unreachable!());
        assert!(instance_in(&folder).is_none());
        InstanceFile::in_folder(&folder).save(&url)?;
        assert_eq!(instance_in(&folder).map(|instance| instance.url), Some(url));
        let _ = std::fs::remove_dir_all(&folder);
        Ok(())
    }

    /// The uninstaller's half, which no test can run.
    #[test]
    fn the_uninstaller_passes_the_argument_when_the_data_is_deleted() {
        let nsis = &config::bundle_settings()["bundle"]["windows"]["nsis"];
        assert_eq!(nsis["installerHooks"], "installer/hooks.nsh");
        let hooks = include_str!("../installer/hooks.nsh");
        assert!(hooks.contains("!macro NSIS_HOOK_PREUNINSTALL"));
        assert!(hooks.contains("$DeleteAppDataCheckboxState = 1"));
        assert!(hooks.contains(&format!("${{MAINBINARYNAME}}.exe\" {FORGET_SIGN_IN}'")));
    }
}
