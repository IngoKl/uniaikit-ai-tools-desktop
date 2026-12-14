//! The platform's dictation settings (`GET /api/v1/dictation/config/`,
//! contract 1.2.0 `DictationConfig`). The core fetches them itself through
//! its authorised HTTP path (the poller's [`DictationTarget`] while
//! `features.dictation` is on, and `dictation_refresh_config` when the
//! settings open); the web view never hands over a catalog and names models
//! only by id. Even so the core checks every model here: only models this
//! build can run, at most [`MAX_MODEL_BYTES`], and only from a public
//! `https` source ([`download::source_allowed`]: any host the platform
//! names, but no IP literal, local or single-label name, credentials or
//! odd port) are offered.
//!
//! [`DictationTarget`]: crate::poller::DictationTarget

use serde::{Deserialize, Serialize};
use url::Url;

use super::download;

/// The engine this build runs.
pub const ENGINE_SHERPA_ONNX: &str = "sherpa_onnx";
/// The packaging this build unpacks.
pub const PACKAGING_TAR_BZ2: &str = "tar_bz2";
/// `max_seconds` when the platform sends none (or nonsense).
pub const DEFAULT_MAX_SECONDS: u32 = 300;
/// The longest recording the core ever allows, whatever the platform says.
const CEILING_MAX_SECONDS: u32 = 900;
/// The largest download the core accepts, whatever the catalog says (the
/// Parakeet models are ~0.7 GB).
pub const MAX_MODEL_BYTES: u64 = 3 * 1024 * 1024 * 1024;

/// `DictationFallback`: a platform tool dictation may run.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Fallback {
    pub available: bool,
    #[serde(default)]
    pub tool_id: String,
}

/// `DictationModel`. `engine` and `packaging` are open sets.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct CatalogModel {
    pub id: String,
    pub engine: String,
    pub packaging: String,
    pub label: String,
    #[serde(default)]
    pub languages: Vec<String>,
    pub url: String,
    pub sha256: String,
    pub bytes: u64,
    #[serde(default)]
    pub license: String,
    #[serde(default)]
    pub recommended: bool,
}

/// `DictationConfig` without the envelope.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct DictationConfig {
    #[serde(default)]
    pub local: bool,
    #[serde(default)]
    pub server: Fallback,
    #[serde(default)]
    pub cleanup: Fallback,
    #[serde(default = "default_max_seconds")]
    pub max_seconds: u32,
    #[serde(default)]
    pub models: Vec<CatalogModel>,
}

fn default_max_seconds() -> u32 {
    DEFAULT_MAX_SECONDS
}

/// Whether a string is a lower-case hex SHA-256.
pub fn is_sha256(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

impl CatalogModel {
    /// This build can download, verify and run it: a known engine and
    /// packaging, an `https` URL with a host, a well-formed checksum, a size
    /// up to [`MAX_MODEL_BYTES`].
    pub fn is_usable(&self) -> bool {
        self.engine == ENGINE_SHERPA_ONNX
            && self.packaging == PACKAGING_TAR_BZ2
            && is_sha256(&self.sha256)
            && self.bytes > 0
            && self.bytes <= MAX_MODEL_BYTES
            && self.https_url().is_some()
    }

    /// The download URL when it is `https` with a host.
    pub fn https_url(&self) -> Option<Url> {
        Url::parse(&self.url).ok().filter(|url| url.scheme() == "https" && url.host_str().is_some())
    }
}

impl DictationConfig {
    /// The catalog as the core keeps it: only models this build can use
    /// whose URL is an allowed source for the instance at `instance`.
    #[must_use]
    pub fn restricted_to(mut self, instance: &Url) -> Self {
        self.models.retain(|model| {
            model.is_usable()
                && model.https_url().is_some_and(|url| download::source_allowed(&url, instance))
        });
        self
    }

    /// The models this build can use, in the operator's order.
    pub fn usable_models(&self) -> impl Iterator<Item = &CatalogModel> {
        self.models.iter().filter(|m| m.is_usable())
    }

    pub fn model(&self, id: &str) -> Option<&CatalogModel> {
        self.usable_models().find(|m| m.id == id)
    }

    /// The operator's recommended model, else the first usable one.
    pub fn recommended(&self) -> Option<&CatalogModel> {
        self.usable_models().find(|m| m.recommended).or_else(|| self.usable_models().next())
    }

    /// The recording cap in seconds, within sane bounds.
    pub fn max_seconds(&self) -> u32 {
        match self.max_seconds {
            0 => DEFAULT_MAX_SECONDS,
            seconds => seconds.min(CEILING_MAX_SECONDS),
        }
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;

    pub const SHA: &str = "d216b71d7f628b3f2f2a20ee7ead39ff0b075984959eb4bf6ddf8dc8da737c09";

    pub fn model(id: &str, recommended: bool) -> CatalogModel {
        CatalogModel {
            id: id.into(),
            engine: ENGINE_SHERPA_ONNX.into(),
            packaging: PACKAGING_TAR_BZ2.into(),
            label: format!("Modell {id}"),
            languages: vec!["mul".into()],
            url: format!(
                "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/{id}.tar.bz2"
            ),
            sha256: SHA.into(),
            bytes: 1000,
            license: "CC-BY-4.0".into(),
            recommended,
        }
    }

    pub fn config(models: Vec<CatalogModel>) -> DictationConfig {
        DictationConfig {
            local: true,
            server: Fallback::default(),
            cleanup: Fallback::default(),
            max_seconds: 300,
            models,
        }
    }

    #[test]
    fn parses_the_contract_shape_and_skips_unknown_models() {
        let raw = serde_json::json!({
            "success": true,
            "local": true,
            "server": {"available": true, "tool_id": "transcription-v1"},
            "cleanup": {"available": false, "tool_id": "dictation-cleanup-v1"},
            "max_seconds": 120,
            "models": [
                {"id": "w", "engine": "whisper_cpp", "packaging": "file", "label": "Whisper",
                 "languages": ["mul"], "url": "https://huggingface.co/x/ggml.bin", "sha256": SHA,
                 "bytes": 5, "license": "MIT", "recommended": true},
                {"id": "p", "engine": "sherpa_onnx", "packaging": "tar_bz2", "label": "Parakeet",
                 "languages": ["de", "en"], "url": "https://github.com/a/p.tar.bz2", "sha256": SHA,
                 "bytes": 7, "license": "CC-BY-4.0", "recommended": false, "future_field": 1}
            ]
        });
        let config: DictationConfig =
            serde_json::from_value(raw).unwrap_or_else(|_| config(vec![]));
        assert!(config.server.available);
        assert_eq!(config.max_seconds(), 120);
        assert_eq!(config.usable_models().map(|m| m.id.as_str()).collect::<Vec<_>>(), ["p"]);
        assert_eq!(
            config.recommended().map(|m| m.id.as_str()),
            Some("p"),
            "the usable one, not whisper"
        );
    }

    #[test]
    fn insecure_or_malformed_models_are_not_usable() {
        let mut http = model("a", false);
        http.url = "http://example.org/a.tar.bz2".into();
        let mut bad_sha = model("b", false);
        bad_sha.sha256 = SHA.to_uppercase();
        let mut empty = model("c", false);
        empty.bytes = 0;
        let mut file = model("d", false);
        file.url = "file:///C:/model.tar.bz2".into();
        for m in [http, bad_sha, empty, file] {
            assert!(!m.is_usable(), "{}", m.id);
        }
        assert!(model("ok", false).is_usable());
    }

    #[test]
    fn oversized_models_are_not_usable() {
        let mut huge = model("huge", false);
        huge.bytes = MAX_MODEL_BYTES + 1;
        assert!(!huge.is_usable());
        huge.bytes = MAX_MODEL_BYTES;
        assert!(huge.is_usable());
    }

    #[test]
    fn only_models_from_public_https_sources_are_kept() {
        let instance = Url::parse("https://kit.uni.example/").unwrap_or_else(|_| unreachable!());
        let with_url = |id: &str, url: &str| {
            let mut m = model(id, false);
            m.url = url.into();
            m
        };
        let config = config(vec![
            model("github", true),
            with_url("hf", "https://huggingface.co/csukuangfj/x/resolve/main/m.tar.bz2"),
            with_url("own", "https://kit.uni.example/media/m.tar.bz2"),
            with_url("mirror", "https://models.other.example/m.tar.bz2"),
            with_url("ip", "https://192.168.1.10/m.tar.bz2"),
            with_url("local", "https://nas.local/m.tar.bz2"),
            with_url("plain", "http://models.other.example/m.tar.bz2"),
            with_url("creds", "https://u:p@models.other.example/m.tar.bz2"),
            with_url("port", "https://github.com:8443/m.tar.bz2"),
        ])
        .restricted_to(&instance);
        let ids: Vec<_> = config.models.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(ids, ["github", "hf", "own", "mirror"]);
    }

    #[test]
    fn the_recommended_model_wins_and_the_cap_is_bounded() {
        let config = config(vec![model("a", false), model("b", true)]);
        assert_eq!(config.recommended().map(|m| m.id.as_str()), Some("b"));
        let mut capped = config.clone();
        capped.max_seconds = 100_000;
        assert_eq!(capped.max_seconds(), 900);
        capped.max_seconds = 0;
        assert_eq!(capped.max_seconds(), DEFAULT_MAX_SECONDS);
    }
}
