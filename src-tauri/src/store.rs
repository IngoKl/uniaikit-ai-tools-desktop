//! Local app data: small values the app keeps between starts (docs/architecture.md#local-data).
//!
//! One JSON file per key, under the app's local data folder, namespaced by
//! instance and by account:
//! `<local data>/<instance key>/store/<account key>/<key>.json`. The
//! instance key is the same hash `folders` uses; the account key is a hash of
//! the user id from `/me`, so a name or e-mail never becomes a folder name.
//!
//! - Writes are atomic (a temporary file, then a rename) and capped
//!   ([`MAX_VALUE_BYTES`] per value, [`MAX_ACCOUNT_BYTES`] and
//!   [`MAX_KEYS_PER_ACCOUNT`] per account). The account's sizes are read
//!   from disk once and then kept in memory, so a write does not scan the
//!   folder.
//! - Everything of the instance's accounts is wiped on sign-out and when the
//!   person switches instance ([`AppStore::wipe`]). Each wipe starts a new
//!   epoch: a `/me` answer that was asked for before the wipe can no longer
//!   bind the store ([`AppStore::bind_account`]).
//! - Keys are `namespace.name` (`[a-z0-9_.-]`). Rust modules may use any
//!   namespace; the web view only those in [`WEB_NAMESPACES`].
//! - Never kept here: tokens, codes, file contents from local folders.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use serde::de::DeserializeOwned;
use serde::Serialize;
use sha2::{Digest, Sha256};
use url::Url;

use crate::error::{AppError, AppResult};
use crate::folders::instance_key;

/// Largest single value (a long Nib transcript fits easily).
pub const MAX_VALUE_BYTES: usize = 4 * 1024 * 1024;
/// Everything one account keeps.
pub const MAX_ACCOUNT_BYTES: u64 = 32 * 1024 * 1024;
/// Most keys one account keeps.
pub const MAX_KEYS_PER_ACCOUNT: usize = 512;
/// Longest key.
const MAX_KEY_CHARS: usize = 64;

/// Namespaces the web view may read and write (`store_get`, `store_set`).
/// Everything else (`inbox.*`, `timer.*`, …) belongs to the core.
pub const WEB_NAMESPACES: &[&str] = &["settings", "nib", "ui"];

/// Well-known keys.
pub mod keys {
    /// `bool`: Windows toasts on (default) or off. Written by the settings view.
    pub const NOTIFICATIONS: &str = "settings.notifications";
    /// `String`: the id of the newest inbox message already seen by the poller.
    pub const INBOX_LAST_SEEN: &str = "inbox.last_seen";
    /// `bool`: toasts for new inbox messages on (default) or off. Written by
    /// the settings view; `NOTIFICATIONS` off silences them too.
    pub const INBOX_TOASTS: &str = "settings.inbox_toasts";
    /// `Vec<String>`: inbox kinds (`InboxMessage.kind`) whose new messages
    /// raise no toast. A kind not listed toasts, so new kinds start on.
    pub const INBOX_MUTED_KINDS: &str = "settings.inbox_muted_kinds";
    /// `bool`: Nibdive's pill and shortcut on, or off (default).
    /// Written by the settings view; only while `features.computer_use` is on.
    pub const DESKTOP_AGENT: &str = "settings.desktop_agent";
    /// `String`: one of `screen_agent::pill::SHORTCUTS` (default the first).
    pub const DESKTOP_AGENT_SHORTCUT: &str = "settings.desktop_agent_shortcut";
    /// `String`: where the pill sits, a dictation overlay position
    /// (`bottom_center` by default).
    pub const DESKTOP_AGENT_POSITION: &str = "settings.desktop_agent_position";
    /// `bool`: Nibdive's pill listens for a spoken task as it opens (off by
    /// default; the core reads it, `screen_agent/voice.rs`).
    pub const DESKTOP_AGENT_VOICE: &str = "settings.desktop_agent_voice";
    /// `bool`: the person read Nibdive's first-use notice. The pill reaches
    /// it only through `agent_pill_notice_seen` / `agent_pill_mark_notice_seen`.
    pub const DESKTOP_AGENT_NOTICE_SEEN: &str = "ui.desktop_agent_notice_seen";
}

/// What [`AppStore::update_value`] does with the value it was given.
#[derive(Debug, PartialEq)]
pub enum Update {
    /// Leave the stored value as it is.
    Keep,
    /// Remove the key.
    Remove,
    /// Replace the value.
    Set(serde_json::Value),
}

/// The account the store currently writes for.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Account {
    /// Hash of the user id; the folder name.
    key: String,
    /// The person's language from `/me` (`de`, `en`), for the core's own texts.
    pub locale: String,
}

impl Account {
    /// The account's folder name: a hash of the user id, never a name or e-mail.
    pub fn key(&self) -> &str {
        &self.key
    }
}

/// The bound account's values on disk: key → bytes. Read once per account.
struct Usage {
    account: String,
    sizes: HashMap<String, u64>,
}

impl Usage {
    fn total(&self) -> u64 {
        self.sizes.values().sum()
    }
}

struct Inner {
    /// `<local data>/<instance key>/store`; `None` before an instance is chosen.
    root: Option<PathBuf>,
    account: Mutex<Option<Account>>,
    /// Counts wipes; see [`AppStore::bind_account`].
    epoch: AtomicU64,
    /// Serializes writes, binds and wipes, so the size check and a wipe
    /// never race a write; holds the bound account's sizes.
    writes: Mutex<Option<Usage>>,
}

/// Managed state; cheap to clone (blocking work moves into `spawn_blocking`).
#[derive(Clone)]
pub struct AppStore(Arc<Inner>);

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

fn io(error: &std::io::Error) -> AppError {
    // The kind only: a path would name the person's profile folder.
    AppError::Internal(format!("local store: {:?}", error.kind()))
}

/// Whether `key` is a well-formed store key: `namespace.name`, lower case.
pub fn valid_key(key: &str) -> bool {
    let well_formed = !key.is_empty()
        && key.len() <= MAX_KEY_CHARS
        && key.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b"_.-".contains(&b));
    let Some((namespace, name)) = key.split_once('.') else { return false };
    well_formed
        && !namespace.is_empty()
        && !name.is_empty()
        && !key.contains("..")
        && !key.ends_with('.')
        && namespace.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
}

/// Whether the web view may touch `key`.
pub fn web_may_access(key: &str) -> bool {
    valid_key(key)
        && key.split_once('.').is_some_and(|(namespace, _)| WEB_NAMESPACES.contains(&namespace))
}

fn account_key(user_id: &str) -> String {
    let digest = Sha256::digest(user_id.as_bytes());
    digest.iter().take(8).fold(String::with_capacity(16), |mut key, b| {
        use std::fmt::Write as _;
        let _ = write!(key, "{b:02x}");
        key
    })
}

impl AppStore {
    /// `local_data` is the app's local data folder; without an instance the
    /// store holds nothing and every call answers `store_unavailable`.
    pub fn new(local_data: &Path, instance: Option<&Url>) -> Self {
        Self::with_root(instance.map(|url| local_data.join(instance_key(url)).join("store")))
    }

    fn with_root(root: Option<PathBuf>) -> Self {
        Self(Arc::new(Inner {
            root,
            account: Mutex::new(None),
            epoch: AtomicU64::new(0),
            writes: Mutex::new(None),
        }))
    }

    /// The current epoch. Read it before asking `/me` and hand it to
    /// [`Self::bind_account`].
    pub fn epoch(&self) -> u64 {
        self.0.epoch.load(Ordering::SeqCst)
    }

    /// Starts writing for the signed-in account (user id from `/me`), but
    /// only if no wipe happened since `epoch` was read: an answer for an
    /// account that signed out meanwhile never binds the store. `false`
    /// when it was refused.
    pub fn bind_account(&self, epoch: u64, user_id: &str, locale: &str) -> bool {
        let mut usage = lock(&self.0.writes);
        if self.epoch() != epoch {
            return false;
        }
        let account = Account { key: account_key(user_id), locale: locale.to_owned() };
        if usage.as_ref().is_some_and(|u| u.account != account.key) {
            *usage = None;
        }
        *lock(&self.0.account) = Some(account);
        true
    }

    pub fn account(&self) -> Option<Account> {
        lock(&self.0.account).clone()
    }

    pub fn is_bound(&self) -> bool {
        lock(&self.0.account).is_some()
    }

    fn account_dir(&self) -> AppResult<PathBuf> {
        let root = self.0.root.as_ref().ok_or(AppError::StoreUnavailable)?;
        let account = lock(&self.0.account).clone().ok_or(AppError::StoreUnavailable)?;
        Ok(root.join(account.key))
    }

    fn file(&self, key: &str) -> AppResult<PathBuf> {
        if !valid_key(key) {
            return Err(AppError::InvalidArgument("not a store key".into()));
        }
        Ok(self.account_dir()?.join(format!("{key}.json")))
    }

    /// The raw value of `key`; `None` when unset or unreadable.
    pub fn get_value(&self, key: &str) -> AppResult<Option<serde_json::Value>> {
        let path = self.file(key)?;
        match std::fs::read(&path) {
            Ok(bytes) => Ok(serde_json::from_slice(&bytes).ok()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(io(&error)),
        }
    }

    /// The value of `key` as `T`; `None` when unset or of another shape.
    pub fn get<T: DeserializeOwned>(&self, key: &str) -> AppResult<Option<T>> {
        Ok(self.get_value(key)?.and_then(|value| serde_json::from_value(value).ok()))
    }

    /// Like [`Self::get`], but `None` for any failure (not signed in, I/O):
    /// for readers that have a default.
    pub fn read<T: DeserializeOwned>(&self, key: &str) -> Option<T> {
        self.get(key).ok().flatten()
    }

    /// Sets `key`; `null` removes it. Atomic: a crash never leaves half a file.
    pub fn set_value(&self, key: &str, value: &serde_json::Value) -> AppResult<()> {
        if value.is_null() {
            return self.remove(key);
        }
        let mut writes = lock(&self.0.writes);
        self.write_locked(&mut writes, key, value)
    }

    /// Reads `key`, lets `change` decide and applies the answer, all under
    /// the write lock, so a write of the web view cannot slip in between and
    /// be overwritten. `change` gets the stored value (`None` when unset or
    /// unreadable) and answers what to do with it.
    pub fn update_value(
        &self,
        key: &str,
        change: impl FnOnce(Option<serde_json::Value>) -> Update,
    ) -> AppResult<()> {
        let mut writes = lock(&self.0.writes);
        let current = self.get_value(key)?;
        match change(current) {
            Update::Keep => Ok(()),
            Update::Set(value) if !value.is_null() => self.write_locked(&mut writes, key, &value),
            Update::Set(_) | Update::Remove => self.remove_locked(&mut writes, key),
        }
    }

    fn write_locked(
        &self,
        writes: &mut Option<Usage>,
        key: &str,
        value: &serde_json::Value,
    ) -> AppResult<()> {
        let bytes = serde_json::to_vec(value).map_err(|e| AppError::Internal(e.to_string()))?;
        if bytes.len() > MAX_VALUE_BYTES {
            return Err(AppError::StoreFull);
        }
        // The account is read under the lock, so a wipe cannot slip in between.
        let path = self.file(key)?;
        let dir = path.parent().ok_or_else(|| AppError::Internal("no store folder".into()))?;
        std::fs::create_dir_all(dir).map_err(|e| io(&e))?;
        let usage = self.usage(writes, dir)?;
        let existing = usage.sizes.get(key).copied();
        if existing.is_none() && usage.sizes.len() >= MAX_KEYS_PER_ACCOUNT {
            return Err(AppError::StoreFull);
        }
        let others = usage.total() - existing.unwrap_or(0);
        if others + bytes.len() as u64 > MAX_ACCOUNT_BYTES {
            return Err(AppError::StoreFull);
        }
        let temporary = path.with_extension("json.tmp");
        std::fs::write(&temporary, &bytes).map_err(|e| io(&e))?;
        std::fs::rename(&temporary, &path).map_err(|e| {
            let _ = std::fs::remove_file(&temporary);
            io(&e)
        })?;
        usage.sizes.insert(key.to_owned(), bytes.len() as u64);
        Ok(())
    }

    /// The bound account's sizes, read from `dir` the first time.
    fn usage<'a>(&self, writes: &'a mut Option<Usage>, dir: &Path) -> AppResult<&'a mut Usage> {
        let account = lock(&self.0.account).clone().ok_or(AppError::StoreUnavailable)?;
        if writes.as_ref().is_none_or(|u| u.account != account.key) {
            *writes = Some(Usage { account: account.key, sizes: scan(dir) });
        }
        writes.as_mut().ok_or(AppError::StoreUnavailable)
    }

    pub fn set<T: Serialize>(&self, key: &str, value: &T) -> AppResult<()> {
        let value = serde_json::to_value(value).map_err(|e| AppError::Internal(e.to_string()))?;
        self.set_value(key, &value)
    }

    pub fn remove(&self, key: &str) -> AppResult<()> {
        let mut writes = lock(&self.0.writes);
        self.remove_locked(&mut writes, key)
    }

    fn remove_locked(&self, writes: &mut Option<Usage>, key: &str) -> AppResult<()> {
        let path = self.file(key)?;
        match std::fs::remove_file(path) {
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(io(&error)),
            _ => {
                if let Some(usage) = writes.as_mut() {
                    usage.sizes.remove(key);
                }
                Ok(())
            }
        }
    }

    /// Sign-out and instance switch: forgets every account's values on this
    /// instance and stops writing until an account is bound again. Other
    /// data of the instance (`folders`' grants) is not the store's to remove.
    pub fn wipe(&self) {
        let mut writes = lock(&self.0.writes);
        self.0.epoch.fetch_add(1, Ordering::SeqCst);
        *writes = None;
        *lock(&self.0.account) = None;
        if let Some(root) = &self.0.root {
            remove_dir(root);
        }
    }
}

fn remove_dir(dir: &Path) {
    match std::fs::remove_dir_all(dir) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => {
            log::warn!("cannot wipe local app data: {:?}", error.kind());
        }
        _ => {}
    }
}

/// The values in an account folder: key → bytes. Leftover temporary files
/// of a crashed write are removed on the way.
fn scan(dir: &Path) -> HashMap<String, u64> {
    let Ok(entries) = std::fs::read_dir(dir) else { return HashMap::new() };
    let mut sizes = HashMap::new();
    for entry in entries.filter_map(Result::ok) {
        let Ok(metadata) = entry.metadata() else { continue };
        if !metadata.is_file() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.ends_with(".json.tmp") {
            let _ = std::fs::remove_file(entry.path());
        } else if let Some(key) = name.strip_suffix(".json") {
            sizes.insert(key.to_owned(), metadata.len());
        }
    }
    sizes
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::folders::tests::TempDir;

    pub fn store_in(dir: &Path) -> AppStore {
        let url = Url::parse("https://kit.example.org/").unwrap_or_else(|_| unreachable!());
        AppStore::new(dir, Some(&url))
    }

    #[test]
    fn keys_are_namespaced_and_plain() {
        assert!(valid_key("settings.notifications"));
        assert!(valid_key("nib.transcript"));
        assert!(valid_key("timer.state-v1"));
        for bad in ["", "plain", ".x", "x.", "a..b", "Settings.x", "a/b.c", "a.b\\c", "a.b/../c"] {
            assert!(!valid_key(bad), "{bad}");
        }
        assert!(!valid_key(&format!("a.{}", "x".repeat(70))));
    }

    #[test]
    fn the_web_view_reaches_only_its_namespaces() {
        assert!(web_may_access("settings.notifications"));
        assert!(web_may_access("nib.transcript"));
        assert!(!web_may_access("inbox.last_seen"));
        assert!(!web_may_access("timer.state"));
        assert!(!web_may_access("settings"));
    }

    #[test]
    fn nothing_is_kept_before_an_account_is_bound() {
        let dir = TempDir::new();
        let store = store_in(&dir.0);
        let code = store.set("settings.notifications", &false).map_err(|e| e.code());
        assert_eq!(code, Err("store_unavailable"));
        assert!(AppStore::new(&dir.0, None).get::<bool>("settings.notifications").is_err());
    }

    #[test]
    fn values_round_trip_and_null_removes() -> AppResult<()> {
        let dir = TempDir::new();
        let store = store_in(&dir.0);
        store.bind_account(store.epoch(), "42", "de");
        assert_eq!(store.get::<bool>(keys::NOTIFICATIONS)?, None);
        store.set(keys::NOTIFICATIONS, &false)?;
        assert_eq!(store.get::<bool>(keys::NOTIFICATIONS)?, Some(false));
        // Another shape reads as unset.
        assert_eq!(store.get::<String>(keys::NOTIFICATIONS)?, None);
        store.set_value(keys::NOTIFICATIONS, &serde_json::Value::Null)?;
        assert_eq!(store.get::<bool>(keys::NOTIFICATIONS)?, None);
        Ok(())
    }

    #[test]
    fn accounts_and_instances_are_kept_apart() -> AppResult<()> {
        let dir = TempDir::new();
        let store = store_in(&dir.0);
        store.bind_account(store.epoch(), "alice", "de");
        store.set(keys::INBOX_LAST_SEEN, &"m-7")?;
        store.bind_account(store.epoch(), "bob", "en");
        assert_eq!(store.get::<String>(keys::INBOX_LAST_SEEN)?, None);
        let other_url = Url::parse("https://other.example.org/").unwrap_or_else(|_| unreachable!());
        let other = AppStore::new(&dir.0, Some(&other_url));
        other.bind_account(other.epoch(), "alice", "de");
        assert_eq!(other.get::<String>(keys::INBOX_LAST_SEEN)?, None);
        store.bind_account(store.epoch(), "alice", "de");
        assert_eq!(store.get::<String>(keys::INBOX_LAST_SEEN)?.as_deref(), Some("m-7"));
        Ok(())
    }

    #[test]
    fn sign_out_wipes_and_unbinds() -> AppResult<()> {
        let dir = TempDir::new();
        let store = store_in(&dir.0);
        store.bind_account(store.epoch(), "alice", "de");
        store.set(keys::INBOX_LAST_SEEN, &"m-7")?;
        store.wipe();
        assert!(!store.is_bound());
        assert!(store.set(keys::INBOX_LAST_SEEN, &"m-8").is_err());
        store.bind_account(store.epoch(), "alice", "de");
        assert_eq!(store.get::<String>(keys::INBOX_LAST_SEEN)?, None);
        Ok(())
    }

    #[test]
    fn a_wipe_leaves_other_instances_and_the_grants() -> AppResult<()> {
        let dir = TempDir::new();
        let store = store_in(&dir.0);
        store.bind_account(store.epoch(), "alice", "de");
        store.set(keys::INBOX_LAST_SEEN, &"m-7")?;
        let url = Url::parse("https://kit.example.org/").unwrap_or_else(|_| unreachable!());
        let grants = dir.0.join(instance_key(&url)).join("grants.json");
        std::fs::write(&grants, b"[]").map_err(|e| io(&e))?;
        let other_url = Url::parse("https://other.example.org/").unwrap_or_else(|_| unreachable!());
        let other = AppStore::new(&dir.0, Some(&other_url));
        other.bind_account(other.epoch(), "alice", "de");
        other.set(keys::INBOX_LAST_SEEN, &"x-1")?;
        store.wipe();
        assert!(!dir.0.join(instance_key(&url)).join("store").exists());
        assert!(grants.exists());
        assert_eq!(other.get::<String>(keys::INBOX_LAST_SEEN)?.as_deref(), Some("x-1"));
        Ok(())
    }

    #[test]
    fn writes_are_atomic_and_capped() -> AppResult<()> {
        let dir = TempDir::new();
        let store = store_in(&dir.0);
        store.bind_account(store.epoch(), "alice", "de");
        store.set("nib.transcript", &"a".repeat(1000))?;
        let folder = store.account_dir()?;
        let names: Vec<_> = std::fs::read_dir(&folder)
            .map_err(|e| io(&e))?
            .filter_map(Result::ok)
            .map(|entry| entry.file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(names, vec!["nib.transcript.json".to_owned()]);
        // A leftover temporary file from a crash does not break reading.
        std::fs::write(folder.join("nib.transcript.json.tmp"), b"{half").map_err(|e| io(&e))?;
        assert_eq!(store.get::<String>("nib.transcript")?.map(|s| s.len()), Some(1000));

        let too_large = "a".repeat(MAX_VALUE_BYTES + 1);
        let code = store.set("nib.transcript", &too_large).map_err(|e| e.code());
        assert_eq!(code, Err("store_full"));
        assert_eq!(store.get::<String>("nib.transcript")?.map(|s| s.len()), Some(1000));
        Ok(())
    }

    #[test]
    fn an_answer_from_before_a_wipe_never_binds() -> AppResult<()> {
        let dir = TempDir::new();
        let store = store_in(&dir.0);
        assert!(store.bind_account(store.epoch(), "alice", "de"));
        store.set(keys::INBOX_LAST_SEEN, &"m-7")?;
        // `/me` asked while alice was signed in ...
        let asked_at = store.epoch();
        // ... she signs out before the answer arrives.
        store.wipe();
        assert!(!store.bind_account(asked_at, "alice", "de"), "the stale answer is refused");
        assert!(!store.is_bound());
        assert_eq!(
            store.set(keys::INBOX_LAST_SEEN, &"m-8").map_err(|e| e.code()),
            Err("store_unavailable")
        );
        // A fresh answer binds again (and finds nothing of before).
        assert!(store.bind_account(store.epoch(), "bob", "en"));
        assert_eq!(store.get::<String>(keys::INBOX_LAST_SEEN)?, None);
        Ok(())
    }

    #[test]
    fn the_number_of_keys_is_capped() -> AppResult<()> {
        let dir = TempDir::new();
        let store = store_in(&dir.0);
        store.bind_account(store.epoch(), "alice", "de");
        for i in 0..MAX_KEYS_PER_ACCOUNT {
            store.set(&format!("ui.k{i}"), &1)?;
        }
        assert_eq!(store.set("ui.onemore", &1).map_err(|e| e.code()), Err("store_full"));
        // An existing key may still change, and removing one makes room.
        store.set("ui.k0", &2)?;
        store.remove("ui.k1")?;
        store.set("ui.onemore", &1)?;
        assert_eq!(store.get::<i32>("ui.onemore")?, Some(1));
        Ok(())
    }

    #[test]
    fn sizes_are_read_from_disk_once_per_account() -> AppResult<()> {
        let dir = TempDir::new();
        let store = store_in(&dir.0);
        store.bind_account(store.epoch(), "alice", "de");
        store.set("ui.a", &"x".repeat(100))?;
        let folder = store.account_dir()?;
        // A value written by an earlier run (and a crash's leftover) counts
        // once the store reads the folder for a newly bound account.
        let big =
            format!("\"{}\"", "b".repeat(usize::try_from(MAX_ACCOUNT_BYTES).unwrap_or(0) - 200));
        std::fs::write(folder.join("ui.big.json"), big).map_err(|e| io(&e))?;
        std::fs::write(folder.join("ui.c.json.tmp"), b"{half").map_err(|e| io(&e))?;
        let fresh = AppStore::new(
            &dir.0,
            Some(&Url::parse("https://kit.example.org/").unwrap_or_else(|_| unreachable!())),
        );
        fresh.bind_account(fresh.epoch(), "alice", "de");
        assert_eq!(fresh.set("ui.d", &"x".repeat(500)).map_err(|e| e.code()), Err("store_full"));
        assert!(!folder.join("ui.c.json.tmp").exists(), "leftovers are cleaned up");
        fresh.remove("ui.big")?;
        fresh.set("ui.d", &"x".repeat(500))?;
        Ok(())
    }

    #[test]
    fn the_account_cap_counts_the_other_values() -> AppResult<()> {
        let dir = TempDir::new();
        let store = store_in(&dir.0);
        store.bind_account(store.epoch(), "alice", "de");
        let chunk = "a".repeat(MAX_VALUE_BYTES - 16);
        let count = usize::try_from(MAX_ACCOUNT_BYTES / MAX_VALUE_BYTES as u64).unwrap_or(8);
        for i in 0..count - 1 {
            store.set(&format!("ui.chunk{i}"), &chunk)?;
        }
        // Replacing an existing value does not count it twice.
        store.set("ui.chunk0", &chunk)?;
        store.set(&format!("ui.chunk{}", count - 1), &chunk)?;
        let code = store.set("ui.onemore", &chunk).map_err(|e| e.code());
        assert_eq!(code, Err("store_full"));
        Ok(())
    }
}
