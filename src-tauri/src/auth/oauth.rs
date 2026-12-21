//! HTTP calls to the platform's OAuth endpoints (django-oauth-toolkit).
//!
//! Contract: `/oauth/authorize`, `/oauth/token`, `/oauth/revoke`. Errors on
//! these endpoints use the OAuth shape `{error, error_description}`, not the
//! platform envelope.

use std::time::Duration;

use serde::Deserialize;
use tauri_plugin_http::reqwest;
use url::Url;

use crate::config::{self, OAUTH_CLIENT_ID, OAUTH_SCOPE};
use crate::error::{AppError, AppResult};
use crate::http::{self, CLIENT_HEADER};

const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
/// A token response or an OAuth error is a few hundred bytes.
const MAX_RESPONSE_BYTES: usize = 64 * 1024;

#[derive(Debug, Clone, Deserialize)]
pub struct TokenResponse {
    pub access_token: String,
    pub expires_in: u64,
    pub refresh_token: String,
}

/// Why a token request failed, as far as the caller needs to know.
#[derive(Debug)]
pub enum TokenError {
    /// The grant is gone (revoked, reused, password changed): sign in again.
    GrantRejected(String),
    /// Anything a later retry could fix.
    Other(AppError),
}

impl From<AppError> for TokenError {
    fn from(error: AppError) -> Self {
        Self::Other(error)
    }
}

#[derive(Deserialize)]
struct OAuthErrorBody {
    error: String,
}

/// Builds the URL the browser opens for sign-in.
pub fn authorize_url(
    platform: &Url,
    redirect_uri: &str,
    challenge: &str,
    state: &str,
    device_name: &str,
) -> AppResult<Url> {
    let mut url = config::endpoint(platform, "oauth/authorize")
        .ok_or_else(|| AppError::Internal("cannot build the authorize URL".into()))?;
    url.query_pairs_mut()
        .append_pair("response_type", "code")
        .append_pair("client_id", OAUTH_CLIENT_ID)
        .append_pair("redirect_uri", redirect_uri)
        .append_pair("code_challenge", challenge)
        .append_pair("code_challenge_method", "S256")
        .append_pair("state", state)
        .append_pair("scope", OAUTH_SCOPE)
        .append_pair("device_name", device_name);
    Ok(url)
}

pub struct OAuthClient {
    http: reqwest::Client,
    platform: Url,
    client_header: String,
}

impl OAuthClient {
    pub fn new(platform: Url, client_header: String) -> AppResult<Self> {
        let http = http::client(&platform, REQUEST_TIMEOUT)?;
        Ok(Self { http, platform, client_header })
    }

    fn endpoint(&self, path: &str) -> AppResult<Url> {
        config::endpoint(&self.platform, path)
            .ok_or_else(|| AppError::Internal(format!("cannot build the URL for {path}")))
    }

    pub async fn exchange_code(
        &self,
        code: &str,
        redirect_uri: &str,
        verifier: &str,
    ) -> Result<TokenResponse, TokenError> {
        self.token_request(&[
            ("grant_type", "authorization_code"),
            ("code", code),
            ("redirect_uri", redirect_uri),
            ("client_id", OAUTH_CLIENT_ID),
            ("code_verifier", verifier),
        ])
        .await
    }

    pub async fn refresh(&self, refresh_token: &str) -> Result<TokenResponse, TokenError> {
        self.token_request(&[
            ("grant_type", "refresh_token"),
            ("refresh_token", refresh_token),
            ("client_id", OAUTH_CLIENT_ID),
        ])
        .await
    }

    /// Best effort (RFC 7009 always answers 200); errors are only logged.
    pub async fn revoke(&self, refresh_token: &str) {
        let Ok(url) = self.endpoint("/oauth/revoke") else { return };
        let result = self
            .http
            .post(url)
            .header(CLIENT_HEADER, &self.client_header)
            .form(&[
                ("token", refresh_token),
                ("token_type_hint", "refresh_token"),
                ("client_id", OAUTH_CLIENT_ID),
            ])
            .send()
            .await;
        if let Err(error) = result {
            log::warn!("revoking the device grant failed: {}", error.without_url());
        }
    }

    async fn token_request(&self, form: &[(&str, &str)]) -> Result<TokenResponse, TokenError> {
        let mut response = self
            .http
            .post(self.endpoint("/oauth/token")?)
            .header(CLIENT_HEADER, &self.client_header)
            .form(form)
            .send()
            .await
            .map_err(AppError::from)?;
        let status = response.status();
        if status.is_success() {
            let body =
                http::read_capped(&mut response, MAX_RESPONSE_BYTES).await.map_err(|error| {
                    match error {
                        http::CapError::TooLarge => AppError::InvalidResponse(
                            "the token endpoint's answer is too large".into(),
                        ),
                        http::CapError::Broken => {
                            AppError::Network("the connection broke off".into())
                        }
                    }
                })?;
            return serde_json::from_slice::<TokenResponse>(&body)
                .map_err(|e| TokenError::Other(AppError::InvalidResponse(e.to_string())));
        }
        if status == reqwest::StatusCode::BAD_REQUEST || status == reqwest::StatusCode::UNAUTHORIZED
        {
            let body =
                http::read_limited(&mut response, MAX_RESPONSE_BYTES).await.unwrap_or_default();
            let code = serde_json::from_slice::<OAuthErrorBody>(&body)
                .map_or_else(|_| "invalid_response".to_owned(), |body| body.error);
            return Err(classify_oauth_error(&code));
        }
        Err(TokenError::Other(AppError::InvalidResponse(format!(
            "token endpoint answered {status}"
        ))))
    }
}

/// `invalid_grant`, `invalid_client` and `unauthorized_client` mean the grant
/// cannot be used again; anything else may be temporary.
pub fn classify_oauth_error(code: &str) -> TokenError {
    match code {
        "invalid_grant" | "invalid_client" | "unauthorized_client" | "access_denied" => {
            TokenError::GrantRejected(code.to_owned())
        }
        other => TokenError::Other(AppError::InvalidResponse(format!("oauth error {other}"))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_the_authorize_url() {
        let platform = Url::parse("https://kit.example.org").unwrap_or_else(|_| unreachable!());
        let url =
            authorize_url(&platform, "http://127.0.0.1:5000/callback", "chal", "st", "LAPTOP 1")
                .unwrap_or_else(|_| unreachable!());
        let pairs: Vec<(String, String)> = url.query_pairs().into_owned().collect();
        assert_eq!(url.path(), "/oauth/authorize");
        assert!(pairs.contains(&("client_id".into(), "uniaikit-desktop".into())));
        assert!(pairs.contains(&("code_challenge_method".into(), "S256".into())));
        assert!(pairs.contains(&("redirect_uri".into(), "http://127.0.0.1:5000/callback".into())));
        assert!(pairs.contains(&("scope".into(), "desktop".into())));
        assert!(pairs.contains(&("device_name".into(), "LAPTOP 1".into())));
    }

    fn client_for(port: u16) -> OAuthClient {
        let platform =
            Url::parse(&format!("http://127.0.0.1:{port}")).unwrap_or_else(|_| unreachable!());
        OAuthClient::new(platform, "desktop/0.0.0 (test; caps=)".into())
            .unwrap_or_else(|_| unreachable!())
    }

    #[tokio::test]
    async fn reads_a_token_response() {
        let body = br#"{"access_token":"a","expires_in":900,"refresh_token":"r"}"#.to_vec();
        let port = http::test_server::serve_once(
            "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\nconnection: close",
            vec![body],
        )
        .await;
        let token = client_for(port).refresh("old").await.ok();
        assert_eq!(token.map(|t| t.refresh_token), Some("r".to_owned()));
    }

    #[tokio::test]
    async fn gives_up_on_an_endless_token_response() {
        let chunks = (0..1024).map(|_| vec![b' '; 4096]).collect();
        let port =
            http::test_server::serve_once("HTTP/1.1 200 OK\r\nconnection: close", chunks).await;
        let result = client_for(port).refresh("old").await;
        assert!(matches!(result, Err(TokenError::Other(AppError::InvalidResponse(_)))));
    }

    #[tokio::test]
    async fn an_oversize_error_body_counts_as_an_unknown_error() {
        let chunks = (0..1024).map(|_| vec![b' '; 4096]).collect();
        let port =
            http::test_server::serve_once("HTTP/1.1 400 Bad Request\r\nconnection: close", chunks)
                .await;
        let result = client_for(port).refresh("old").await;
        assert!(matches!(result, Err(TokenError::Other(_))));
    }

    #[test]
    fn classifies_oauth_errors() {
        assert!(matches!(classify_oauth_error("invalid_grant"), TokenError::GrantRejected(_)));
        assert!(matches!(classify_oauth_error("invalid_client"), TokenError::GrantRejected(_)));
        assert!(matches!(classify_oauth_error("server_error"), TokenError::Other(_)));
        assert!(matches!(classify_oauth_error("something_new"), TokenError::Other(_)));
    }
}
