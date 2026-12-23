//! Local folders for the KI-Chat (capability `local_folders`).
//!
//! The person grants folders on this PC; the platform's KI-Chat mounts each
//! as one of its folders and sends `tool_request` events naming a grant id
//! and a relative path. The core runs the tool (`tools.rs`) after checking
//! the path against the grant (`resolve.rs`), and posts the answer to the
//! platform itself (`upload.rs`; `execute.rs` ties the steps together), so
//! a read file's bytes never pass through the web view. The web view knows grants only by id and label; the path
//! stays here (`grants.rs`).
//!
//! Everything is kept per instance under the app's local data folder:
//! `<instance key>/grants/<account key>.json` (each account sees its own
//! grants only) and `<instance key>/versions/` (the old content of every
//! replaced file, swept after 30 days).

pub mod confirm;
mod execute;
pub mod grants;
pub mod resolve;
pub mod tools;
pub mod upload;

pub use execute::{execute, Confirm};

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use url::Url;

use crate::error::{AppError, AppResult};
use crate::store::AppStore;
use crate::{config, http};

/// A grant as the web view sees it (TS `LocalFolderGrant`).
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LocalFolderGrant {
    pub grant: String,
    pub label: String,
    pub writable: bool,
}

/// One `tool_request` event, as the web view hands it on (TS `LocalToolRequest`).
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalToolRequest {
    pub run_id: String,
    pub call_id: String,
    pub tool: String,
    pub grant: String,
    #[serde(default)]
    pub args: serde_json::Map<String, serde_json::Value>,
}

/// What became of a request (TS `LocalToolOutcome`).
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LocalToolOutcome {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
}

/// The contract's `error_code` of a refused or failed call
/// (`ToolResultForm.error_code`). The platform treats it as an open set;
/// the core sends only these.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ToolCode {
    /// The path leads out of the granted folder.
    OutsideGrant,
    /// The grant was removed, or its folder moved.
    GrantMissing,
    /// The person granted the folder read-only.
    ReadOnly,
    NotFound,
    /// The target name is taken; nothing is replaced.
    FileExists,
    /// The file is not the version the call expected.
    FileChanged,
    TooLarge,
    /// `delete_files` could not reach the Recycle Bin; nothing was deleted.
    TrashUnavailable,
    /// A delete, a replacing write or something that would run by itself,
    /// which the person did not confirm; nothing was changed (BUG-0351).
    NotConfirmed,
    UnknownTool,
    BadArguments,
    IoError,
    /// Nibdive (`screen_agent/`): the person moved the mouse or
    /// pressed keys while the agent worked; the turn should stop.
    UserTookOver,
    /// Nibdive: the person pressed Stopp or Esc Esc.
    Stopped,
    /// Nibdive: a password manager or a credential prompt is in
    /// front; nothing was captured.
    SensitiveWindow,
    /// Nibdive: the screen could not be captured.
    CaptureFailed,
    /// Nibdive: the program in front is not the `expect_app` of the call;
    /// nothing more ran. Not the turn's end: the platform takes a fresh look.
    AppChanged,
    /// Nibdive: the window the input was aimed at runs with administrator
    /// rights (a higher integrity level), so Windows would drop it; nothing
    /// was sent.
    ElevatedWindow,
}

impl ToolCode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::OutsideGrant => "outside_grant",
            Self::GrantMissing => "grant_missing",
            Self::ReadOnly => "read_only",
            Self::NotFound => "not_found",
            Self::FileExists => "file_exists",
            Self::FileChanged => "file_changed",
            Self::TooLarge => "too_large",
            Self::TrashUnavailable => "trash_unavailable",
            Self::NotConfirmed => "not_confirmed",
            Self::UnknownTool => "unknown_tool",
            Self::BadArguments => "bad_arguments",
            Self::IoError => "io_error",
            Self::UserTookOver => "user_took_over",
            Self::Stopped => "stopped",
            Self::SensitiveWindow => "sensitive_window",
            Self::CaptureFailed => "capture_failed",
            Self::AppChanged => "app_changed",
            Self::ElevatedWindow => "elevated_window",
        }
    }
}

impl Serialize for ToolCode {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(self.as_str())
    }
}

/// A refused or failed tool call. `message` goes to the platform (for its
/// logs and the model) and never holds a path or file content.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
#[error("{}: {message}", code.as_str())]
pub struct ToolError {
    pub code: ToolCode,
    pub message: String,
}

impl ToolError {
    pub fn new(code: ToolCode, message: impl Into<String>) -> Self {
        Self { code, message: message.into() }
    }
    pub fn outside_grant(message: &str) -> Self {
        Self::new(ToolCode::OutsideGrant, message)
    }
    pub fn bad_arguments(message: &str) -> Self {
        Self::new(ToolCode::BadArguments, message)
    }
    pub fn read_only() -> Self {
        Self::new(ToolCode::ReadOnly, "the person granted this folder read-only")
    }
    pub fn name_taken() -> Self {
        Self::new(ToolCode::FileExists, "the target name is taken")
    }
    pub fn not_confirmed() -> Self {
        Self::new(ToolCode::NotConfirmed, "the person did not confirm this change")
    }
    pub fn too_large(message: &str) -> Self {
        Self::new(ToolCode::TooLarge, message)
    }
    /// An I/O failure; the message carries the kind only, never a path.
    pub fn io(error: &std::io::Error) -> Self {
        match error.kind() {
            std::io::ErrorKind::NotFound => Self::new(ToolCode::NotFound, "no such file or folder"),
            std::io::ErrorKind::AlreadyExists => Self::name_taken(),
            std::io::ErrorKind::PermissionDenied => Self::new(ToolCode::IoError, "access denied"),
            kind => Self::new(ToolCode::IoError, format!("{kind:?}")),
        }
    }
}

/// How long a replaced file's old content is kept.
pub const KEEP_VERSIONS: std::time::Duration = std::time::Duration::from_secs(30 * 24 * 3600);

/// The local folders of the current instance.
pub struct InstanceFolders {
    pub base: Url,
    pub dir: PathBuf,
    pub grants: grants::Grants,
    pub deny: grants::DenyList,
    pub http: tauri_plugin_http::reqwest::Client,
}

impl InstanceFolders {
    pub fn versions_dir(&self) -> PathBuf {
        self.dir.join("versions")
    }

    /// Deletes the versions kept longer than [`KEEP_VERSIONS`] (`retention.rs`).
    pub fn sweep_old_versions(&self) {
        tools::sweep_versions(&self.versions_dir(), KEEP_VERSIONS);
    }
}

/// Managed state; `None` inside before an instance is chosen.
pub struct Folders(Option<InstanceFolders>);

impl Folders {
    /// `data_dir` is the app's local data folder; `app_dirs` are the app's
    /// own folders, never grantable; `store` knows the signed-in account.
    pub fn new(
        base: Option<&Url>,
        data_dir: &Path,
        app_dirs: &[PathBuf],
        store: &AppStore,
    ) -> Self {
        Self(base.and_then(|base| {
            let dir = data_dir.join(instance_key(base));
            let http = match http::client(base, upload::REQUEST_TIMEOUT) {
                Ok(http) => http,
                Err(error) => {
                    log::error!("no HTTP client for local folders: {}", error.without_url());
                    return None;
                }
            };
            Some(InstanceFolders {
                base: base.clone(),
                grants: grants::Grants::new(&dir, store.clone()),
                deny: grants::DenyList::from_env(app_dirs),
                http,
                dir,
            })
        }))
    }

    pub fn get(&self) -> AppResult<&InstanceFolders> {
        self.0.as_ref().ok_or(AppError::NoInstance)
    }
}

/// The folder name for an instance: a hash of its base URL, so nothing
/// kept for one instance is ever read for another.
pub fn instance_key(url: &Url) -> String {
    let digest = Sha256::digest(config::base_string(url).as_bytes());
    digest.iter().take(8).fold(String::with_capacity(16), |mut key, b| {
        use std::fmt::Write as _;
        let _ = write!(key, "{b:02x}");
        key
    })
}

#[cfg(test)]
pub(crate) mod tests {
    use std::path::PathBuf;

    use super::*;

    /// A fresh folder under the system temp folder, removed on drop.
    pub struct TempDir(pub PathBuf);
    impl TempDir {
        pub fn new() -> Self {
            let id: u64 = rand::random();
            let dir = std::env::temp_dir().join(format!("uniaikit-folders-{id:016x}"));
            std::fs::create_dir_all(&dir).unwrap_or_default();
            Self(dir)
        }
        pub fn canonical(&self) -> PathBuf {
            std::fs::canonicalize(&self.0).unwrap_or_else(|_| self.0.clone())
        }
    }
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// Makes `link` lead to the folder `target`; `false` where this system
    /// does not let the test (which then skips). A symbolic link needs a
    /// privilege on Windows; a junction does not, and std cannot make one,
    /// so `mklink /J` does.
    pub fn link_dir(link: &Path, target: &Path) -> bool {
        #[cfg(windows)]
        return std::os::windows::fs::symlink_dir(target, link).is_ok()
            || std::process::Command::new("cmd")
                .args(["/C", "mklink", "/J"])
                .arg(link)
                .arg(target)
                .output()
                .is_ok_and(|out| out.status.success());
        #[cfg(unix)]
        return std::os::unix::fs::symlink(target, link).is_ok();
    }

    #[test]
    fn instance_keys_differ_per_instance() {
        let a = Url::parse("https://a.example.org/").ok().map(|u| instance_key(&u));
        let b = Url::parse("https://b.example.org/").ok().map(|u| instance_key(&u));
        assert_ne!(a, b);
        assert_eq!(a.map(|k| k.len()), Some(16));
    }

    #[test]
    fn outcome_serializes_like_the_ts_type() {
        let outcome = LocalToolOutcome { ok: false, code: Some("read_only".into()), path: None };
        let json = serde_json::to_value(outcome).unwrap_or_default();
        assert_eq!(json, serde_json::json!({"ok": false, "code": "read_only"}));
    }
}
