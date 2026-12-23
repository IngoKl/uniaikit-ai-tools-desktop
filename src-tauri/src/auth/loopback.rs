//! The loopback redirect of the browser sign-in (RFC 8252 §7.3).
//!
//! The app listens on `127.0.0.1` on a free port, the browser is sent back
//! to `http://127.0.0.1:{port}/callback?code=…&state=…`, and the listener
//! answers with a short page and stops.
//!
//! Every program on this PC can reach the port: a browser's spare
//! connection, a virus scanner, somebody's script. So each connection is
//! served on its own, one that stays silent or breaks off is dropped, and
//! only a redirect with this sign-in's `state` ends the wait.

use std::time::Duration;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::task::JoinSet;
use url::Url;

use crate::error::{AppError, AppResult};

pub const CALLBACK_PATH: &str = "/callback";
const MAX_REQUEST_BYTES: usize = 8 * 1024;
/// How long a connection may take to send its request; a browser sends the
/// redirect at once.
const READ_TIMEOUT: Duration = Duration::from_secs(5);
/// The pause after a connection that broke off before it was accepted.
const ACCEPT_RETRY_PAUSE: Duration = Duration::from_millis(50);

/// The page the browser shows after the redirect. Nobody is signed in yet, so
/// the browser's own language decides, not the account's.
fn page(done: bool, english: bool) -> String {
    let (lang, title, text) = match (done, english) {
        (true, false) => (
            "de",
            "Anmeldung abgeschlossen",
            "Du kannst dieses Fenster schließen und zur UniAiKit-App zurückkehren.",
        ),
        (true, true) => {
            ("en", "Sign-In Complete", "You can close this window and go back to the UniAiKit app.")
        }
        (false, false) => (
            "de",
            "Anmeldung nicht abgeschlossen",
            "Bitte kehre zur UniAiKit-App zurück und versuche es erneut.",
        ),
        (false, true) => {
            ("en", "Sign-In Not Complete", "Please go back to the UniAiKit app and try again.")
        }
    };
    format!(
        "<!doctype html><html lang=\"{lang}\"><meta charset=\"utf-8\"><title>UniAiKit</title>\
<body style=\"font-family:'Segoe UI',sans-serif;padding:3rem\"><h1>{title}</h1><p>{text}</p></body></html>"
    )
}

/// Whether the browser asks for English before German (`Accept-Language`,
/// which browsers send in order of preference). German without either.
fn prefers_english(request: &str) -> bool {
    request
        .lines()
        .skip(1)
        .filter_map(|line| line.split_once(':'))
        .find(|(name, _)| name.eq_ignore_ascii_case("accept-language"))
        .and_then(|(_, value)| {
            value.split(',').find_map(|tag| {
                let tag = tag.split(';').next()?.trim().to_ascii_lowercase();
                match tag.split('-').next()? {
                    "en" => Some(true),
                    "de" => Some(false),
                    _ => None,
                }
            })
        })
        .unwrap_or(false)
}

/// What the browser brought back for this sign-in.
#[derive(Debug, PartialEq, Eq)]
pub enum Callback {
    /// The authorization code.
    Code(String),
    /// The OAuth error code, e.g. `access_denied`.
    Error(String),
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

    /// Waits for the redirect that carries `state`. Every other request (a
    /// favicon, a stray probe, another `state`) is answered with 404.
    pub async fn wait(self, state: &str, timeout: Duration) -> AppResult<Callback> {
        tokio::time::timeout(timeout, self.accept_callback(state))
            .await
            .map_err(|_| AppError::SignInTimedOut)
    }

    async fn accept_callback(self, state: &str) -> Callback {
        let mut connections = JoinSet::new();
        loop {
            tokio::select! {
                accepted = self.listener.accept() => match accepted {
                    Ok((stream, _)) => {
                        connections.spawn(serve(stream, state.to_owned()));
                    }
                    Err(error) => {
                        log::info!("loopback accept failed: {error}");
                        tokio::time::sleep(ACCEPT_RETRY_PAUSE).await;
                    }
                },
                Some(served) = connections.join_next() => {
                    if let Ok(Some(callback)) = served {
                        return callback;
                    }
                }
            }
        }
    }
}

/// Answers one connection; the callback if it brought the redirect.
async fn serve(mut stream: TcpStream, state: String) -> Option<Callback> {
    let head = tokio::time::timeout(READ_TIMEOUT, read_request_head(&mut stream)).await;
    let head = head.ok()?.ok()?;
    let callback = parse_callback(&head, &state);
    let english = prefers_english(&head);
    let (status, body) = match callback {
        Some(Callback::Code(_)) => ("200 OK", page(true, english)),
        Some(Callback::Error(_)) => ("200 OK", page(false, english)),
        None => ("404 Not Found", String::new()),
    };
    write_response(&mut stream, status, &body).await;
    callback
}

async fn read_request_head(stream: &mut TcpStream) -> std::io::Result<String> {
    let mut buffer = Vec::with_capacity(1024);
    let mut chunk = [0_u8; 1024];
    while buffer.len() < MAX_REQUEST_BYTES {
        let read = stream.read(&mut chunk).await?;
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

async fn write_response(stream: &mut TcpStream, status: &str, body: &str) {
    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\n\
Cache-Control: no-store\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    // The browser may already have gone; the sign-in result does not depend on this.
    let _ = stream.write_all(response.as_bytes()).await;
    let _ = stream.shutdown().await;
}

/// Reads `code` (or `error`) from a raw `GET /callback?…` request that
/// carries `state`; the platform echoes it with both (RFC 6749 §4.1.2).
fn parse_callback(request: &str, state: &str) -> Option<Callback> {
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
    if param("state")? != state {
        return None;
    }
    param("error").map(Callback::Error).or_else(|| param("code").map(Callback::Code))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_a_successful_redirect() {
        let request = "GET /callback?code=abc%2B1&state=xyz HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n";
        assert_eq!(parse_callback(request, "xyz"), Some(Callback::Code("abc+1".into())));
    }

    #[test]
    fn parses_an_error_redirect() {
        let request = "GET /callback?error=access_denied&state=xyz HTTP/1.1\r\n\r\n";
        assert_eq!(parse_callback(request, "xyz"), Some(Callback::Error("access_denied".into())));
    }

    #[test]
    fn ignores_what_is_not_this_sign_ins_redirect() {
        for request in [
            "GET /favicon.ico HTTP/1.1\r\n\r\n",
            "POST /callback?code=a&state=xyz HTTP/1.1\r\n\r\n",
            "GET /callback?state=xyz HTTP/1.1\r\n\r\n",
            "GET /callback?code=a HTTP/1.1\r\n\r\n",
            "GET /callback?code=a&state=other HTTP/1.1\r\n\r\n",
            "GET /callback?error=access_denied HTTP/1.1\r\n\r\n",
            "GET /callback?error=access_denied&state=other HTTP/1.1\r\n\r\n",
            "",
        ] {
            assert_eq!(parse_callback(request, "xyz"), None, "{request}");
        }
    }

    /// A bound listener and its address.
    #[test]
    fn the_page_follows_the_browsers_language() {
        let asks = |value: &str| {
            prefers_english(&format!("GET / HTTP/1.1\r\nAccept-Language: {value}\r\n\r\n"))
        };
        assert!(asks("en-US,en;q=0.9,de;q=0.8"));
        assert!(asks("fr-FR,fr;q=0.9,en;q=0.8"));
        assert!(!asks("de-DE,de;q=0.9,en;q=0.8"));
        assert!(!asks("fr"));
        assert!(!prefers_english("GET / HTTP/1.1\r\n\r\n"));

        assert!(page(true, true).contains("lang=\"en\"") && page(true, true).contains("Complete"));
        assert!(page(false, true).contains("Not Complete"));
        assert!(page(true, false).contains("Anmeldung abgeschlossen"));
        assert!(page(false, false).contains("Anmeldung nicht abgeschlossen"));
    }

    async fn listening() -> (LoopbackListener, String) {
        let listener = LoopbackListener::bind().await.unwrap_or_else(|_| unreachable!());
        let uri = listener.redirect_uri().to_owned();
        assert!(uri.starts_with("http://127.0.0.1:") && uri.ends_with(CALLBACK_PATH));
        let address = uri.trim_start_matches("http://").trim_end_matches(CALLBACK_PATH).to_owned();
        (listener, address)
    }

    async fn connect(address: &str) -> TcpStream {
        TcpStream::connect(address).await.unwrap_or_else(|_| unreachable!())
    }

    /// Sends one request as a browser does and returns the whole answer.
    async fn get(address: &str, target: &str) -> String {
        let mut stream = connect(address).await;
        let request = format!("GET {target} HTTP/1.1\r\n\r\n");
        stream.write_all(request.as_bytes()).await.unwrap_or_default();
        let mut response = String::new();
        let _ = stream.read_to_string(&mut response).await;
        response
    }

    #[tokio::test]
    async fn receives_the_redirect_over_tcp() {
        let (listener, address) = listening().await;
        let client = tokio::spawn(async move {
            let stray = get(&address, "/favicon.ico").await;
            (stray, get(&address, "/callback?code=c1&state=s1").await)
        });

        let callback = listener.wait("s1", Duration::from_secs(5)).await;
        assert_eq!(callback.ok(), Some(Callback::Code("c1".into())));
        let (stray, response) = client.await.unwrap_or_default();
        assert!(stray.starts_with("HTTP/1.1 404"));
        assert!(response.starts_with("HTTP/1.1 200 OK"));
        assert!(response.contains("Anmeldung abgeschlossen"));
    }

    #[tokio::test]
    async fn a_silent_connection_does_not_hold_up_the_redirect() {
        let (listener, address) = listening().await;
        // Open for the whole wait, like a browser's spare connection.
        let _silent = connect(&address).await;
        let client = tokio::spawn(async move { get(&address, "/callback?code=c1&state=s1").await });

        let callback = listener.wait("s1", READ_TIMEOUT / 2).await;
        assert_eq!(callback.ok(), Some(Callback::Code("c1".into())));
        assert!(client.await.unwrap_or_default().starts_with("HTTP/1.1 200 OK"));
    }

    #[tokio::test]
    async fn a_connection_that_is_reset_does_not_end_the_wait() {
        let (listener, address) = listening().await;
        let client = tokio::spawn(async move {
            let scanner = connect(&address).await;
            // Closed like this it sends a reset instead of a clean end.
            scanner.set_zero_linger().unwrap_or_default();
            drop(scanner);
            tokio::time::sleep(Duration::from_millis(50)).await;
            get(&address, "/callback?code=c1&state=s1").await
        });

        let callback = listener.wait("s1", Duration::from_secs(5)).await;
        assert_eq!(callback.ok(), Some(Callback::Code("c1".into())));
        assert!(client.await.unwrap_or_default().starts_with("HTTP/1.1 200 OK"));
    }

    #[tokio::test]
    async fn another_state_cannot_end_the_sign_in() {
        let (listener, address) = listening().await;
        let client = tokio::spawn(async move {
            let foreign = get(&address, "/callback?error=access_denied&state=other").await;
            (foreign, get(&address, "/callback?code=c1&state=s1").await)
        });

        let callback = listener.wait("s1", Duration::from_secs(5)).await;
        assert_eq!(callback.ok(), Some(Callback::Code("c1".into())));
        let (foreign, response) = client.await.unwrap_or_default();
        assert!(foreign.starts_with("HTTP/1.1 404"));
        assert!(response.starts_with("HTTP/1.1 200 OK"));
    }

    #[tokio::test]
    async fn times_out() {
        let (listener, _) = listening().await;
        let result = listener.wait("s1", Duration::from_millis(20)).await;
        assert!(matches!(result, Err(AppError::SignInTimedOut)));
    }
}
