//! Build-time configuration and the rules for platform addresses.
//!
//! The person picks the UniAiKit instance at first start (see `instance.rs`).
//! A build can be locked to one instance instead: set `UNIAIKIT_PLATFORM_URL`
//! at compile time, and the app neither asks nor lets anyone switch. That is
//! for institutions that hand out their own build.

use url::Url;

/// The OAuth client id; every instance registers it (platform migration
/// `rest_api/0005_desktop_application`).
pub const OAUTH_CLIENT_ID: &str = "uniaikit-desktop";

/// The single scope the platform grants desktop tokens.
pub const OAUTH_SCOPE: &str = "desktop";

/// Name of the entries in Windows Credential Manager.
pub const CREDENTIAL_SERVICE: &str = "UniAiKit Desktop";

/// The instance a locked build talks to, if it is one.
pub fn locked_platform_url() -> Option<Url> {
    let raw = option_env!("UNIAIKIT_PLATFORM_URL")?;
    let url = parse_platform_url(raw).ok();
    // A malformed build-time value is a packaging bug; fail loudly in dev.
    debug_assert!(url.is_some(), "UNIAIKIT_PLATFORM_URL is not a valid platform URL: {raw}");
    url
}

/// Why an address cannot be a platform address.
#[derive(Debug, PartialEq, Eq)]
pub enum UrlProblem {
    /// Not a web address at all.
    Invalid,
    /// Plain `http://` to a host that is not this computer.
    Insecure,
}

/// Turns what a person typed into a platform base URL.
///
/// - `demo.uniaikit.de` means `https://demo.uniaikit.de`.
/// - `https://` anywhere; `http://` only for this computer (development).
/// - No user name or password in the address; query and fragment dropped;
///   a path stays (an instance may live under one), without trailing slash.
pub fn parse_platform_url(raw: &str) -> Result<Url, UrlProblem> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.chars().any(char::is_whitespace) {
        return Err(UrlProblem::Invalid);
    }
    let with_scheme =
        if trimmed.contains("://") { trimmed.to_owned() } else { format!("https://{trimmed}") };
    let mut url = Url::parse(with_scheme.trim_end_matches('/')).map_err(|_| UrlProblem::Invalid)?;
    let host = url.host_str().ok_or(UrlProblem::Invalid)?;
    if !url.username().is_empty() || url.password().is_some() {
        return Err(UrlProblem::Invalid);
    }
    let loopback = matches!(host, "127.0.0.1" | "localhost" | "[::1]");
    match url.scheme() {
        "https" => {}
        "http" if loopback => {}
        "http" => return Err(UrlProblem::Insecure),
        _ => return Err(UrlProblem::Invalid),
    }
    url.set_query(None);
    url.set_fragment(None);
    Ok(url)
}

/// A platform URL as the UI and the HTTP scope use it: no trailing slash.
pub fn base_string(url: &Url) -> String {
    url.as_str().trim_end_matches('/').to_owned()
}

/// An endpoint under the platform base, keeping the base's path:
/// `https://uni.example.org/kit` + `oauth/token` is `…/kit/oauth/token`.
/// (`Url::join` with an absolute path would drop `/kit`.)
pub fn endpoint(base: &Url, path: &str) -> Option<Url> {
    Url::parse(&format!("{}/{}", base_string(base), path.trim_start_matches('/'))).ok()
}

/// The bundle's settings, for tests of what they promise.
#[cfg(test)]
pub fn bundle_settings() -> serde_json::Value {
    serde_json::from_str(include_str!("../tauri.conf.json")).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Else a redirect would carry a request's files and text to any host.
    #[test]
    fn the_web_views_requests_follow_no_redirect_out_of_the_instance() {
        let http = bundle_settings()["plugins"]["http"].take();
        let config = serde_json::from_value::<tauri_plugin_http::Config>(http).unwrap_or_default();
        assert!(config.scope_redirects);
    }

    fn parsed(raw: &str) -> String {
        parse_platform_url(raw).map_or_else(|e| format!("{e:?}"), |u| base_string(&u))
    }

    #[test]
    fn accepts_https_and_loopback_http() {
        assert_eq!(parsed("https://kit.example.org/"), "https://kit.example.org");
        assert_eq!(parsed("http://127.0.0.1:8000"), "http://127.0.0.1:8000");
        assert_eq!(parsed("http://localhost:8000/"), "http://localhost:8000");
    }

    #[test]
    fn adds_https_to_a_bare_host() {
        assert_eq!(parsed("demo.uniaikit.de"), "https://demo.uniaikit.de");
        assert_eq!(parsed("  demo.uniaikit.de/  "), "https://demo.uniaikit.de");
    }

    #[test]
    fn keeps_a_path_and_drops_query_and_fragment() {
        assert_eq!(parsed("https://uni.example.org/kit/?x=1#y"), "https://uni.example.org/kit");
    }

    #[test]
    fn refuses_plain_http_to_remote_hosts() {
        assert_eq!(parse_platform_url("http://kit.example.org"), Err(UrlProblem::Insecure));
    }

    #[test]
    fn refuses_what_is_not_a_web_address() {
        for raw in ["", "   ", "not a url", "ftp://kit.example.org", "https://", "file:///C:/x"] {
            assert_eq!(parse_platform_url(raw), Err(UrlProblem::Invalid), "{raw}");
        }
    }

    #[test]
    fn builds_endpoints_under_the_base_path() {
        let base =
            parse_platform_url("https://uni.example.org/kit").unwrap_or_else(|_| unreachable!());
        let url = endpoint(&base, "/oauth/token").map(|u| u.to_string());
        assert_eq!(url.as_deref(), Some("https://uni.example.org/kit/oauth/token"));
    }

    #[test]
    fn refuses_credentials_in_the_address() {
        assert_eq!(parse_platform_url("https://user:pw@kit.example.org"), Err(UrlProblem::Invalid));
    }
}
