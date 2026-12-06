//! The loopback redirect of the browser sign-in (RFC 8252 §7.3).
//!
//! The app listens on `127.0.0.1` on a free port, the browser is sent back
//! to `http://127.0.0.1:{port}/callback?code=…&state=…`, and the listener
//! answers with a short page and stops. Only that one request is read.

use std::time::Duration;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use url::Url;

use crate::error::{AppError, AppResult};

pub const CALLBACK_PATH: &str = "/callback";
const MAX_REQUEST_BYTES: usize = 8 * 1024;

const DONE_PAGE: &str = "<!doctype html><html lang=\"de\"><meta charset=\"utf-8\">\
<title>UniAiKit</title><body style=\"font-family:'Segoe UI',sans-serif;padding:3rem\">\
<h1>Anmeldung abgeschlossen</h1><p>Du kannst dieses Fenster schließen und zur UniAiKit-App zurückkehren.</p>\
</body></html>";

const FAILED_PAGE: &str = "<!doctype html><html lang=\"de\"><meta charset=\"utf-8\">\
<title>UniAiKit</title><body style=\"font-family:'Segoe UI',sans-serif;padding:3rem\">\
<h1>Anmeldung nicht abgeschlossen</h1><p>Bitte kehre zur UniAiKit-App zurück und versuche es erneut.</p>\
</body></html>";

/// What the browser brought back.
#[derive(Debug, PartialEq, Eq)]
pub enum Callback {
    Code { code: String, state: String },
    Error { error: String, state: Option<String> },
}

pub struct LoopbackListener {
    listener: TcpListener,
    redirect_uri: String,
}

impl LoopbackListener {
    /// Binds `127.0.0.1` on a port the OS picks.
    pub async fn bind() -> AppResult<Self> {
        let listener = TcpListener::bind(("127.0.0.1", 0))
            .await
            .map_err(|e| AppError::Internal(format!("cannot open loopback port: {e}")))?;
        let port = listener.local_addr().map_err(|e| AppError::Internal(e.to_string()))?.port();
        Ok(Self { listener, redirect_uri: format!("http://127.0.0.1:{port}{CALLBACK_PATH}") })
    }

    pub fn redirect_uri(&self) -> &str {
        &self.redirect_uri
    }

    /// Waits for the redirect. Requests to other paths (a favicon, a stray
    /// probe) are answered with 404 and ignored.
    pub async fn wait(self, timeout: Duration) -> AppResult<Callback> {
        tokio::time::timeout(timeout, self.accept_callback())
            .await
            .map_err(|_| AppError::SignInTimedOut)?
    }

    async fn accept_callback(self) -> AppResult<Callback> {
        loop {
            let (mut stream, _) = self
                .listener
                .accept()
                .await
                .map_err(|e| AppError::Internal(format!("loopback accept failed: {e}")))?;
            let request = read_request_head(&mut stream).await?;
            match parse_callback(&request) {
                Some(callback) => {
                    let page = match callback {
                        Callback::Code { .. } => DONE_PAGE,
                        Callback::Error { .. } => FAILED_PAGE,
                    };
                    write_response(&mut stream, "200 OK", page).await;
                    return Ok(callback);
                }
                None => write_response(&mut stream, "404 Not Found", "").await,
            }
        }
    }
}

async fn read_request_head(stream: &mut tokio::net::TcpStream) -> AppResult<String> {
    let mut buffer = Vec::with_capacity(1024);
    let mut chunk = [0_u8; 1024];
    while buffer.len() < MAX_REQUEST_BYTES {
        let read = stream
            .read(&mut chunk)
            .await
            .map_err(|e| AppError::Internal(format!("loopback read failed: {e}")))?;
        if read == 0 {
            break;
        }
        buffer.extend_from_slice(&chunk[..read]);
        if buffer.windows(4).any(|w| w == b"\r\n\r\n") {
            break;
        }
    }
    Ok(String::from_utf8_lossy(&buffer).into_owned())
}

async fn write_response(stream: &mut tokio::net::TcpStream, status: &str, body: &str) {
    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\n\
Cache-Control: no-store\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    // The browser may already have gone; the sign-in result does not depend on this.
    let _ = stream.write_all(response.as_bytes()).await;
    let _ = stream.shutdown().await;
}

/// Reads `code`/`state` (or `error`) from a raw `GET /callback?…` request.
pub fn parse_callback(request: &str) -> Option<Callback> {
    let first_line = request.lines().next()?;
    let mut parts = first_line.split_whitespace();
    if parts.next()? != "GET" {
        return None;
    }
    let target = parts.next()?;
    let url = Url::parse(&format!("http://127.0.0.1{target}")).ok()?;
    if url.path() != CALLBACK_PATH {
        return None;
    }
    let param =
        |name: &str| url.query_pairs().find(|(k, _)| k == name).map(|(_, v)| v.into_owned());
    if let Some(error) = param("error") {
        return Some(Callback::Error { error, state: param("state") });
    }
    Some(Callback::Code { code: param("code")?, state: param("state")? })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_a_successful_redirect() {
        let request = "GET /callback?code=abc%2B1&state=xyz HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n";
        assert_eq!(
            parse_callback(request),
            Some(Callback::Code { code: "abc+1".into(), state: "xyz".into() })
        );
    }

    #[test]
    fn parses_an_error_redirect() {
        let request = "GET /callback?error=access_denied&state=xyz HTTP/1.1\r\n\r\n";
        assert_eq!(
            parse_callback(request),
            Some(Callback::Error { error: "access_denied".into(), state: Some("xyz".into()) })
        );
    }

    #[test]
    fn ignores_other_paths_and_methods() {
        assert_eq!(parse_callback("GET /favicon.ico HTTP/1.1\r\n\r\n"), None);
        assert_eq!(parse_callback("POST /callback?code=a&state=b HTTP/1.1\r\n\r\n"), None);
        assert_eq!(parse_callback("GET /callback?code=a HTTP/1.1\r\n\r\n"), None);
        assert_eq!(parse_callback(""), None);
    }

    #[tokio::test]
    async fn receives_the_redirect_over_tcp() {
        let listener = LoopbackListener::bind().await.unwrap_or_else(|_| unreachable!());
        let uri = listener.redirect_uri().to_owned();
        assert!(uri.starts_with("http://127.0.0.1:") && uri.ends_with(CALLBACK_PATH));
        let address = uri.trim_start_matches("http://").trim_end_matches(CALLBACK_PATH).to_owned();

        let client = tokio::spawn(async move {
            let mut probe =
                tokio::net::TcpStream::connect(&address).await.unwrap_or_else(|_| unreachable!());
            probe.write_all(b"GET /favicon.ico HTTP/1.1\r\n\r\n").await.unwrap_or_default();
            let mut sink = Vec::new();
            let _ = probe.read_to_end(&mut sink).await;

            let mut stream =
                tokio::net::TcpStream::connect(&address).await.unwrap_or_else(|_| unreachable!());
            stream
                .write_all(b"GET /callback?code=c1&state=s1 HTTP/1.1\r\n\r\n")
                .await
                .unwrap_or_default();
            let mut response = String::new();
            let _ = stream.read_to_string(&mut response).await;
            response
        });

        let callback = listener.wait(Duration::from_secs(5)).await;
        assert_eq!(callback.ok(), Some(Callback::Code { code: "c1".into(), state: "s1".into() }));
        let response = client.await.unwrap_or_default();
        assert!(response.starts_with("HTTP/1.1 200 OK"));
        assert!(response.contains("Anmeldung abgeschlossen"));
    }

    #[tokio::test]
    async fn times_out() {
        let listener = LoopbackListener::bind().await.unwrap_or_else(|_| unreachable!());
        let result = listener.wait(Duration::from_millis(20)).await;
        assert!(matches!(result, Err(AppError::SignInTimedOut)));
    }
}
