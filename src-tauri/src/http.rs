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
//! Plain `http://` is refused for an `https://` instance. A certificate is
//! trusted when it leads to a Mozilla root or to one in Windows' certificate
//! store, where an institution keeps its own (`Cargo.toml`).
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

/// The contract's `Idempotency-Key` ([`Authorized::send_keyed`]).
const IDEMPOTENCY_HEADER: &str = "Idempotency-Key";

/// A fresh `Idempotency-Key`: a random UUID.
pub fn idempotency_key() -> String {
    uuid::Builder::from_random_bytes(rand::random()).into_uuid().to_string()
}

/// What this build can do, for `caps=` in [`CLIENT_HEADER`].
/// Keep in step with `CAPABILITIES` in `src/app/services.tsx`.
pub const CAPABILITIES: &str = "local_folders,computer_use";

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

/// Why an authorized request could not be sent.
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

/// Why [`read_capped`] gave up.
#[derive(Debug, PartialEq, Eq)]
pub enum CapError {
    /// The body is larger than the cap (announced or streamed).
    TooLarge,
    /// The connection broke off before the body ended.
    Broken,
}

/// Reads a response body of at most `max` bytes, chunk by chunk, and stops
/// reading as soon as the cap is passed: a server that streams without end
/// costs at most `max` bytes of memory, not the whole stream.
pub async fn read_capped(
    response: &mut reqwest::Response,
    max: usize,
) -> Result<Vec<u8>, CapError> {
    if response.content_length().is_some_and(|len| len > max as u64) {
        return Err(CapError::TooLarge);
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| CapError::Broken)? {
        if bytes.len() + chunk.len() > max {
            return Err(CapError::TooLarge);
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

/// [`read_capped`] for callers that treat both failures alike: `None` when
/// the body is larger or the connection breaks off.
pub async fn read_limited(response: &mut reqwest::Response, max: usize) -> Option<Vec<u8>> {
    read_capped(response, max).await.ok()
}

/// A one-connection HTTP server on the loopback interface, for tests.
#[cfg(test)]
pub mod test_server {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    /// Answers the first request with `head` (status line and headers, no
    /// blank line), then a blank line, then `chunks` one after the other.
    /// Returns the port. Stops writing when the client hangs up.
    pub async fn serve_once(head: &'static str, chunks: Vec<Vec<u8>>) -> u16 {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap_or_else(|_| unreachable!());
        let port = listener.local_addr().unwrap_or_else(|_| unreachable!()).port();
        tokio::spawn(async move {
            let Ok((mut socket, _)) = listener.accept().await else { return };
            let mut request = Vec::new();
            let mut buffer = [0_u8; 1024];
            while !request.windows(4).any(|window| window == b"\r\n\r\n") {
                match socket.read(&mut buffer).await {
                    Ok(0) | Err(_) => return,
                    Ok(read) => request.extend_from_slice(&buffer[..read]),
                }
            }
            if socket.write_all(format!("{head}\r\n\r\n").as_bytes()).await.is_err() {
                return;
            }
            for chunk in chunks {
                if socket.write_all(&chunk).await.is_err() {
                    return;
                }
            }
            let _ = socket.shutdown().await;
        });
        port
    }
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
        self.send_keyed(method, url, body, None).await
    }

    /// [`Self::send`] with an `Idempotency-Key`: sent again with the same
    /// key, the platform gives its first answer instead of working twice.
    pub async fn send_keyed(
        &self,
        method: Method,
        url: &Url,
        body: Option<&Body>,
        key: Option<&str>,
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
            if let Some(key) = key {
                request = request.header(IDEMPOTENCY_HEADER, key);
            }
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
        assert_eq!(
            header,
            format!("desktop/1.2.3 ({}; caps=local_folders,computer_use)", os_description())
        );
    }

    /// Compiles only while both root stores are linked in: losing Windows'
    /// would cut off an instance behind an institution's own CA.
    #[test]
    fn trusts_the_windows_store_beside_the_mozilla_roots() {
        let both = reqwest::Client::builder()
            .tls_built_in_native_certs(true)
            .tls_built_in_webpki_certs(true)
            .build();
        assert!(both.is_ok());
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

    async fn get(port: u16) -> reqwest::Response {
        let url =
            Url::parse(&format!("http://127.0.0.1:{port}/")).unwrap_or_else(|_| unreachable!());
        let client = client(&url, Duration::from_secs(10)).unwrap_or_else(|_| unreachable!());
        client.get(url).send().await.unwrap_or_else(|_| unreachable!())
    }

    #[tokio::test]
    async fn read_capped_returns_a_body_within_the_cap() {
        let port = test_server::serve_once(
            "HTTP/1.1 200 OK\r\nconnection: close",
            vec![b"hello ".to_vec(), b"world".to_vec()],
        )
        .await;
        let mut response = get(port).await;
        assert_eq!(read_capped(&mut response, 11).await, Ok(b"hello world".to_vec()));
    }

    #[tokio::test]
    async fn read_capped_refuses_a_body_announced_as_too_large() {
        let port = test_server::serve_once(
            "HTTP/1.1 200 OK\r\ncontent-length: 1000000\r\nconnection: close",
            vec![vec![b'a'; 100]],
        )
        .await;
        let mut response = get(port).await;
        assert_eq!(read_capped(&mut response, 1024).await, Err(CapError::TooLarge));
    }

    #[tokio::test]
    async fn read_capped_stops_a_stream_without_a_length() {
        // No content-length: the body only ends when the server hangs up. The
        // server offers far more than the cap; the read gives up at the cap.
        let chunks = (0..2048).map(|_| vec![b'a'; 1024]).collect();
        let port = test_server::serve_once("HTTP/1.1 200 OK\r\nconnection: close", chunks).await;
        let mut response = get(port).await;
        assert_eq!(read_capped(&mut response, 4096).await, Err(CapError::TooLarge));
        assert_eq!(read_limited(&mut response, 4096).await, None);
    }

    #[tokio::test]
    async fn read_capped_reports_a_connection_that_breaks_off() {
        let port = test_server::serve_once(
            "HTTP/1.1 200 OK\r\ncontent-length: 100\r\nconnection: close",
            vec![b"short".to_vec()],
        )
        .await;
        let mut response = get(port).await;
        assert_eq!(read_capped(&mut response, 1024).await, Err(CapError::Broken));
    }

    #[test]
    fn send_errors_have_stable_codes() {
        assert_eq!(SendError::SignedOut.code(), "signed_out");
        assert_eq!(SendError::Auth(AppError::NoInstance).code(), "no_instance");
    }
}
