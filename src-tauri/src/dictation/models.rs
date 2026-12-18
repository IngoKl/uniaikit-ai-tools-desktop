//! The model manager: which catalog models are on this PC, downloading,
//! verifying, unpacking and deleting them.
//!
//! Models are kept once per PC, not per instance or account:
//! `<local data>/speech-models/<sha256>/model/`. The folder is named by the
//! download's SHA-256, so a copy is exactly the bytes a catalog names, two
//! instances that offer the same model share it, and an instance can only
//! use a copy whose hash its own catalog lists. They hold no personal data,
//! so sign-out does not wipe them (it would mean another ~0.7 GB download);
//! „Löschen“ in the settings removes one.
//!
//! A folder counts as installed once `installed.json` exists, written last
//! after the hash check, the unpacking and the file check.
//!
//! Partial downloads (`downloads/<sha256>.part`) are kept for resuming, but
//! pruned ([`ModelManager::prune_downloads`]): at startup those older than
//! [`PART_MAX_AGE`], and whenever a catalog arrives those it does not list.
//!
//! Before a download the free space on the models' volume is checked
//! ([`space_needed`], read with `fs4::available_space`): the rest of the
//! archive, its unpacked copy and [`DISK_MARGIN`]. Too little is refused
//! with `not_enough_disk_space` before a byte is fetched. When the volume
//! cannot be asked, the download goes ahead; a disk that fills up anyway
//! ends it with `model_download_failed`, and the partial file is kept for
//! resuming.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, SystemTime};

use serde::Serialize;

use super::archive;
use super::catalog::{is_sha256, CatalogModel, DictationConfig};
use super::download::{self, Progress};
use super::DictationCode;

const INSTALLED_MARKER: &str = "installed.json";
/// A partial download untouched this long is dropped.
pub const PART_MAX_AGE: Duration = Duration::from_secs(14 * 24 * 60 * 60);

/// Room left free on the volume after a model is in place.
pub const DISK_MARGIN: u64 = 256 * 1024 * 1024;

/// Bytes a model's installation needs on its volume: what is still to be
/// downloaded of the archive (`already` is on disk), the unpacked copy
/// next to it (the ONNX files hardly compress: at most 1.25 times the
/// archive) and [`DISK_MARGIN`].
pub fn space_needed(model_bytes: u64, already: u64) -> u64 {
    let unpacked = model_bytes.saturating_add(model_bytes / 4);
    model_bytes.saturating_sub(already).saturating_add(unpacked).saturating_add(DISK_MARGIN)
}

/// Refuses when the volume has less than `needed` free; an unknown amount
/// (`None`: the volume could not be asked) lets the download try.
pub fn check_space(needed: u64, available: Option<u64>) -> Result<(), DictationCode> {
    match available {
        Some(free) if free < needed => Err(DictationCode::NotEnoughDiskSpace),
        _ => Ok(()),
    }
}

/// A model's state on this PC.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ModelState {
    NotInstalled,
    Downloading,
    /// Downloaded; checking the hash and unpacking.
    Installing,
    Installed,
}

/// A catalog model with its state, for the settings view.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelStatus {
    pub id: String,
    pub label: String,
    pub languages: Vec<String>,
    pub license: String,
    pub bytes: u64,
    pub recommended: bool,
    pub state: ModelState,
    /// Bytes downloaded so far (also of a paused download).
    pub received: u64,
}

#[derive(Clone)]
struct Running {
    cancel: Arc<AtomicBool>,
    state: ModelState,
    received: u64,
}

/// Passes download progress on to the manager and the caller.
struct Report<'a> {
    manager: &'a ModelManager,
    sha: &'a str,
    on_change: &'a (dyn Fn(ModelState, u64) + Send + Sync),
}
impl Progress for Report<'_> {
    fn report(&self, received: u64, _total: u64) {
        self.manager.set_running(self.sha, ModelState::Downloading, received);
        (self.on_change)(ModelState::Downloading, received);
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Managed through [`super::Dictation`].
pub struct ModelManager {
    root: PathBuf,
    running: Mutex<HashMap<String, Running>>,
}

impl ModelManager {
    pub fn new(local_data: &Path) -> Self {
        Self { root: local_data.join("speech-models"), running: Mutex::new(HashMap::new()) }
    }

    fn home(&self, sha: &str) -> Option<PathBuf> {
        // The hash is checked before it becomes a folder name.
        is_sha256(sha).then(|| self.root.join(sha))
    }

    fn part_path(&self, sha: &str) -> PathBuf {
        self.root.join("downloads").join(format!("{sha}.part"))
    }

    /// The unpacked model folder, when the model is installed.
    pub fn installed_dir(&self, model: &CatalogModel) -> Option<PathBuf> {
        let home = self.home(&model.sha256)?;
        home.join(INSTALLED_MARKER).is_file().then(|| home.join("model"))
    }

    pub fn is_installed(&self, model: &CatalogModel) -> bool {
        self.installed_dir(model).is_some()
    }

    /// Every usable catalog model with its state.
    pub fn statuses(&self, config: &DictationConfig) -> Vec<ModelStatus> {
        let running = lock(&self.running).clone();
        config
            .usable_models()
            .map(|model| {
                let (state, received) = match running.get(&model.sha256) {
                    Some(run) => (run.state, run.received),
                    None if self.is_installed(model) => (ModelState::Installed, model.bytes),
                    None => (
                        ModelState::NotInstalled,
                        fs::metadata(self.part_path(&model.sha256)).map(|m| m.len()).unwrap_or(0),
                    ),
                };
                ModelStatus {
                    id: model.id.clone(),
                    label: model.label.clone(),
                    languages: model.languages.clone(),
                    license: model.license.clone(),
                    bytes: model.bytes,
                    recommended: model.recommended,
                    state,
                    received,
                }
            })
            .collect()
    }

    fn set_running(&self, sha: &str, state: ModelState, received: u64) {
        if let Some(run) = lock(&self.running).get_mut(sha) {
            run.state = state;
            run.received = received;
        }
    }

    /// Downloads (resuming), verifies and unpacks a model. `on_change` is
    /// called with every progress step.
    pub async fn install(
        &self,
        model: &CatalogModel,
        on_change: &(dyn Fn(ModelState, u64) + Send + Sync),
    ) -> Result<(), DictationCode> {
        let url = model.https_url().ok_or(DictationCode::ModelUnknown)?;
        let home = self.home(&model.sha256).ok_or(DictationCode::ModelUnknown)?;
        if self.is_installed(model) {
            return Ok(());
        }
        let cancel = Arc::new(AtomicBool::new(false));
        {
            let mut running = lock(&self.running);
            if running.contains_key(&model.sha256) {
                return Err(DictationCode::ModelBusy);
            }
            running.insert(
                model.sha256.clone(),
                Running { cancel: cancel.clone(), state: ModelState::Downloading, received: 0 },
            );
        }
        let result = self.install_inner(model, &url, &home, &cancel, on_change).await;
        lock(&self.running).remove(&model.sha256);
        result
    }

    async fn install_inner(
        &self,
        model: &CatalogModel,
        url: &url::Url,
        home: &Path,
        cancel: &AtomicBool,
        on_change: &(dyn Fn(ModelState, u64) + Send + Sync),
    ) -> Result<(), DictationCode> {
        let part = self.part_path(&model.sha256);
        if let Some(parent) = part.parent() {
            fs::create_dir_all(parent).map_err(|_| DictationCode::ModelDownloadFailed)?;
        }
        let already = fs::metadata(&part).map(|m| m.len()).unwrap_or(0);
        let available = match fs4::available_space(&self.root) {
            Ok(free) => Some(free),
            Err(error) => {
                log::info!("the free space for a model is unknown: {}", error.kind());
                None
            }
        };
        check_space(space_needed(model.bytes, already), available)?;
        let report = Report { manager: self, sha: &model.sha256, on_change };
        download::download(url, &part, model.bytes, cancel, &report).await?;

        self.set_running(&model.sha256, ModelState::Installing, model.bytes);
        on_change(ModelState::Installing, model.bytes);
        let (part, home, sha) = (part.clone(), home.to_path_buf(), model.sha256.clone());
        let meta =
            serde_json::json!({ "id": model.id, "sha256": model.sha256, "engine": model.engine });
        tauri::async_runtime::spawn_blocking(move || finish_install(&part, &home, &sha, &meta))
            .await
            .map_err(|_| DictationCode::ModelDownloadFailed)??;
        on_change(ModelState::Installed, model.bytes);
        Ok(())
    }

    /// Stops a running download; what arrived is kept for resuming.
    pub fn cancel(&self, model: &CatalogModel) {
        if let Some(run) = lock(&self.running).get(&model.sha256) {
            run.cancel.store(true, Ordering::Relaxed);
        }
    }

    /// Deletes partial downloads nobody will resume: any whose hash is not
    /// in `keep` (when a catalog is given), and any older than `max_age`.
    /// Downloads that are running stay.
    pub fn prune_downloads(&self, keep: Option<&[&str]>, max_age: Duration) {
        let Ok(entries) = fs::read_dir(self.root.join("downloads")) else { return };
        let running = lock(&self.running).keys().cloned().collect::<Vec<_>>();
        let now = SystemTime::now();
        for entry in entries.filter_map(Result::ok) {
            let name = entry.file_name().to_string_lossy().into_owned();
            let Some(sha) = name.strip_suffix(".part") else { continue };
            if running.iter().any(|r| r == sha) {
                continue;
            }
            let listed = keep.is_none_or(|keep| keep.contains(&sha));
            let age = entry
                .metadata()
                .and_then(|m| m.modified())
                .ok()
                .and_then(|modified| now.duration_since(modified).ok())
                .unwrap_or_default();
            if !listed || age > max_age {
                let _ = fs::remove_file(entry.path());
            }
        }
    }

    /// Removes a model and any partial download of it.
    pub fn delete(&self, model: &CatalogModel) -> Result<(), DictationCode> {
        if lock(&self.running).contains_key(&model.sha256) {
            return Err(DictationCode::ModelBusy);
        }
        let home = self.home(&model.sha256).ok_or(DictationCode::ModelUnknown)?;
        // The marker first: a half-deleted folder never counts as installed.
        let _ = fs::remove_file(home.join(INSTALLED_MARKER));
        if home.exists() {
            fs::remove_dir_all(&home).map_err(|_| DictationCode::ModelDeleteFailed)?;
        }
        let _ = fs::remove_file(self.part_path(&model.sha256));
        Ok(())
    }
}

/// Verifies the download, unpacks it next to its final place, checks the
/// files, then moves it into place and writes the marker. A bad download is
/// deleted, so the next attempt starts fresh.
fn finish_install(
    part: &Path,
    home: &Path,
    sha: &str,
    meta: &serde_json::Value,
) -> Result<(), DictationCode> {
    if let Err(code) = archive::verify_sha256(part, sha) {
        let _ = fs::remove_file(part);
        return Err(code);
    }
    let staging = home.join("model.partial");
    let target = home.join("model");
    for stale in [&staging, &target] {
        if stale.exists() {
            fs::remove_dir_all(stale).map_err(|_| DictationCode::ModelDownloadFailed)?;
        }
    }
    let unpacked =
        archive::unpack_tar_bz2(part, &staging).and_then(|()| archive::transducer_files(&staging));
    if let Err(code) = unpacked {
        let _ = fs::remove_dir_all(&staging);
        let _ = fs::remove_file(part);
        return Err(code);
    }
    fs::rename(&staging, &target).map_err(|_| DictationCode::ModelDownloadFailed)?;
    let marker = serde_json::to_vec_pretty(meta).unwrap_or_default();
    fs::write(home.join(INSTALLED_MARKER), marker)
        .map_err(|_| DictationCode::ModelDownloadFailed)?;
    let _ = fs::remove_file(part);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dictation::archive::tests::{model_files, tar_bz2};
    use crate::dictation::catalog::tests::{config, model};
    use crate::folders::tests::TempDir;
    use sha2::{Digest, Sha256};

    fn hex(bytes: &[u8]) -> String {
        archive::hex(&Sha256::digest(bytes))
    }

    #[test]
    fn a_download_needs_the_rest_the_unpacked_copy_and_a_margin() {
        const MB: u64 = 1024 * 1024;
        assert_eq!(space_needed(640 * MB, 0), 640 * MB + 800 * MB + DISK_MARGIN);
        assert_eq!(
            space_needed(640 * MB, 600 * MB),
            40 * MB + 800 * MB + DISK_MARGIN,
            "a resumed download counts what is already there"
        );
        assert_eq!(space_needed(u64::MAX, 0), u64::MAX, "no overflow");
    }

    #[test]
    fn too_little_free_space_is_refused_before_downloading() {
        let needed = space_needed(1000, 0);
        assert_eq!(check_space(needed, Some(needed - 1)), Err(DictationCode::NotEnoughDiskSpace));
        assert_eq!(check_space(needed, Some(needed)), Ok(()));
        assert_eq!(check_space(needed, None), Ok(()), "unknown: try");
        let dir = TempDir::new();
        let free = fs4::available_space(&dir.0).ok();
        assert!(free.is_some_and(|free| free > 0), "the volume can be asked");
    }

    /// A catalog model whose hash matches `bytes`, with the download already in place.
    fn downloaded(manager: &ModelManager, bytes: &[u8]) -> CatalogModel {
        let mut m = model("parakeet", true);
        m.sha256 = hex(bytes);
        m.bytes = bytes.len() as u64;
        let part = manager.part_path(&m.sha256);
        let _ = fs::create_dir_all(part.parent().unwrap_or(Path::new(".")));
        let _ = fs::write(part, bytes);
        m
    }

    fn finish(manager: &ModelManager, m: &CatalogModel) -> Result<(), DictationCode> {
        let home = manager.home(&m.sha256).ok_or(DictationCode::ModelUnknown)?;
        finish_install(&manager.part_path(&m.sha256), &home, &m.sha256, &serde_json::json!({}))
    }

    #[test]
    fn a_verified_download_is_installed_and_listed() {
        let dir = TempDir::new();
        let manager = ModelManager::new(&dir.0);
        let m = downloaded(&manager, &tar_bz2("top", &model_files()));
        let catalog = config(vec![m.clone()]);
        assert_eq!(manager.statuses(&catalog)[0].state, ModelState::NotInstalled);
        assert_eq!(
            manager.statuses(&catalog)[0].received,
            m.bytes,
            "a paused download shows its progress"
        );
        assert_eq!(finish(&manager, &m), Ok(()));
        assert!(manager.installed_dir(&m).is_some_and(|d| d.join("tokens.txt").is_file()));
        assert_eq!(manager.statuses(&catalog)[0].state, ModelState::Installed);
        assert!(!manager.part_path(&m.sha256).exists(), "the archive is removed");

        assert_eq!(manager.delete(&m), Ok(()));
        assert!(!manager.is_installed(&m));
        assert!(!dir.0.join("speech-models").join(&m.sha256).exists());
    }

    #[test]
    fn a_download_with_the_wrong_hash_is_thrown_away() {
        let dir = TempDir::new();
        let manager = ModelManager::new(&dir.0);
        let mut m = downloaded(&manager, &tar_bz2("top", &model_files()));
        let part = manager.part_path(&m.sha256);
        let wrong = "0".repeat(64);
        let wrong_part = manager.part_path(&wrong);
        let _ = fs::rename(&part, &wrong_part);
        m.sha256 = wrong;
        assert_eq!(finish(&manager, &m), Err(DictationCode::ModelChecksumMismatch));
        assert!(!manager.is_installed(&m));
        assert!(!wrong_part.exists());
    }

    #[test]
    fn an_archive_without_the_model_files_is_not_installed() {
        let dir = TempDir::new();
        let manager = ModelManager::new(&dir.0);
        let m = downloaded(&manager, &tar_bz2("top", &[("README.md", b"hi")]));
        assert_eq!(finish(&manager, &m), Err(DictationCode::ModelInvalidArchive));
        assert!(!manager.is_installed(&m));
    }

    #[test]
    fn partial_downloads_not_in_the_catalog_or_too_old_are_pruned() -> std::io::Result<()> {
        let dir = TempDir::new();
        let manager = ModelManager::new(&dir.0);
        let (listed, orphan, busy) = ("a".repeat(64), "b".repeat(64), "c".repeat(64));
        for sha in [&listed, &orphan, &busy] {
            let part = manager.part_path(sha);
            fs::create_dir_all(part.parent().unwrap_or(Path::new(".")))?;
            fs::write(part, b"x")?;
        }
        lock(&manager.running).insert(
            busy.clone(),
            Running { cancel: Arc::default(), state: ModelState::Downloading, received: 1 },
        );
        // Startup: nothing is old yet.
        manager.prune_downloads(None, PART_MAX_AGE);
        assert!(manager.part_path(&orphan).exists());
        // A catalog arrives that lists only `listed`.
        manager.prune_downloads(Some(&[listed.as_str()]), PART_MAX_AGE);
        assert!(manager.part_path(&listed).exists());
        assert!(!manager.part_path(&orphan).exists());
        assert!(manager.part_path(&busy).exists(), "a running download stays");
        // Old parts go even when listed.
        manager.prune_downloads(Some(&[listed.as_str()]), Duration::ZERO);
        std::thread::sleep(Duration::from_millis(20));
        manager.prune_downloads(Some(&[listed.as_str()]), Duration::from_millis(1));
        assert!(!manager.part_path(&listed).exists());
        Ok(())
    }

    #[test]
    fn a_malformed_hash_never_becomes_a_folder() {
        let dir = TempDir::new();
        let manager = ModelManager::new(&dir.0);
        let mut m = model("x", false);
        m.sha256 = "../../evil".into();
        assert!(manager.home(&m.sha256).is_none());
        assert!(!manager.is_installed(&m));
        assert_eq!(manager.delete(&m), Err(DictationCode::ModelUnknown));
    }
}
