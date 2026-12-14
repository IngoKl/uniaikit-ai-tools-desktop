//! The model downloader: a dedicated, minimal HTTP client.
//!
//! Models live wherever the platform's catalog says (github.com,
//! huggingface.co, an institution's mirror), not under the instance's API,
//! so neither the web view's instance-scoped HTTP permission nor the core's
//! instance client fits. This client:
//! - only fetches URLs from the catalog the core fetched from the platform
//!   (the web view names a model by id, never a URL; the platform decides
//!   the hosts), only over `https` and only from a public name
//!   ([`source_allowed`]): never an IP literal, `localhost`, a `.local` or
//!   `.internal` name, a single-label name or a URL with credentials, and
//!   no port but the default (or the instance's own on its host);
//! - follows at most [`MAX_REDIRECTS`] redirects, each checked against the
//!   hop before it ([`redirect_allowed`]): the same host, or from github.com
//!   to GitHub's release CDN and from huggingface.co to Hugging Face's;
//! - sends no token, no cookie (no cookie store), no client header: nothing
//!   that names the person or the instance;
//! - resumes a partial download with `Range` and stops past the catalog's
//!   size. Integrity comes from the SHA-256 check afterwards, not from the
//!   transport.

use std::fs::{File, OpenOptions};
use std::io::{BufWriter, Write};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use tauri_plugin_http::reqwest::{self, header, redirect, StatusCode};
use url::{Host, Url};

use super::DictationCode;

pub const MAX_REDIRECTS: usize = 5;
/// Where a github.com release download redirects to (exact hosts).
const GITHUB_CDN_HOSTS: &[&str] =
    &["objects.githubusercontent.com", "release-assets.githubusercontent.com"];
/// How often progress is reported.
const PROGRESS_EVERY: Duration = Duration::from_millis(250);

/// Whether `host` is `allowed` or a subdomain of it.
fn host_matches(host: &str, allowed: &str) -> bool {
    host == allowed || host.strip_suffix(allowed).is_some_and(|rest| rest.ends_with('.'))
}

/// The URL's host when it is a public DNS name over `https` without
/// credentials: never an IP literal, `localhost` or a `.local` name.
fn public_https_host(url: &Url) -> Option<&str> {
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() {
        return None;
    }
    let Some(Host::Domain(host)) = url.host() else { return None };
    let host = host.trim_end_matches('.');
    let local = host_matches(host, "localhost")
        || host_matches(host, "local")
        || host_matches(host, "internal")
        || !host.contains('.');
    (!local).then_some(host)
}

fn same_host(a: &str, b: &str) -> bool {
    a.eq_ignore_ascii_case(b)
}

/// Whether a catalog model may be downloaded from `url` for the instance
/// at `instance`: any public `https` name (the platform chooses the
/// hosts) on the default port, or on the instance's own host also its port.
pub fn source_allowed(url: &Url, instance: &Url) -> bool {
    let Some(host) = public_https_host(url) else { return false };
    if url.port().is_none() {
        return true;
    }
    let own = instance.host_str().is_some_and(|own| same_host(own.trim_end_matches('.'), host));
    own && url.port_or_known_default() == instance.port_or_known_default()
}

/// Whether a redirect from `previous` (the hop before) may go to `target`:
/// `https` to a public name, then the same host and port, or from
/// github.com to GitHub's release CDN, or from huggingface.co to its LFS
/// CDN (`cdn-lfs*.huggingface.co`) or `*.hf.co`.
pub fn redirect_allowed(previous: &Url, target: &Url) -> bool {
    let Some(host) = public_https_host(target) else { return false };
    let Some(from) = previous.host_str() else { return false };
    if same_host(from, host) {
        return target.port_or_known_default() == previous.port_or_known_default();
    }
    if target.port().is_some() {
        return false;
    }
    let host = host.to_ascii_lowercase();
    match from.to_ascii_lowercase().as_str() {
        "github.com" => GITHUB_CDN_HOSTS.contains(&host.as_str()),
        "huggingface.co" => {
            let cdn_lfs = host
                .strip_suffix(".huggingface.co")
                .is_some_and(|label| label.starts_with("cdn-lfs") && !label.contains('.'));
            cdn_lfs || host_matches(&host, "hf.co")
        }
        _ => false,
    }
}

/// A client for one download: https only, the redirect rules above (each
/// hop against the one before), no cookies, connect and read timeouts but
/// no total timeout.
pub fn client() -> reqwest::Result<reqwest::Client> {
    reqwest::Client::builder()
        .https_only(true)
        .connect_timeout(Duration::from_secs(20))
        .read_timeout(Duration::from_secs(60))
        .user_agent("UniAiKit-Desktop")
        .redirect(redirect::Policy::custom(|attempt| {
            let allowed =
                attempt.previous().last().is_some_and(|prev| redirect_allowed(prev, attempt.url()));
            if attempt.previous().len() > MAX_REDIRECTS {
                attempt.error("too many redirects")
            } else if allowed {
                attempt.follow()
            } else {
                attempt.error("redirect to a host that is not allowed")
            }
        }))
        .build()
}

/// What a download reports while it runs.
pub trait Progress: Send + Sync {
    fn report(&self, received: u64, total: u64);
}

/// Downloads `url` into `part`, resuming what is there. Stops when
/// `cancel` is set (`model_download_cancelled`) or more than `expected`
/// bytes arrive.
pub async fn download(
    url: &Url,
    part: &Path,
    expected: u64,
    cancel: &AtomicBool,
    progress: &dyn Progress,
) -> Result<(), DictationCode> {
    let failed = |error: reqwest::Error| {
        log::warn!("model download failed: {}", error.without_url());
        DictationCode::ModelDownloadFailed
    };
    let have = std::fs::metadata(part).map(|m| m.len()).unwrap_or(0);
    if have == expected {
        return Ok(());
    }
    let client = client().map_err(failed)?;
    let mut request = client.get(url.clone());
    if have > 0 && have < expected {
        request = request.header(header::RANGE, format!("bytes={have}-"));
    }
    let mut response = request.send().await.map_err(failed)?;
    let (mut received, file) = match response.status() {
        StatusCode::PARTIAL_CONTENT if have > 0 && have < expected => {
            (have, OpenOptions::new().append(true).open(part))
        }
        StatusCode::OK => (0, File::create(part)),
        StatusCode::RANGE_NOT_SATISFIABLE => {
            // What is there is not a prefix we can extend: start over next time.
            let _ = std::fs::remove_file(part);
            return Err(DictationCode::ModelDownloadFailed);
        }
        status => {
            log::warn!("model download answered {status}");
            return Err(DictationCode::ModelDownloadFailed);
        }
    };
    let mut writer =
        BufWriter::with_capacity(1 << 20, file.map_err(|_| DictationCode::ModelDownloadFailed)?);
    let mut last = Instant::now();
    progress.report(received, expected);
    while let Some(chunk) = response.chunk().await.map_err(failed)? {
        if cancel.load(Ordering::Relaxed) {
            let _ = writer.flush();
            return Err(DictationCode::ModelDownloadCancelled);
        }
        received += chunk.len() as u64;
        if received > expected {
            drop(writer);
            let _ = std::fs::remove_file(part);
            return Err(DictationCode::ModelDownloadFailed);
        }
        writer.write_all(&chunk).map_err(|_| DictationCode::ModelDownloadFailed)?;
        if last.elapsed() >= PROGRESS_EVERY {
            progress.report(received, expected);
            last = Instant::now();
        }
    }
    writer.flush().map_err(|_| DictationCode::ModelDownloadFailed)?;
    progress.report(received, expected);
    if received == expected {
        Ok(())
    } else {
        Err(DictationCode::ModelDownloadFailed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(raw: &str) -> Url {
        Url::parse(raw).unwrap_or_else(|_| unreachable!("{raw}"))
    }

    fn redirect(from: &str, to: &str) -> bool {
        redirect_allowed(&url(from), &url(to))
    }

    fn source(raw: &str) -> bool {
        source_allowed(&url(raw), &url("https://kit.uni.example/kit"))
    }

    #[test]
    fn any_public_https_source_from_the_catalog_is_taken() {
        assert!(source(
            "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/m.tar.bz2"
        ));
        assert!(source("https://huggingface.co/x/y/resolve/main/m.tar.bz2"));
        assert!(source("https://kit.uni.example/media/models/m.tar.bz2"));
        assert!(source("https://KIT.uni.example:443/media/m.tar.bz2"));
        assert!(source("https://models.other-uni.example/m.tar.bz2"), "a mirror");
        assert!(source("https://objects.githubusercontent.com/m.tar.bz2"));
        assert!(source_allowed(
            &url("https://kit.uni.example:8443/m.tar.bz2"),
            &url("https://kit.uni.example:8443/")
        ));
    }

    #[test]
    fn other_sources_are_refused() {
        for bad in [
            "http://github.com/m.tar.bz2",
            "ftp://github.com/m.tar.bz2",
            "https://github.com:444/m.tar.bz2",
            "https://kit.uni.example:8443/m.tar.bz2",
            "https://user:pw@github.com/m.tar.bz2",
            "https://127.0.0.1/m.tar.bz2",
            "https://[::1]/m.tar.bz2",
            "https://10.0.0.1/m.tar.bz2",
            "https://localhost/m.tar.bz2",
            "https://models.localhost/m.tar.bz2",
            "https://nas.local/m.tar.bz2",
            "https://db.internal/m.tar.bz2",
            "https://intranet/m.tar.bz2",
        ] {
            assert!(!source(bad), "{bad}");
        }
        // The instance's own host is no exception to the local-name rule.
        assert!(!source_allowed(&url("https://localhost/m"), &url("https://localhost/")));
        assert!(!source_allowed(&url("https://127.0.0.1:8000/m"), &url("http://127.0.0.1:8000/")));
    }

    #[test]
    fn github_and_hugging_face_may_redirect_to_their_cdns() {
        assert!(redirect("https://github.com/a/b", "https://objects.githubusercontent.com/x"));
        assert!(redirect(
            "https://github.com/a/b",
            "https://release-assets.githubusercontent.com/x"
        ));
        assert!(redirect("https://huggingface.co/a", "https://cdn-lfs.huggingface.co/x"));
        assert!(redirect("https://huggingface.co/a", "https://cdn-lfs-us-1.huggingface.co/x"));
        assert!(redirect("https://huggingface.co/a", "https://cas-bridge.xethub.hf.co/x"));
        assert!(redirect("https://kit.uni.example/a", "https://kit.uni.example/b"));
    }

    #[test]
    fn each_hop_is_checked_against_the_one_before() {
        // A CDN host may not hop on to another CDN or back to a source.
        assert!(!redirect(
            "https://objects.githubusercontent.com/x",
            "https://release-assets.githubusercontent.com/y"
        ));
        assert!(!redirect("https://cdn-lfs.huggingface.co/x", "https://cas-bridge.xethub.hf.co/y"));
        assert!(!redirect("https://objects.githubusercontent.com/x", "https://github.com/y"));
        // GitHub never leads to Hugging Face's CDN and the other way round.
        assert!(!redirect("https://github.com/a", "https://cdn-lfs.huggingface.co/x"));
        assert!(!redirect("https://huggingface.co/a", "https://objects.githubusercontent.com/x"));
        // The instance's host may only redirect to itself.
        assert!(!redirect("https://kit.uni.example/a", "https://objects.githubusercontent.com/x"));
    }

    #[test]
    fn redirects_elsewhere_or_to_http_are_refused() {
        assert!(!redirect("https://github.com/a", "http://objects.githubusercontent.com/x"));
        assert!(!redirect("https://github.com/a", "https://evil.example/x"));
        assert!(!redirect("https://github.com/a", "https://notgithubusercontent.com/x"));
        assert!(!redirect("https://github.com/a", "https://evil.githubusercontent.com/x"));
        assert!(!redirect("https://huggingface.co/a", "https://cdn-lfs.evil.huggingface.co/x"));
        assert!(!redirect("https://huggingface.co/a", "https://evilhf.co/x"));
        assert!(!redirect("https://github.com/a", "https://objects.githubusercontent.com:8443/x"));
        assert!(!redirect("https://kit.uni.example/a", "https://kit.uni.example:8443/b"));
        assert!(!redirect("https://github.com/a", "https://127.0.0.1/x"));
        assert!(!redirect("https://kit.uni.example/a", "https://intranet.local/x"));
    }

    #[test]
    fn hosts_match_by_whole_labels() {
        assert!(host_matches("hf.co", "hf.co"));
        assert!(host_matches("a.b.hf.co", "hf.co"));
        assert!(!host_matches("evilhf.co", "hf.co"));
    }
}
