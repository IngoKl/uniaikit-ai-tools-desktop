//! One error type for every command the UI can call.
//!
//! It serializes as `{code, message}`. `code` is stable and the UI branches
//! on it; `message` is English, for logs only. The UI words everything it
//! shows to the person itself. One exception: `client_outdated` carries the
//! platform's own `detail` (already in the person's language), or nothing.

use serde::Serialize;

#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("network error: {0}")]
    Network(String),
    #[error("the platform answered unexpectedly: {0}")]
    InvalidResponse(String),
    #[error("sign-in failed: {0}")]
    SignInFailed(String),
    #[error("sign-in timed out")]
    SignInTimedOut,
    #[error("sign-in was canceled in the app")]
    SignInCanceled,
    #[error("the person declined the sign-in in the browser")]
    SignInDeclined,
    #[error("the browser could not be opened: {0}")]
    BrowserUnavailable(String),
    #[error("credential store error: {0}")]
    CredentialStore(String),
    #[error("invalid argument: {0}")]
    InvalidArgument(String),
    #[error("not a valid platform address")]
    InstanceInvalidUrl,
    #[error("plain http is only allowed for this computer")]
    InstanceInsecureUrl,
    #[error("the address cannot be reached: {0}")]
    InstanceUnreachable(String),
    #[error("no UniAiKit instance answers at this address: {0}")]
    InstanceNotUniAiKit(String),
    #[error("this instance does not allow the desktop app")]
    InstanceDesktopDisabled,
    #[error("{0}")]
    ClientOutdated(String),
    #[error("this build is locked to one instance")]
    InstanceLocked,
    #[error("no instance has been chosen yet")]
    NoInstance,
    #[error("the save target is unknown or was already used")]
    SaveTargetUnknown,
    #[error("the file could not be written: {0}")]
    FileWriteFailed(String),
    #[error("a file of this type is not saved: opening it would run something")]
    FileTypeRefused,
    #[error("the file could not be read: {0}")]
    FileReadFailed(String),
    #[error("the folder is unknown or no longer there")]
    ToolFolderUnknown,
    #[error("the document is unknown or was closed")]
    DocumentUnknown,
    #[error("the file is open in another tab")]
    AlreadyOpen,
    #[error("the file changed on disk since it was read")]
    FileChanged,
    #[error("a file of that name already exists and was not confirmed")]
    FileExists,
    #[error("the file is not a UTF-8 text file")]
    NotText,
    #[error("the file is too large for the editor")]
    DocumentTooLarge,
    #[error("this folder cannot be granted")]
    FolderNotAllowed,
    #[error("the local store is not available (no instance or not signed in)")]
    StoreUnavailable,
    #[error("the local store is full")]
    StoreFull,
    #[error("another app holds this shortcut")]
    ShortcutTaken,
    #[error("internal error: {0}")]
    Internal(String),
    #[error("this build does not update itself")]
    UpdatesDisabled,
    #[error("no newer version is available")]
    NoUpdate,
    #[error("an update is already being downloaded")]
    UpdateInProgress,
    #[error("the update failed: {0}")]
    UpdateFailed(String),
    #[error("the installer could not start: {0}")]
    UpdateInstallFailed(String),
    /// Dictation (docs/architecture.md#dictation); `code` comes from `dictation::DictationCode`.
    #[error("dictation: {message}")]
    Dictation { code: &'static str, message: String },
    /// The meeting recorder (docs/architecture.md#meeting-recorder); `code` comes from `meetings::MeetingCode`.
    #[error("meeting recorder: {message}")]
    Meeting { code: &'static str, message: String },
}

impl AppError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::Network(_) => "network_error",
            Self::InvalidResponse(_) => "invalid_response",
            Self::SignInFailed(_) => "sign_in_failed",
            Self::SignInTimedOut => "sign_in_timed_out",
            Self::SignInCanceled => "sign_in_canceled",
            Self::SignInDeclined => "sign_in_declined",
            Self::BrowserUnavailable(_) => "browser_unavailable",
            Self::CredentialStore(_) => "credential_store_error",
            Self::InvalidArgument(_) => "invalid_argument",
            Self::InstanceInvalidUrl => "instance_invalid_url",
            Self::InstanceInsecureUrl => "instance_insecure_url",
            Self::InstanceUnreachable(_) => "instance_unreachable",
            Self::InstanceNotUniAiKit(_) => "instance_not_uniaikit",
            Self::InstanceDesktopDisabled => "instance_desktop_disabled",
            Self::ClientOutdated(_) => "client_outdated",
            Self::InstanceLocked => "instance_locked",
            Self::NoInstance => "no_instance",
            Self::SaveTargetUnknown => "save_target_unknown",
            Self::FileWriteFailed(_) => "file_write_failed",
            Self::FileTypeRefused => "file_type_refused",
            Self::FileReadFailed(_) => "file_read_failed",
            Self::ToolFolderUnknown => "tool_folder_unknown",
            Self::DocumentUnknown => "document_unknown",
            Self::AlreadyOpen => "already_open",
            Self::FileChanged => "file_changed",
            Self::FileExists => "file_exists",
            Self::NotText => "not_text",
            Self::DocumentTooLarge => "document_too_large",
            Self::FolderNotAllowed => "folder_not_allowed",
            Self::StoreUnavailable => "store_unavailable",
            Self::StoreFull => "store_full",
            Self::ShortcutTaken => "shortcut_taken",
            Self::Internal(_) => "internal_error",
            Self::UpdatesDisabled => "updates_disabled",
            Self::NoUpdate => "no_update",
            Self::UpdateInProgress => "update_in_progress",
            Self::UpdateFailed(_) => "update_failed",
            Self::UpdateInstallFailed(_) => "update_install_failed",
            Self::Dictation { code, .. } | Self::Meeting { code, .. } => code,
        }
    }
}

impl Serialize for AppError {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeStruct;
        let mut state = serializer.serialize_struct("AppError", 2)?;
        state.serialize_field("code", self.code())?;
        state.serialize_field("message", &self.to_string())?;
        state.end()
    }
}

impl From<keyring::Error> for AppError {
    fn from(error: keyring::Error) -> Self {
        Self::CredentialStore(error.to_string())
    }
}

impl From<tauri_plugin_http::reqwest::Error> for AppError {
    fn from(error: tauri_plugin_http::reqwest::Error) -> Self {
        // Never include the URL's query or the body: they can hold codes or tokens.
        Self::Network(error.without_url().to_string())
    }
}

pub type AppResult<T> = Result<T, AppError>;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serializes_code_and_message() {
        let json = serde_json::to_value(AppError::SignInTimedOut).unwrap_or_default();
        assert_eq!(json["code"], "sign_in_timed_out");
        assert_eq!(json["message"], "sign-in timed out");
    }
}
