//! The core's own HTTP to the platform.
//!
//! Every request the core makes itself (the address check, the OAuth
//! endpoints, local-folder answers and downloads) uses a client from
//! [`client`] and carries [`CLIENT_HEADER`]. Requests that need the person's
//! token go through [`Authorized::send`], which refreshes once after a 401
//! (single-flight, in [`AuthManager`]) and tries again.
//!
//! The clients never follow redirects: the core keeps talking to the
//! address it checked, and a bearer token is never carried to another place.
//! Plain `http://` is refused for an `https://` instance.
//!
//! Never log a URL with its query or a body: they can hold codes or tokens
//! (`reqwest::Error::without_url`).

use std::fmt::Display;
use std::time::Duration;

use tauri_plugin_http::reqwest::{self, header, Method, StatusCode};
use url::Url;

use crate::auth::AuthManager;
use crate::error::AppError;

/// The header that names the client on every request (contract „Client identity“).
pub const CLIENT_HEADER: &str = "X-UniAiKit-Client";

/// What this build can do, for `caps=` in [`CLIENT_HEADER`] (contract 1.1.0).
/// Keep in step with `CAPABILITIES` in `src/app/services.tsx`.
pub const CAPABILITIES: &str = "local_folders";

/// The OS part of [`CLIENT_HEADER`].
pub fn os_description() -> String {
    std::env::consts::OS.to_owned()
}

/// The value of [`CLIENT_HEADER`] for this build:
/// `desktop/<version> (<os>; caps=<capabilities>)`.
pub fn client_header(version: &impl Display) -> String {
    format!("desktop/{version} ({}; caps={CAPABILITIES})", os_description())
}

/// A client for requests to the instance at `base`: `timeout` per request,
/// no redirects, `https` only when the instance is on `https`.
pub fn client(base: &Url, timeout: Duration) -> reqwest::Result<reqwest::Client> {
    reqwest::Client::builder()
        .timeout(timeout)
        .https_only(base.scheme() == "https")
        .redirect(reqwest::redirect::Policy::none())
        .build()
}

/// Why an authorised request could not be sent.
#[derive(Debug, thiserror::Error)]
pub enum SendError {
    /// No grant is stored, or the platform rejected it: sign in again.
    #[error("signed out")]
    SignedOut,
    /// The request did not reach the platform.
    #[error("network error")]
    Network(#[source] reqwest::Error),
    /// The token could not be read or refreshed.
    #[error("the token could not be refreshed")]
    Auth(#[source] AppError),
}

impl SendError {
    /// The code the UI and the logs see (an open set, as the platform's).
    pub fn code(&self) -> &'static str {
        match self {
            Self::SignedOut => "signed_out",
            Self::Network(_) => "network_error",
            Self::Auth(error) => error.code(),
        }
    }
}

/// A request body: its content type and bytes.
pub struct Body {
    pub content_type: String,
    pub bytes: Vec<u8>,
}

/// Sends requests with the person's access token.
pub struct Authorized<'a> {
    pub http: &'a reqwest::Client,
    pub auth: &'a AuthManager,
    pub client_header: &'a str,
}

impl Authorized<'_> {
    /// Sends with the access token; after a 401 once more with a fresh one.
    /// Any other status is the caller's to judge.
    pub async fn send(
        &self,
        method: Method,
        url: &Url,
        body: Option<&Body>,
    ) -> Result<reqwest::Response, SendError> {
        let mut token = self.auth.access_token().await.map_err(SendError::Auth)?;
        let mut retried = false;
        loop {
            let bearer = token.ok_or(SendError::SignedOut)?;
            let mut request = self
                .http
                .request(method.clone(), url.clone())
                .bearer_auth(bearer)
                .header(CLIENT_HEADER, self.client_header);
            if let Some(body) = body {
                request = request
                    .header(header::CONTENT_TYPE, &body.content_type)
                    .body(body.bytes.clone());
            }
            let response = request.send().await.map_err(|e| SendError::Network(e.without_url()))?;
            if response.status() != StatusCode::UNAUTHORIZED || retried {
                return Ok(response);
            }
            retried = true;
            token = self.auth.refresh().await.map_err(SendError::Auth)?;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn client_header_names_version_os_and_capabilities() {
        let header = client_header(&"1.2.3");
        assert_eq!(header, format!("desktop/1.2.3 ({}; caps=local_folders)", os_description()));
    }

    #[test]
    fn send_errors_have_stable_codes() {
        assert_eq!(SendError::SignedOut.code(), "signed_out");
        assert_eq!(SendError::Auth(AppError::NoInstance).code(), "no_instance");
    }
}
