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
//!
//! Request bodies the core posts as `multipart/form-data` (tool results,
//! dictation runs) are built with [`Form`]; small answers are read with
//! [`read_limited`].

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

/// A `multipart/form-data` body, built by hand: the HTTP plugin's reqwest
/// has no multipart feature enabled. Field names are always ours (no
/// quoting needed); a file name may come from a person's folder and is
/// cleaned (`"`, `\`, CR and LF become `_`).
pub struct Form {
    boundary: String,
    bytes: Vec<u8>,
}

impl Default for Form {
    fn default() -> Self {
        Self { boundary: format!("uniaikit-{:032x}", rand::random::<u128>()), bytes: Vec::new() }
    }
}

impl Form {
    fn part(&mut self, disposition: &str, content_type: Option<&str>, value: &[u8]) {
        let head =
            format!("--{}\r\nContent-Disposition: form-data; {disposition}\r\n", self.boundary);
        self.bytes.extend_from_slice(head.as_bytes());
        if let Some(content_type) = content_type {
            self.bytes.extend_from_slice(format!("Content-Type: {content_type}\r\n").as_bytes());
        }
        self.bytes.extend_from_slice(b"\r\n");
        self.bytes.extend_from_slice(value);
        self.bytes.extend_from_slice(b"\r\n");
    }

    /// A plain field.
    #[must_use]
    pub fn text(mut self, name: &str, value: &str) -> Self {
        self.part(&format!("name=\"{name}\""), None, value.as_bytes());
        self
    }

    /// A JSON field (the contract encodes such fields as `application/json`).
    #[must_use]
    pub fn json(mut self, name: &str, value: &serde_json::Value) -> Self {
        let bytes = serde_json::to_vec(value).unwrap_or_else(|_| b"{}".to_vec());
        self.part(&format!("name=\"{name}\""), Some("application/json"), &bytes);
        self
    }

    /// A file field.
    #[must_use]
    pub fn file(mut self, name: &str, filename: &str, content_type: &str, bytes: &[u8]) -> Self {
        let filename: String = filename
            .chars()
            .map(|c| if matches!(c, '"' | '\\' | '\r' | '\n') { '_' } else { c })
            .collect();
        self.part(&format!("name=\"{name}\"; filename=\"{filename}\""), Some(content_type), bytes);
        self
    }

    /// The closing boundary; the body with its content type.
    pub fn finish(mut self) -> Body {
        self.bytes.extend_from_slice(format!("--{}--\r\n", self.boundary).as_bytes());
        Body {
            content_type: format!("multipart/form-data; boundary={}", self.boundary),
            bytes: self.bytes,
        }
    }
}

/// Reads a response body of at most `max` bytes, chunk by chunk; `None`
/// when it is larger or the connection breaks off.
pub async fn read_limited(response: &mut reqwest::Response, max: usize) -> Option<Vec<u8>> {
    if response.content_length().is_some_and(|len| len > max as u64) {
        return None;
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        if bytes.len() + chunk.len() > max {
            return None;
        }
        bytes.extend_from_slice(&chunk);
    }
    Some(bytes)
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
    fn the_form_builds_multipart_parts() {
        let body = Form::default()
            .text("tool_id", "t1")
            .json("fields", &serde_json::json!({"a": 1}))
            .file("file", "a\"b\r\n.pdf", "application/pdf", &[0, 1])
            .finish();
        let boundary = body.content_type.trim_start_matches("multipart/form-data; boundary=");
        assert!(boundary.starts_with("uniaikit-"));
        let text = String::from_utf8_lossy(&body.bytes);
        assert!(text.starts_with(&format!("--{boundary}\r\n")));
        assert!(text.contains("Content-Disposition: form-data; name=\"tool_id\"\r\n\r\nt1\r\n"));
        assert!(
            text.contains("name=\"fields\"\r\nContent-Type: application/json\r\n\r\n{\"a\":1}\r\n")
        );
        assert!(text.contains(
            "name=\"file\"; filename=\"a_b__.pdf\"\r\nContent-Type: application/pdf\r\n\r\n"
        ));
        assert!(text.ends_with(&format!("--{boundary}--\r\n")));
    }

    #[test]
    fn send_errors_have_stable_codes() {
        assert_eq!(SendError::SignedOut.code(), "signed_out");
        assert_eq!(SendError::Auth(AppError::NoInstance).code(), "no_instance");
    }
}
