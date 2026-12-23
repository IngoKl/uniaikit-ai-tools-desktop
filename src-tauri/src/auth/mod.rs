//! Sign-in and tokens: browser login, one revocable token per device
//! (contract: „Tokens“).
//!
//! - The refresh token stays here, in Windows Credential Manager.
//! - The web view asks for the access token through a command and keeps it
//!   only in memory.
//! - Refresh is single-flight: the platform has no grace period, so two
//!   refreshes with the same token would revoke the device. Every refresh
//!   goes through `refresh_gate`, and a caller that waited while another
//!   refreshed takes the new token instead of refreshing again.
//! - A rotated refresh token the Credential Manager will not take (after
//!   [`SAVE_ATTEMPTS`] tries) is kept in memory for the session, so the
//!   person is not signed out silently: the old token is already dead on
//!   the server. The stale stored one is deleted (a restart replaying it
//!   could revoke the device), every later refresh tries to save again, and
//!   `on_token_unsaved` tells the person (a toast: sign in again after the
//!   next start).

pub mod loopback;
pub mod oauth;
pub mod pkce;
pub mod store;

use std::sync::{Mutex, OnceLock, PoisonError};
use std::time::{Duration, Instant};

use tokio::sync::oneshot;
use url::Url;

use crate::error::{AppError, AppResult};
use loopback::{Callback, LoopbackListener};
use oauth::{OAuthClient, TokenError, TokenResponse};
use store::RefreshTokenStore;

/// How long the browser sign-in may take.
const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(5 * 60);
/// Treat an access token as expired this long before it really is.
const EXPIRY_SKEW: Duration = Duration::from_secs(30);
/// Tries to store a rotated refresh token before it is kept in memory only.
const SAVE_ATTEMPTS: u32 = 3;
/// The pause between two tries.
const SAVE_RETRY_PAUSE: Duration = Duration::from_millis(50);

#[derive(Clone)]
struct CachedToken {
    token: String,
    issued_at: Instant,
    expires_at: Instant,
}

impl CachedToken {
    fn new(token: String, expires_in: u64, now: Instant) -> Self {
        Self { token, issued_at: now, expires_at: now + Duration::from_secs(expires_in) }
    }

    fn is_fresh(&self, now: Instant) -> bool {
        now + EXPIRY_SKEW < self.expires_at
    }
}

pub struct AuthManager {
    platform: Url,
    oauth: OAuthClient,
    store: Box<dyn RefreshTokenStore>,
    access: Mutex<Option<CachedToken>>,
    refresh_gate: tokio::sync::Mutex<()>,
    sign_in_gate: tokio::sync::Mutex<()>,
    /// Held for the sign-in that waits for the browser; dropping it ends the wait.
    sign_in_waits: Mutex<Option<oneshot::Sender<()>>>,
    /// Runs whenever the grant is forgotten (sign-out, or the platform
    /// rejected it): wipes the local store and stops the poller.
    signed_out: OnceLock<SignedOutHook>,
    /// The rotated refresh token while the Credential Manager refuses it;
    /// wins over the stored one.
    unsaved: Mutex<Option<String>>,
    /// Runs when a rotated refresh token could not be stored.
    token_unsaved: OnceLock<SignedOutHook>,
}

type SignedOutHook = Box<dyn Fn() + Send + Sync>;

impl AuthManager {
    pub fn new(
        platform: Url,
        client_header: String,
        store: Box<dyn RefreshTokenStore>,
    ) -> AppResult<Self> {
        Ok(Self {
            oauth: OAuthClient::new(platform.clone(), client_header)?,
            platform,
            store,
            access: Mutex::new(None),
            refresh_gate: tokio::sync::Mutex::new(()),
            sign_in_gate: tokio::sync::Mutex::new(()),
            sign_in_waits: Mutex::new(None),
            signed_out: OnceLock::new(),
            unsaved: Mutex::new(None),
            token_unsaved: OnceLock::new(),
        })
    }

    /// Sets what runs when a rotated refresh token could not be stored and
    /// lives in memory only; once, at startup.
    pub fn on_token_unsaved(&self, hook: impl Fn() + Send + Sync + 'static) {
        if self.token_unsaved.set(Box::new(hook)).is_err() {
            log::warn!("the unsaved-token hook was already set");
        }
    }

    fn unsaved(&self) -> Option<String> {
        self.unsaved.lock().ok().and_then(|guard| guard.clone())
    }

    fn set_unsaved(&self, token: Option<String>) {
        if let Ok(mut guard) = self.unsaved.lock() {
            *guard = token;
        }
    }

    /// The live refresh token: the one kept in memory, else the stored one.
    fn refresh_token(&self) -> AppResult<Option<String>> {
        match self.unsaved() {
            Some(token) => Ok(Some(token)),
            None => self.store.load(),
        }
    }

    /// Stores a new refresh token, trying [`SAVE_ATTEMPTS`] times. When the
    /// store keeps refusing, the token stays in memory for this session,
    /// the stored (dead) one is deleted and the person is told.
    async fn keep_refresh_token(&self, token: &str) {
        for attempt in 1..=SAVE_ATTEMPTS {
            match self.store.save(token) {
                Ok(()) => {
                    self.set_unsaved(None);
                    return;
                }
                Err(error) => {
                    log::warn!("storing the refresh token failed (try {attempt}): {error}");
                    if attempt < SAVE_ATTEMPTS {
                        tokio::time::sleep(SAVE_RETRY_PAUSE).await;
                    }
                }
            }
        }
        log::error!("the refresh token is kept in memory for this session only");
        let first = self.unsaved().is_none();
        self.set_unsaved(Some(token.to_owned()));
        if let Err(error) = self.store.delete() {
            log::warn!("the stale refresh token could not be deleted: {error}");
        }
        if first {
            if let Some(hook) = self.token_unsaved.get() {
                hook();
            }
        }
    }

    /// Sets what runs whenever the grant is forgotten; once, at startup.
    pub fn on_signed_out(&self, hook: impl Fn() + Send + Sync + 'static) {
        if self.signed_out.set(Box::new(hook)).is_err() {
            log::warn!("the sign-out hook was already set");
        }
    }

    fn cached(&self) -> Option<CachedToken> {
        self.access.lock().ok().and_then(|guard| guard.clone())
    }

    fn set_cached(&self, token: Option<CachedToken>) {
        if let Ok(mut guard) = self.access.lock() {
            *guard = token;
        }
    }

    pub fn has_session(&self) -> AppResult<bool> {
        Ok(self.refresh_token()?.is_some())
    }

    /// A valid access token, refreshing if needed; `None` when signed out.
    pub async fn access_token(&self) -> AppResult<Option<String>> {
        if let Some(cached) = self.cached().filter(|c| c.is_fresh(Instant::now())) {
            return Ok(Some(cached.token));
        }
        self.refresh_since(Instant::now()).await
    }

    /// Called after a 401: a token newer than the failed one, or `None`
    /// when the person must sign in again.
    pub async fn refresh(&self) -> AppResult<Option<String>> {
        self.refresh_since(Instant::now()).await
    }

    async fn refresh_since(&self, requested_at: Instant) -> AppResult<Option<String>> {
        let _gate = self.refresh_gate.lock().await;
        if let Some(cached) = self.cached() {
            if cached.issued_at >= requested_at && cached.is_fresh(Instant::now()) {
                return Ok(Some(cached.token));
            }
        }
        let Some(refresh_token) = self.refresh_token()? else {
            self.set_cached(None);
            return Ok(None);
        };
        match self.oauth.refresh(&refresh_token).await {
            Ok(tokens) => Ok(Some(self.accept(tokens).await)),
            Err(TokenError::GrantRejected(code)) => {
                log::info!("device grant rejected ({code}); signing out locally");
                // A token that cannot be deleted is dead all the same; the
                // person must get to the sign-in, not to that error.
                if let Err(error) = self.forget() {
                    log::warn!("the rejected grant could not be deleted: {error}");
                }
                Ok(None)
            }
            Err(TokenError::Other(error)) => Err(error),
        }
    }

    /// Keeps the rotated refresh token first: the old one is already dead.
    async fn accept(&self, tokens: TokenResponse) -> String {
        self.keep_refresh_token(&tokens.refresh_token).await;
        self.set_cached(Some(CachedToken::new(
            tokens.access_token.clone(),
            tokens.expires_in,
            Instant::now(),
        )));
        tokens.access_token
    }

    fn forget(&self) -> AppResult<()> {
        self.set_cached(None);
        self.set_unsaved(None);
        if let Some(hook) = self.signed_out.get() {
            hook();
        }
        self.store.delete()
    }

    /// Runs the browser sign-in. `open_browser` opens the given URL in the
    /// system browser. A sign-in that still waits gives way to a new one;
    /// [`Self::cancel_sign_in`] ends it without one.
    pub async fn sign_in(
        &self,
        device_name: &str,
        open_browser: impl FnOnce(&Url) -> AppResult<()>,
    ) -> AppResult<()> {
        let (waits, canceled) = oneshot::channel();
        self.set_sign_in_waits(Some(waits));
        let _gate = self.sign_in_gate.lock().await;

        let listener = LoopbackListener::bind().await?;
        let pkce = pkce::Pkce::generate();
        let state = pkce::generate_state();
        let url = oauth::authorize_url(
            &self.platform,
            listener.redirect_uri(),
            &pkce.challenge,
            &state,
            device_name,
        )?;
        let redirect_uri = listener.redirect_uri().to_owned();

        open_browser(&url)?;
        let callback = tokio::select! {
            callback = listener.wait(&state, SIGN_IN_TIMEOUT) => callback?,
            _ = canceled => return Err(AppError::SignInCanceled),
        };
        let code = match callback {
            Callback::Code(code) => code,
            Callback::Error(error) if error == "access_denied" => {
                return Err(AppError::SignInDeclined)
            }
            Callback::Error(error) => return Err(AppError::SignInFailed(error)),
        };

        let tokens = self.oauth.exchange_code(&code, &redirect_uri, &pkce.verifier).await.map_err(
            |error| match error {
                TokenError::GrantRejected(code) => AppError::SignInFailed(code),
                TokenError::Other(error) => error,
            },
        )?;
        let previous = {
            let _refresh = self.refresh_gate.lock().await;
            self.accept_sign_in(tokens).await
        };
        // The replaced grant would stay valid on the server; revoke it (best effort).
        if let Some(token) = previous {
            self.oauth.revoke(&token).await;
        }
        Ok(())
    }

    /// Ends a sign-in that waits for the browser; it returns
    /// `sign_in_canceled`. Nothing happens when none waits.
    pub fn cancel_sign_in(&self) {
        self.set_sign_in_waits(None);
    }

    fn set_sign_in_waits(&self, waits: Option<oneshot::Sender<()>>) {
        *self.sign_in_waits.lock().unwrap_or_else(PoisonError::into_inner) = waits;
    }

    /// Keeps the grant of a finished sign-in. When one was stored already
    /// (a sign-in over a live session, perhaps of another account), that
    /// session is forgotten first: the sign-out hook wipes the local store,
    /// stops the poller and clears the timer and dictation, so nothing of
    /// it carries over to the new one. Returns the replaced refresh token.
    async fn accept_sign_in(&self, tokens: TokenResponse) -> Option<String> {
        let previous = self.refresh_token().ok().flatten();
        if previous.is_some() {
            log::info!("signing in over a live session; forgetting the previous one");
            self.set_cached(None);
            self.set_unsaved(None);
            if let Some(hook) = self.signed_out.get() {
                hook();
            }
        }
        self.accept(tokens).await;
        previous
    }

    /// Forgets the grant locally, then revokes it on the server (best
    /// effort). Neither depends on the Credential Manager: a stored token
    /// that cannot be read is deleted all the same, and one that cannot be
    /// deleted is dead on the server, so the next start is signed out
    /// either way. Its error is returned at the end.
    pub async fn sign_out(&self) -> AppResult<()> {
        let _gate = self.refresh_gate.lock().await;
        let loaded = self.refresh_token();
        let forgotten = self.forget();
        if let Ok(Some(token)) = &loaded {
            self.oauth.revoke(token).await;
        }
        let result = loaded.and(forgotten);
        if let Err(error) = &result {
            log::warn!("the credential store failed on sign-out: {error}");
        }
        result
    }
}

/// The toast when the sign-in lives in memory only (see the module docs).
pub fn unsaved_toast(english: bool) -> crate::notify::Toast {
    let (title, body) = if english {
        (
            "Sign-in not saved",
            "Windows would not store your sign-in. You stay signed in until you close the app; after that, sign in again.",
        )
    } else {
        (
            "Anmeldung nicht gespeichert",
            "Windows hat deine Anmeldung nicht gespeichert. Du bleibst angemeldet, bis du die App schließt; danach meldest du dich neu an.",
        )
    };
    crate::notify::Toast { title: title.to_owned(), body: body.to_owned(), action: None }
}

/// The name shown on the consent page and in the device list.
pub fn device_name() -> String {
    std::env::var("COMPUTERNAME")
        .ok()
        .filter(|name| !name.trim().is_empty())
        .map_or_else(|| "Windows-PC".to_owned(), |name| name.chars().take(100).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn token_is_stale_shortly_before_expiry() {
        let now = Instant::now();
        let token = CachedToken::new("t".into(), 900, now);
        assert!(token.is_fresh(now));
        assert!(token.is_fresh(now + Duration::from_secs(860)));
        assert!(!token.is_fresh(now + Duration::from_secs(880)));
    }

    #[tokio::test]
    async fn signed_out_without_a_stored_grant() -> AppResult<()> {
        let platform = Url::parse("http://127.0.0.1:9").unwrap_or_else(|_| unreachable!());
        let manager = AuthManager::new(
            platform,
            "desktop/0.0.0 (test; caps=)".into(),
            Box::new(store::MemoryStore::default()),
        )?;
        assert!(!manager.has_session()?);
        assert_eq!(manager.access_token().await?, None);
        Ok(())
    }

    #[tokio::test]
    async fn signing_out_runs_the_hook() -> AppResult<()> {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use std::sync::Arc;
        let platform = Url::parse("http://127.0.0.1:9").unwrap_or_else(|_| unreachable!());
        let manager = AuthManager::new(
            platform,
            "desktop/0.0.0 (test; caps=)".into(),
            Box::new(store::MemoryStore::default()),
        )?;
        let calls = Arc::new(AtomicUsize::new(0));
        let counter = calls.clone();
        manager.on_signed_out(move || {
            counter.fetch_add(1, Ordering::SeqCst);
        });
        manager.sign_out().await?;
        assert_eq!(calls.load(Ordering::SeqCst), 1);
        Ok(())
    }

    /// A store whose delete fails, as the Credential Manager may.
    #[derive(Default)]
    struct UndeletableStore(store::MemoryStore);

    impl RefreshTokenStore for UndeletableStore {
        fn load(&self) -> AppResult<Option<String>> {
            self.0.load()
        }
        fn save(&self, token: &str) -> AppResult<()> {
            self.0.save(token)
        }
        fn delete(&self) -> AppResult<()> {
            Err(AppError::CredentialStore("delete refused".into()))
        }
    }

    #[tokio::test]
    async fn signing_out_revokes_even_when_the_delete_fails() -> AppResult<()> {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use std::sync::Arc;
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let server = tokio::net::TcpListener::bind(("127.0.0.1", 0))
            .await
            .map_err(|e| AppError::Internal(e.to_string()))?;
        let port = server.local_addr().map_err(|e| AppError::Internal(e.to_string()))?.port();
        let seen = tokio::spawn(async move {
            let (mut socket, _) = server.accept().await.ok()?;
            let mut buffer = vec![0; 4096];
            let read = socket.read(&mut buffer).await.ok()?;
            let reply = "HTTP/1.1 200 OK\r\ncontent-length: 0\r\nconnection: close\r\n\r\n";
            socket.write_all(reply.as_bytes()).await.ok()?;
            Some(String::from_utf8_lossy(&buffer[..read]).into_owned())
        });

        let platform =
            Url::parse(&format!("http://127.0.0.1:{port}")).unwrap_or_else(|_| unreachable!());
        let store = UndeletableStore::default();
        store.save("r1")?;
        let manager =
            AuthManager::new(platform, "desktop/0.0.0 (test; caps=)".into(), Box::new(store))?;
        manager.set_cached(Some(CachedToken::new("a1".into(), 900, Instant::now())));
        let calls = Arc::new(AtomicUsize::new(0));
        let counter = calls.clone();
        manager.on_signed_out(move || {
            counter.fetch_add(1, Ordering::SeqCst);
        });

        let result = manager.sign_out().await;
        assert!(matches!(result, Err(AppError::CredentialStore(_))));
        assert_eq!(calls.load(Ordering::SeqCst), 1);
        assert!(manager.cached().is_none());
        let request = seen.await.map_err(|e| AppError::Internal(e.to_string()))?;
        let request = request.unwrap_or_default();
        assert!(request.starts_with("POST /oauth/revoke"), "{request}");
        Ok(())
    }

    /// A store that cannot be read, but still deletes.
    #[derive(Default)]
    struct UnreadableStore {
        deletes: std::sync::Arc<std::sync::atomic::AtomicUsize>,
    }

    impl RefreshTokenStore for UnreadableStore {
        fn load(&self) -> AppResult<Option<String>> {
            Err(AppError::CredentialStore("read refused".into()))
        }
        fn save(&self, _token: &str) -> AppResult<()> {
            Ok(())
        }
        fn delete(&self) -> AppResult<()> {
            self.deletes.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            Ok(())
        }
    }

    #[tokio::test]
    async fn signing_out_forgets_a_token_that_cannot_be_read() -> AppResult<()> {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use std::sync::Arc;

        let store = UnreadableStore::default();
        let deletes = store.deletes.clone();
        let manager = manager_with(store)?;
        manager.set_cached(Some(CachedToken::new("a1".into(), 900, Instant::now())));
        let calls = Arc::new(AtomicUsize::new(0));
        let counter = calls.clone();
        manager.on_signed_out(move || {
            counter.fetch_add(1, Ordering::SeqCst);
        });

        let result = manager.sign_out().await;

        assert!(matches!(result, Err(AppError::CredentialStore(_))));
        assert_eq!(calls.load(Ordering::SeqCst), 1);
        assert!(manager.cached().is_none());
        assert_eq!(deletes.load(Ordering::SeqCst), 1);
        Ok(())
    }

    #[tokio::test]
    async fn a_rejected_grant_leads_to_the_sign_in_even_when_it_cannot_be_deleted() -> AppResult<()>
    {
        let port = crate::http::test_server::serve_once(
            "HTTP/1.1 400 Bad Request\r\ncontent-type: application/json\r\nconnection: close",
            vec![br#"{"error":"invalid_grant"}"#.to_vec()],
        )
        .await;
        let platform =
            Url::parse(&format!("http://127.0.0.1:{port}")).unwrap_or_else(|_| unreachable!());
        let store = UndeletableStore::default();
        store.save("r1")?;
        let manager =
            AuthManager::new(platform, "desktop/0.0.0 (test; caps=)".into(), Box::new(store))?;

        assert_eq!(manager.access_token().await?, None);
        Ok(())
    }

    #[tokio::test]
    async fn signing_in_over_a_live_session_forgets_it_first() -> AppResult<()> {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use std::sync::Arc;
        let platform = Url::parse("http://127.0.0.1:9").unwrap_or_else(|_| unreachable!());
        let store = store::MemoryStore::default();
        let manager =
            AuthManager::new(platform, "desktop/0.0.0 (test; caps=)".into(), Box::new(store))?;
        let calls = Arc::new(AtomicUsize::new(0));
        let counter = calls.clone();
        manager.on_signed_out(move || {
            counter.fetch_add(1, Ordering::SeqCst);
        });
        let tokens = |refresh: &str| TokenResponse {
            access_token: format!("access-{refresh}"),
            refresh_token: refresh.into(),
            expires_in: 900,
        };
        // A first sign-in: nothing to forget.
        assert_eq!(manager.accept_sign_in(tokens("r1")).await, None);
        assert_eq!(calls.load(Ordering::SeqCst), 0);
        // Again while signed in: the hook runs before the new grant is kept.
        assert_eq!(manager.accept_sign_in(tokens("r2")).await.as_deref(), Some("r1"));
        assert_eq!(calls.load(Ordering::SeqCst), 1);
        assert_eq!(manager.store.load()?.as_deref(), Some("r2"));
        assert_eq!(manager.cached().map(|c| c.token).as_deref(), Some("access-r2"));
        Ok(())
    }

    /// A store that refuses `failures` saves, then works.
    struct FlakyStore {
        inner: store::MemoryStore,
        failures: std::sync::atomic::AtomicU32,
    }

    impl FlakyStore {
        fn failing(times: u32) -> Self {
            Self {
                inner: store::MemoryStore::default(),
                failures: std::sync::atomic::AtomicU32::new(times),
            }
        }
    }

    impl RefreshTokenStore for FlakyStore {
        fn load(&self) -> AppResult<Option<String>> {
            self.inner.load()
        }
        fn save(&self, token: &str) -> AppResult<()> {
            use std::sync::atomic::Ordering;
            if self.failures.load(Ordering::SeqCst) > 0 {
                self.failures.fetch_sub(1, Ordering::SeqCst);
                return Err(AppError::CredentialStore("locked".into()));
            }
            self.inner.save(token)
        }
        fn delete(&self) -> AppResult<()> {
            self.inner.delete()
        }
    }

    fn tokens(refresh: &str) -> TokenResponse {
        TokenResponse {
            access_token: format!("access-{refresh}"),
            refresh_token: refresh.into(),
            expires_in: 900,
        }
    }

    fn manager_with(store: impl RefreshTokenStore + 'static) -> AppResult<AuthManager> {
        let platform = Url::parse("http://127.0.0.1:9").unwrap_or_else(|_| unreachable!());
        AuthManager::new(platform, "desktop/0.0.0 (test; caps=)".into(), Box::new(store))
    }

    #[tokio::test]
    async fn a_rotated_token_survives_a_passing_keyring_error() -> AppResult<()> {
        let manager = manager_with(FlakyStore::failing(SAVE_ATTEMPTS - 1))?;
        assert_eq!(manager.accept(tokens("r2")).await, "access-r2");
        assert_eq!(manager.store.load()?.as_deref(), Some("r2"));
        assert_eq!(manager.unsaved(), None);
        Ok(())
    }

    #[tokio::test]
    async fn a_rotated_token_the_keyring_refuses_stays_in_memory() -> AppResult<()> {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use std::sync::Arc;
        let store = FlakyStore::failing(2 * SAVE_ATTEMPTS);
        store.inner.save("r1")?;
        let manager = manager_with(store)?;
        let told = Arc::new(AtomicUsize::new(0));
        let counter = told.clone();
        manager.on_token_unsaved(move || {
            counter.fetch_add(1, Ordering::SeqCst);
        });

        // Still signed in, with the new token for the next refresh; the dead
        // stored one is gone, so a restart never replays it.
        assert_eq!(manager.accept(tokens("r2")).await, "access-r2");
        assert!(manager.has_session()?);
        assert_eq!(manager.refresh_token()?.as_deref(), Some("r2"));
        assert_eq!(manager.store.load()?, None);
        assert_eq!(told.load(Ordering::SeqCst), 1);

        // Refused again: told once only.
        manager.accept(tokens("r3")).await;
        assert_eq!(manager.refresh_token()?.as_deref(), Some("r3"));
        assert_eq!(told.load(Ordering::SeqCst), 1);

        // The keyring works again: saved, and memory lets go.
        manager.accept(tokens("r4")).await;
        assert_eq!(manager.store.load()?.as_deref(), Some("r4"));
        assert_eq!(manager.unsaved(), None);
        Ok(())
    }

    #[tokio::test]
    async fn signing_out_forgets_a_token_kept_in_memory() -> AppResult<()> {
        let manager = manager_with(FlakyStore::failing(SAVE_ATTEMPTS))?;
        manager.accept(tokens("r2")).await;
        assert!(manager.has_session()?);
        manager.forget()?;
        assert!(!manager.has_session()?);
        Ok(())
    }

    /// No browser on this PC: ends a sign-in before its wait.
    fn no_browser(_: &Url) -> AppResult<()> {
        Err(AppError::BrowserUnavailable("none installed".into()))
    }

    #[tokio::test]
    async fn canceling_ends_the_wait_and_frees_the_way() -> AppResult<()> {
        let manager = manager_with(store::MemoryStore::default())?;
        let canceled = manager.sign_in("PC", |_| {
            manager.cancel_sign_in();
            Ok(())
        });
        assert!(matches!(canceled.await, Err(AppError::SignInCanceled)));

        // The next one starts at once: nothing of the canceled one is left.
        let next = manager.sign_in("PC", no_browser).await;
        assert!(matches!(next, Err(AppError::BrowserUnavailable(_))));
        Ok(())
    }

    #[tokio::test]
    async fn a_new_sign_in_replaces_one_that_still_waits() -> AppResult<()> {
        let manager = std::sync::Arc::new(manager_with(store::MemoryStore::default())?);
        let (opened, browser_open) = oneshot::channel();
        let waiting = manager.clone();
        let first = tokio::spawn(async move {
            waiting
                .sign_in("PC", |_| {
                    let _ = opened.send(());
                    Ok(())
                })
                .await
        });
        assert!(browser_open.await.is_ok());

        let second = manager.sign_in("PC", no_browser).await;
        assert!(matches!(second, Err(AppError::BrowserUnavailable(_))));
        assert!(matches!(first.await, Ok(Err(AppError::SignInCanceled))));
        Ok(())
    }

    #[tokio::test]
    async fn a_sign_in_declined_in_the_browser_says_so() -> AppResult<()> {
        use tokio::io::AsyncWriteExt;

        let manager = manager_with(store::MemoryStore::default())?;
        let declined = manager.sign_in("PC", |url| {
            // What the platform's consent page does on „Ablehnen“.
            let param = |name: &str| {
                url.query_pairs().find(|(key, _)| key == name).map(|(_, value)| value.into_owned())
            };
            let redirect = param("redirect_uri").and_then(|uri| Url::parse(&uri).ok());
            let port = redirect.and_then(|uri| uri.port()).unwrap_or_default();
            let state = param("state").unwrap_or_default();
            tokio::spawn(async move {
                let mut stream = tokio::net::TcpStream::connect(("127.0.0.1", port)).await?;
                let head =
                    format!("GET /callback?error=access_denied&state={state} HTTP/1.1\r\n\r\n");
                stream.write_all(head.as_bytes()).await
            });
            Ok(())
        });
        assert!(matches!(declined.await, Err(AppError::SignInDeclined)));
        Ok(())
    }

    #[test]
    fn device_name_is_never_empty() {
        assert!(!device_name().is_empty());
    }
}
