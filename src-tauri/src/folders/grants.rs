//! The folders the person granted, kept per instance and account in
//! `grants/<account key>.json`.
//!
//! Only the signed-in account's grants are listed, used or changed, so the
//! next person on this PC neither sees nor uses the last one's folders. The
//! file stays when they sign out: back again, they find them.
//!
//! A grant holds the folder's canonical path; the web view and the platform
//! only ever see its id and label. Some folders are never grantable: a
//! drive root, the profile folder or anything above it, and anything under
//! Windows, the program folders, `ProgramData` or `AppData` (which also holds
//! this app's own data).

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};

use base64::Engine;
use serde::{Deserialize, Serialize};

use super::LocalFolderGrant;
use crate::error::{AppError, AppResult};
use crate::store::AppStore;

const GRANTS_DIR: &str = "grants";
/// More grants than anyone uses; keeps the file and the dialog list small.
const MAX_GRANTS: usize = 64;

#[derive(Clone, Debug, Serialize, Deserialize)]
struct StoredGrant {
    grant: String,
    label: String,
    writable: bool,
    path: PathBuf,
}

impl StoredGrant {
    fn public(&self) -> LocalFolderGrant {
        LocalFolderGrant {
            grant: self.grant.clone(),
            label: self.label.clone(),
            writable: self.writable,
        }
    }
}

/// A grant as the tools use it: the canonical root and whether it may change.
#[derive(Clone, Debug)]
pub struct GrantRoot {
    pub root: PathBuf,
    pub writable: bool,
}

/// The places never granted, read from the environment.
pub struct DenyList {
    /// Never granted, nor anything above them.
    pub exact_or_above: Vec<PathBuf>,
    /// Never granted, nor anything under them.
    pub at_or_below: Vec<PathBuf>,
}

impl DenyList {
    pub fn from_env(app_dirs: &[PathBuf]) -> Self {
        let env = |name: &str| std::env::var_os(name).map(PathBuf::from);
        let canonical = |path: PathBuf| std::fs::canonicalize(&path).unwrap_or(path);
        let profile = env("USERPROFILE");
        let mut at_or_below: Vec<PathBuf> = [
            "SystemRoot",
            "windir",
            "ProgramFiles",
            "ProgramFiles(x86)",
            "ProgramW6432",
            "ProgramData",
            "APPDATA",
            "LOCALAPPDATA",
        ]
        .iter()
        .filter_map(|name| env(name))
        .chain(profile.iter().map(|p| p.join("AppData")))
        .chain(app_dirs.iter().cloned())
        .map(canonical)
        .collect();
        at_or_below.dedup();
        Self { exact_or_above: profile.into_iter().map(canonical).collect(), at_or_below }
    }

    /// Whether `path` (canonical) may be granted.
    pub fn allows(&self, path: &Path) -> bool {
        let is_root = path.parent().is_none() || path.components().count() <= 2;
        !is_root
            && !self.exact_or_above.iter().any(|denied| denied.starts_with(path))
            && !self.at_or_below.iter().any(|denied| path.starts_with(denied))
    }
}

pub struct Grants {
    dir: PathBuf,
    /// Knows the signed-in account.
    store: AppStore,
    lock: Mutex<()>,
    /// Set when a damaged file was set aside; read once by [`Grants::take_reset`].
    reset: AtomicBool,
}

impl Grants {
    /// The grants of whoever `store` is bound to.
    pub fn new(instance_dir: &Path, store: AppStore) -> Self {
        Self {
            dir: instance_dir.join(GRANTS_DIR),
            store,
            lock: Mutex::new(()),
            reset: AtomicBool::new(false),
        }
    }

    /// The signed-in account's file. Asked once per call: whoever signs in
    /// meanwhile is not handed what was read for somebody else.
    fn file(&self) -> AppResult<PathBuf> {
        let account = self.store.account().ok_or(AppError::StoreUnavailable)?;
        Ok(self.dir.join(format!("{}.json", account.key())))
    }

    /// One reader or writer of the files at a time. A panic while the
    /// lock was held leaves nothing half-done in memory (the file is the
    /// state), so a poisoned lock is simply taken over.
    fn locked(&self) -> MutexGuard<'_, ()> {
        self.lock.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Whether the grants were lost to a damaged file since this was last
    /// asked: `true` once, so the person is told once.
    pub fn take_reset(&self) -> bool {
        self.reset.swap(false, Ordering::SeqCst)
    }

    /// Where a damaged `file` goes: `….json.damaged`, or a numbered name
    /// when an earlier one is there, so a second damage never overwrites the
    /// first copy.
    fn aside_name(file: &Path) -> PathBuf {
        let first = file.with_extension("json.damaged");
        if !first.exists() {
            return first;
        }
        (2..1000)
            .map(|n| file.with_extension(format!("json.damaged-{n}")))
            .find(|candidate| !candidate.exists())
            .unwrap_or(first)
    }

    /// The grants in `file`. No file is no grants. A file that cannot be read
    /// is an error, so the next `add` never overwrites grants that are only
    /// out of reach for a moment. A file that is not valid JSON is moved
    /// aside (`….json.damaged`, numbered when one is there already) and
    /// counts as empty: the person grants the folders again, and the damaged
    /// copy stays for a manual rescue. [`Grants::take_reset`] lets the UI tell them.
    fn load(&self, file: &Path) -> AppResult<Vec<StoredGrant>> {
        let bytes = match std::fs::read(file) {
            Ok(bytes) => bytes,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(e) => return Err(AppError::FileReadFailed(e.to_string())),
        };
        serde_json::from_slice(&bytes).or_else(|e| {
            let aside = Self::aside_name(file);
            log::error!("the folder grants are damaged ({e}); keeping them as {}", aside.display());
            std::fs::rename(file, &aside).map_err(|e| AppError::FileWriteFailed(e.to_string()))?;
            self.reset.store(true, Ordering::SeqCst);
            Ok(Vec::new())
        })
    }

    /// Writes through a temporary file, so a crash never leaves half a file
    /// (which would read as "no grants").
    fn save(&self, file: &Path, grants: &[StoredGrant]) -> AppResult<()> {
        let failed = |e: std::io::Error| AppError::FileWriteFailed(e.to_string());
        std::fs::create_dir_all(&self.dir).map_err(failed)?;
        let json =
            serde_json::to_vec_pretty(grants).map_err(|e| AppError::Internal(e.to_string()))?;
        let temporary = file.with_extension("json.tmp");
        std::fs::write(&temporary, json).map_err(failed)?;
        std::fs::rename(&temporary, file).map_err(failed)
    }

    pub fn list(&self) -> Vec<LocalFolderGrant> {
        let _guard = self.locked();
        self.file().and_then(|file| self.load(&file)).map_or_else(
            |e| {
                log::warn!("the folder grants cannot be listed: {e}");
                Vec::new()
            },
            |grants| grants.iter().map(StoredGrant::public).collect(),
        )
    }

    /// Keeps a grant for `path`; the same folder again keeps its id and
    /// takes the new `writable`.
    pub fn add(&self, path: &Path, writable: bool, deny: &DenyList) -> AppResult<LocalFolderGrant> {
        let canonical = std::fs::canonicalize(path).map_err(|_| AppError::FolderNotAllowed)?;
        if !canonical.is_dir() || !deny.allows(&canonical) {
            return Err(AppError::FolderNotAllowed);
        }
        let _guard = self.locked();
        let file = self.file()?;
        let mut grants = self.load(&file)?;
        if let Some(existing) = grants.iter_mut().find(|g| g.path == canonical) {
            existing.writable = writable;
            let public = existing.public();
            self.save(&file, &grants)?;
            return Ok(public);
        }
        if grants.len() >= MAX_GRANTS {
            return Err(AppError::InvalidArgument("too many folders".into()));
        }
        let label = canonical
            .file_name()
            .map_or_else(|| "Ordner".to_owned(), |name| name.to_string_lossy().into_owned());
        let stored = StoredGrant { grant: new_id(), label, writable, path: canonical };
        let public = stored.public();
        grants.push(stored);
        self.save(&file, &grants)?;
        Ok(public)
    }

    pub fn remove(&self, grant: &str) -> AppResult<()> {
        let _guard = self.locked();
        let file = self.file()?;
        let mut grants = self.load(&file)?;
        let before = grants.len();
        grants.retain(|g| g.grant != grant);
        if grants.len() == before {
            return Ok(());
        }
        self.save(&file, &grants)
    }

    /// The canonical root of `grant`, re-checked: a folder that moved,
    /// vanished or became a link elsewhere is no longer the grant.
    pub fn root(&self, grant: &str) -> Option<GrantRoot> {
        let _guard = self.locked();
        let stored = self.load(&self.file().ok()?).ok()?.into_iter().find(|g| g.grant == grant)?;
        let canonical = std::fs::canonicalize(&stored.path).ok()?;
        (canonical == stored.path && canonical.is_dir())
            .then_some(GrantRoot { root: canonical, writable: stored.writable })
    }
}

/// 16 random bytes, URL-safe base64: 22 characters of `[A-Za-z0-9_-]`.
fn new_id() -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(rand::random::<[u8; 16]>())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::folders::tests::TempDir;
    use crate::store::tests::store_in;

    fn no_denials() -> DenyList {
        DenyList { exact_or_above: vec![], at_or_below: vec![] }
    }

    fn sign_in(store: &AppStore, user: &str) {
        assert!(store.bind_account(store.epoch(), user, "de"));
    }

    /// The grants under `data` with somebody signed in, and their file (not
    /// there yet).
    fn signed_in(data: &TempDir) -> (Grants, PathBuf) {
        let store = store_in(&data.0);
        sign_in(&store, "alice");
        let grants = Grants::new(&data.0, store);
        let Ok(file) = grants.file() else { panic!("nobody is signed in") };
        std::fs::create_dir_all(&grants.dir).unwrap_or_default();
        (grants, file)
    }

    #[test]
    fn a_grant_is_its_accounts_alone_and_outlives_signing_out() {
        let data = TempDir::new();
        let folder = TempDir::new();
        let store = store_in(&data.0);
        let grants = Grants::new(&data.0, store.clone());
        assert!(matches!(
            grants.add(&folder.0, true, &no_denials()),
            Err(AppError::StoreUnavailable)
        ));
        sign_in(&store, "alice");
        let Ok(added) = grants.add(&folder.0, true, &no_denials()) else { panic!("add failed") };

        // What signing out does.
        store.wipe();
        assert!(grants.list().is_empty());
        assert!(grants.root(&added.grant).is_none());

        sign_in(&store, "bob");
        assert!(grants.list().is_empty());
        assert!(grants.root(&added.grant).is_none(), "an id alone opens nothing");
        assert!(grants.remove(&added.grant).is_ok());

        store.wipe();
        sign_in(&store, "alice");
        assert_eq!(grants.list(), vec![added.clone()]);
        assert!(grants.root(&added.grant).is_some());
    }

    #[test]
    fn keeps_grants_by_id_and_label() {
        let data = TempDir::new();
        let folder = TempDir::new();
        let (grants, _) = signed_in(&data);
        let added = grants.add(&folder.0, false, &no_denials());
        let Ok(added) = added else { panic!("add failed") };
        assert_eq!(added.grant.len(), 22);
        assert!(added.grant.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-'));
        assert!(added.label.starts_with("uniaikit-folders-"));
        assert_eq!(grants.list(), vec![added.clone()]);

        let again = grants.add(&folder.0, true, &no_denials()).ok();
        assert_eq!(again.as_ref().map(|g| (&g.grant, g.writable)), Some((&added.grant, true)));
        assert_eq!(grants.root(&added.grant).map(|r| r.writable), Some(true));

        assert!(grants.remove(&added.grant).is_ok());
        assert!(grants.root(&added.grant).is_none());
        assert!(grants.list().is_empty());
    }

    #[test]
    fn a_damaged_file_is_kept_aside_and_not_overwritten() {
        let data = TempDir::new();
        let folder = TempDir::new();
        let (grants, file) = signed_in(&data);
        std::fs::write(&file, b"[{\"grant\": \"a\", ").unwrap_or_default();

        // Nothing is granted, but the damaged file is not lost.
        assert!(grants.list().is_empty());
        let aside = file.with_extension("json.damaged");
        assert_eq!(std::fs::read(&aside).ok().as_deref(), Some(&b"[{\"grant\": \"a\", "[..]));

        let Ok(added) = grants.add(&folder.0, true, &no_denials()) else { panic!("add failed") };
        assert_eq!(grants.list(), vec![added]);
        assert!(aside.exists());
    }

    #[test]
    fn a_second_damaged_file_does_not_overwrite_the_first_copy() {
        let data = TempDir::new();
        let (grants, file) = signed_in(&data);
        std::fs::write(&file, b"first").unwrap_or_default();
        assert!(grants.list().is_empty());
        std::fs::write(&file, b"second").unwrap_or_default();
        assert!(grants.list().is_empty());
        std::fs::write(&file, b"third").unwrap_or_default();
        assert!(grants.list().is_empty());

        let read = |extension: &str| std::fs::read(file.with_extension(extension)).ok();
        assert_eq!(read("json.damaged").as_deref(), Some(&b"first"[..]));
        assert_eq!(read("json.damaged-2").as_deref(), Some(&b"second"[..]));
        assert_eq!(read("json.damaged-3").as_deref(), Some(&b"third"[..]));
    }

    #[test]
    fn the_person_is_told_once_that_the_grants_were_reset() {
        let data = TempDir::new();
        let (grants, file) = signed_in(&data);
        assert!(!grants.take_reset());

        std::fs::write(&file, b"{").unwrap_or_default();
        assert!(grants.list().is_empty());
        assert!(grants.take_reset());
        assert!(!grants.take_reset());

        // A missing file is not damage.
        assert!(grants.list().is_empty());
        assert!(!grants.take_reset());
    }

    #[test]
    fn an_unreadable_file_is_an_error_and_is_not_overwritten() {
        let data = TempDir::new();
        let folder = TempDir::new();
        let (grants, file) = signed_in(&data);
        // A directory where the file belongs: reading it fails, it is not "no grants".
        std::fs::create_dir(&file).unwrap_or_default();

        assert!(matches!(
            grants.add(&folder.0, false, &no_denials()),
            Err(AppError::FileReadFailed(_))
        ));
        assert!(matches!(grants.remove("x"), Err(AppError::FileReadFailed(_))));
        assert!(grants.list().is_empty());
        assert!(file.is_dir());
    }

    #[test]
    fn refuses_denied_places() {
        let parent = TempDir::new();
        let profile = parent.canonical().join("profile");
        let appdata = profile.join("AppData");
        let docs = profile.join("Dokumente");
        for dir in [&appdata.join("Local").join("x"), &docs] {
            std::fs::create_dir_all(dir).unwrap_or_default();
        }
        let deny =
            DenyList { exact_or_above: vec![profile.clone()], at_or_below: vec![appdata.clone()] };
        assert!(deny.allows(&docs));
        assert!(!deny.allows(&profile));
        assert!(!deny.allows(&parent.canonical()));
        assert!(!deny.allows(&appdata));
        assert!(!deny.allows(&appdata.join("Local").join("x")));
        let root = parent.canonical().ancestors().last().map(Path::to_path_buf);
        assert!(root.is_some_and(|r| !no_denials().allows(&r)));

        let data = TempDir::new();
        let (grants, _) = signed_in(&data);
        assert!(matches!(grants.add(&appdata, true, &deny), Err(AppError::FolderNotAllowed)));
        assert!(grants.add(&docs, true, &deny).is_ok());
    }
}
