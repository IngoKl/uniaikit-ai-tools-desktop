//! Which UniAiKit instance the app talks to.
//!
//! UniAiKit runs at many institutions (`demo.uniaikit.de` and others). The
//! person picks one at first start; the choice is kept in the app's config
//! folder. A locked build (`UNIAIKIT_PLATFORM_URL`, see `config.rs`) skips all
//! of this.
//!
//! One instance at a time. Switching signs out of the old one and restarts
//! the app, so the HTTP scope, the token and every cache start clean.
//!
//! Before an address is kept, the app asks it for its client configuration
//! (`GET /api/v1/client/config/`, no token needed). Only an address that
//! answers like a UniAiKit instance and allows the desktop app is accepted.

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri_plugin_http::reqwest;
use url::Url;

use crate::auth::AuthManager;
use crate::config::{self, UrlProblem};
use crate::error::{AppError, AppResult};
use crate::http::{self, CLIENT_HEADER};

const PROBE_TIMEOUT: Duration = Duration::from_secs(15);
/// A client configuration is a few hundred bytes; anything far larger is not one.
const MAX_CONFIG_BYTES: usize = 256 * 1024;
/// Longest platform name shown to the person.
const MAX_NAME_CHARS: usize = 120;

pub struct Instance {
    pub url: Url,
    pub locked: bool,
}

/// What the app knows at runtime: the instance (if any) and its sign-in.
pub struct Session {
    pub file: InstanceFile,
    pub instance: Option<Instance>,
    auth: Option<AuthManager>,
}

impl Session {
    pub fn new(file: InstanceFile, instance: Option<Instance>, auth: Option<AuthManager>) -> Self {
        Self { file, instance, auth }
    }

    /// The sign-in of the current instance; an error before one is chosen.
    pub fn auth(&self) -> AppResult<&AuthManager> {
        self.auth.as_ref().ok_or(AppError::NoInstance)
    }

    pub fn is_locked(&self) -> bool {
        self.instance.as_ref().is_some_and(|instance| instance.locked)
    }
}

/// Parses what the person typed, with the app's error codes.
pub fn parse(raw: &str) -> AppResult<Url> {
    config::parse_platform_url(raw).map_err(|problem| match problem {
        UrlProblem::Invalid => AppError::InstanceInvalidUrl,
        UrlProblem::Insecure => AppError::InstanceInsecureUrl,
    })
}

/// The locked instance, else the one the person chose before.
pub fn resolve(locked: Option<Url>, file: &InstanceFile) -> Option<Instance> {
    if let Some(url) = locked {
        return Some(Instance { url, locked: true });
    }
    file.load().map(|url| Instance { url, locked: false })
}

/// `instance.json` in the app's config folder.
pub struct InstanceFile {
    path: PathBuf,
}

#[derive(Serialize, Deserialize)]
struct Stored {
    url: String,
}

impl InstanceFile {
    /// The file in `folder`, the app's config folder.
    pub fn in_folder(folder: &Path) -> Self {
        Self { path: folder.join("instance.json") }
    }

    /// The chosen instance. A missing or broken file means "not chosen yet".
    pub fn load(&self) -> Option<Url> {
        let bytes = std::fs::read(&self.path).ok()?;
        let stored: Stored = serde_json::from_slice(&bytes).ok()?;
        config::parse_platform_url(&stored.url).ok()
    }

    /// Writes to a temporary file first, so a crash never leaves half a file.
    pub fn save(&self, url: &Url) -> AppResult<()> {
        let io = |e: std::io::Error| AppError::Internal(format!("cannot save the instance: {e}"));
        if let Some(dir) = self.path.parent() {
            std::fs::create_dir_all(dir).map_err(io)?;
        }
        let json = serde_json::to_vec_pretty(&Stored { url: config::base_string(url) })
            .map_err(|e| AppError::Internal(e.to_string()))?;
        let temporary = self.path.with_extension("json.tmp");
        std::fs::write(&temporary, json).map_err(io)?;
        std::fs::rename(&temporary, &self.path).map_err(io)
    }
}

/// An instance that answered, as the UI shows it before connecting.
#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Candidate {
    pub url: String,
    pub platform_name: String,
    pub desktop_enabled: bool,
}

/// Asks the address for its client configuration.
///
/// No redirects: the app keeps talking to the address it checked, so an
/// address that only redirects elsewhere is not accepted.
pub async fn probe(url: &Url, client_header: &str) -> AppResult<Candidate> {
    let endpoint =
        config::endpoint(url, "api/v1/client/config/").ok_or(AppError::InstanceInvalidUrl)?;
    let http = http::client(url, PROBE_TIMEOUT)?;
    let unreachable =
        |e: reqwest::Error| AppError::InstanceUnreachable(e.without_url().to_string());
    let mut response = http
        .get(endpoint)
        .header(CLIENT_HEADER, client_header)
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(unreachable)?;
    let status = response.status().as_u16();
    let body =
        http::read_capped(&mut response, MAX_CONFIG_BYTES).await.map_err(|error| match error {
            http::CapError::TooLarge => {
                AppError::InstanceNotUniAiKit("the answer is too large".into())
            }
            http::CapError::Broken => {
                AppError::InstanceUnreachable("the connection broke off".into())
            }
        })?;
    read_config(url, status, &body)
}

/// Judges the answer of [`probe`]. Pure, so it is tested without a server.
pub fn read_config(url: &Url, status: u16, body: &[u8]) -> AppResult<Candidate> {
    let not_uniaikit = |why: &str| AppError::InstanceNotUniAiKit(why.to_owned());
    if body.len() > MAX_CONFIG_BYTES {
        return Err(not_uniaikit("the answer is too large"));
    }
    let json: Option<serde_json::Value> = serde_json::from_slice(body).ok();
    if status == 426 {
        let detail = json.as_ref().and_then(|v| v["detail"].as_str()).unwrap_or_default();
        return Err(AppError::ClientOutdated(detail.to_owned()));
    }
    if !(200..300).contains(&status) {
        return Err(not_uniaikit(&format!("status {status}")));
    }
    let json = json.ok_or_else(|| not_uniaikit("the answer is not JSON"))?;
    if json["success"] != serde_json::Value::Bool(true) {
        return Err(not_uniaikit("no success flag"));
    }
    let name = json["platform_name"]
        .as_str()
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .ok_or_else(|| not_uniaikit("no platform name"))?;
    Ok(Candidate {
        url: config::base_string(url),
        platform_name: name.chars().take(MAX_NAME_CHARS).collect(),
        // The contract: a missing switch counts as off.
        desktop_enabled: json["features"]["desktop_enabled"] == serde_json::Value::Bool(true),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn demo() -> Url {
        parse("demo.uniaikit.de").unwrap_or_else(|_| unreachable!())
    }

    const CONFIG: &str = r#"{"success": true, "platform_name": " UniAiKit Demo ",
        "features": {"desktop_enabled": true, "something_new": true}, "extra": 1}"#;

    fn local(port: u16) -> Url {
        Url::parse(&format!("http://127.0.0.1:{port}")).unwrap_or_else(|_| unreachable!())
    }

    #[tokio::test]
    async fn probe_reads_a_configuration_from_a_server() {
        let port = http::test_server::serve_once(
            "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\nconnection: close",
            vec![CONFIG.as_bytes().to_vec()],
        )
        .await;
        let candidate = probe(&local(port), "desktop/0.0.0 (test; caps=)").await.ok();
        assert_eq!(candidate.map(|c| c.platform_name), Some("UniAiKit Demo".to_owned()));
    }

    #[tokio::test]
    async fn probe_gives_up_on_an_endless_answer() {
        // No content-length and far more than MAX_CONFIG_BYTES: the probe must
        // stop at the cap instead of buffering the stream.
        let chunks = (0..1024).map(|_| vec![b' '; 4096]).collect();
        let port =
            http::test_server::serve_once("HTTP/1.1 200 OK\r\nconnection: close", chunks).await;
        let result = probe(&local(port), "desktop/0.0.0 (test; caps=)").await;
        assert!(
            matches!(result, Err(AppError::InstanceNotUniAiKit(why)) if why.contains("too large"))
        );
    }

    #[tokio::test]
    async fn probe_refuses_an_announced_oversize_answer() {
        let port = http::test_server::serve_once(
            "HTTP/1.1 200 OK\r\ncontent-length: 99999999\r\nconnection: close",
            vec![b"{".to_vec()],
        )
        .await;
        let result = probe(&local(port), "desktop/0.0.0 (test; caps=)").await;
        assert!(matches!(result, Err(AppError::InstanceNotUniAiKit(_))));
    }

    #[test]
    fn accepts_a_uniaikit_configuration() {
        let candidate = read_config(&demo(), 200, CONFIG.as_bytes()).ok();
        assert_eq!(
            candidate,
            Some(Candidate {
                url: "https://demo.uniaikit.de".into(),
                platform_name: "UniAiKit Demo".into(),
                desktop_enabled: true,
            })
        );
    }

    #[test]
    fn treats_a_missing_desktop_switch_as_off() {
        let body = br#"{"success": true, "platform_name": "Kit", "features": {}}"#;
        let candidate = read_config(&demo(), 200, body).ok();
        assert_eq!(candidate.map(|c| c.desktop_enabled), Some(false));
    }

    #[test]
    fn refuses_what_is_not_a_uniaikit_answer() {
        let cases: [(u16, &[u8]); 6] = [
            (404, b"<html>Not found</html>"),
            (302, b""),
            (200, b"<html>Hello</html>"),
            (200, br#"{"platform_name": "Kit"}"#),
            (200, br#"{"success": true}"#),
            (200, br#"{"success": true, "platform_name": "   "}"#),
        ];
        for (status, body) in cases {
            let code = read_config(&demo(), status, body).map_err(|e| e.code());
            assert_eq!(code, Err("instance_not_uniaikit"), "{status}");
        }
    }

    #[test]
    fn passes_on_the_platforms_words_for_an_outdated_app() {
        let body =
            br#"{"success": false, "error": "client_outdated", "detail": "Bitte aktualisieren."}"#;
        match read_config(&demo(), 426, body) {
            Err(AppError::ClientOutdated(detail)) => assert_eq!(detail, "Bitte aktualisieren."),
            other => panic!("expected client_outdated, got {other:?}"),
        }
    }

    #[test]
    fn instance_file_round_trip() {
        let dir = std::env::temp_dir().join(format!("uniaikit-instance-{}", std::process::id()));
        let file = InstanceFile::in_folder(&dir);
        assert!(file.load().is_none());
        assert!(file.save(&demo()).is_ok());
        assert_eq!(
            file.load().map(|u| config::base_string(&u)).as_deref(),
            Some("https://demo.uniaikit.de")
        );
        let _ = std::fs::write(dir.join("instance.json"), b"{broken");
        assert!(file.load().is_none());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_locked_build_wins_over_the_saved_choice() {
        let file = InstanceFile::in_folder(&std::env::temp_dir().join("uniaikit-does-not-exist"));
        let locked = parse("https://kit.example.org").ok();
        let instance = resolve(locked, &file);
        assert!(instance.is_some_and(|i| i.locked && i.url.as_str() == "https://kit.example.org/"));
        assert!(resolve(None, &file).is_none());
    }
}
