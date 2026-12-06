//! Sign-in and tokens (spec: „Sign-in: browser login, one revocable token
//! per device“; contract: „Tokens“).
//!
//! - The refresh token stays here, in Windows Credential Manager.
//! - The web view asks for the access token through a command and keeps it
//!   only in memory.
//! - Refresh is single-flight: the platform has no grace period, so two
//!   refreshes with the same token would revoke the device. Every refresh
//!   goes through `refresh_gate`, and a caller that waited while another
//!   refreshed takes the new token instead of refreshing again.

pub mod loopback;
pub mod oauth;
pub mod pkce;
pub mod store;

use std::sync::Mutex;
use std::time::{Duration, Instant};

use url::Url;

use crate::error::{AppError, AppResult};
use loopback::{Callback, LoopbackListener};
use oauth::{OAuthClient, TokenError, TokenResponse};
use store::RefreshTokenStore;

/// How long the browser sign-in may take.
const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(5 * 60);
/// Treat an access token as expired this long before it really is.
const EXPIRY_SKEW: Duration = Duration::from_secs(30);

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
}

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
        })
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
        Ok(self.store.load()?.is_some())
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
        let Some(refresh_token) = self.store.load()? else {
            self.set_cached(None);
            return Ok(None);
        };
        match self.oauth.refresh(&refresh_token).await {
            Ok(tokens) => self.accept(tokens).map(Some),
            Err(TokenError::GrantRejected(code)) => {
                log::info!("device grant rejected ({code}); signing out locally");
                self.forget()?;
                Ok(None)
            }
            Err(TokenError::Other(error)) => Err(error),
        }
    }

    /// Stores the rotated refresh token first: the old one is already dead.
    fn accept(&self, tokens: TokenResponse) -> AppResult<String> {
        self.store.save(&tokens.refresh_token)?;
        self.set_cached(Some(CachedToken::new(
            tokens.access_token.clone(),
            tokens.expires_in,
            Instant::now(),
        )));
        Ok(tokens.access_token)
    }

    fn forget(&self) -> AppResult<()> {
        self.set_cached(None);
        self.store.delete()
    }

    /// Runs the browser sign-in. `open_browser` opens the given URL in the
    /// system browser.
    pub async fn sign_in(
        &self,
        device_name: &str,
        open_browser: impl FnOnce(&Url) -> AppResult<()>,
    ) -> AppResult<()> {
        let _gate = self
            .sign_in_gate
            .try_lock()
            .map_err(|_| AppError::SignInFailed("a sign-in is already in progress".into()))?;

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
        let (code, returned_state) = match listener.wait(SIGN_IN_TIMEOUT).await? {
            Callback::Code { code, state } => (code, state),
            Callback::Error { error, .. } => return Err(AppError::SignInFailed(error)),
        };
        if returned_state != state {
            return Err(AppError::SignInFailed("state mismatch".into()));
        }

        let tokens = self.oauth.exchange_code(&code, &redirect_uri, &pkce.verifier).await.map_err(
            |error| match error {
                TokenError::GrantRejected(code) => AppError::SignInFailed(code),
                TokenError::Other(error) => error,
            },
        )?;
        let _refresh = self.refresh_gate.lock().await;
        self.accept(tokens).map(|_| ())
    }

    /// Forgets the grant locally, then revokes it on the server (best effort).
    pub async fn sign_out(&self) -> AppResult<()> {
        let _gate = self.refresh_gate.lock().await;
        let refresh_token = self.store.load()?;
        self.forget()?;
        if let Some(token) = refresh_token {
            self.oauth.revoke(&token).await;
        }
        Ok(())
    }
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

    #[test]
    fn device_name_is_never_empty() {
        assert!(!device_name().is_empty());
    }
}
