//! Folders for tools that take files (docs/architecture.md#tool-folders).
//!
//! The person picks an input folder, the app sends its files to a tool run,
//! and the result files the server returns are written into an output
//! folder. The web view never names a path: a folder is picked in a dialog
//! the core shows (`tool_folder_pick`) and from then on is an opaque token.
//! Listing and reading are relative to the input folder and checked on every
//! call; the output file's name comes from the server and is made safe before
//! it is joined onto the output folder ([`files::Saves::remember_result`],
//! which also refuses a type that runs when opened).
//! The write itself is the save path's ([`files::Saves`]): never overwrites,
//! numbers an existing name. Originals are only read, never moved or deleted.
//!
//! The last folders per tool are kept in the local store under the core's
//! own `toolfolders.*` keys (the web view cannot read them) and are wiped
//! with the rest of it on sign-out.

use std::fs;
use std::io::{self, Read};
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};
use crate::store::AppStore;

/// Folders that stay picked at once; past this the oldest are forgotten.
const MAX_PICKED: usize = 64;
/// Files listed at most; the rest is reported as `truncated`.
pub const MAX_LISTED: usize = 5000;
/// Deepest subfolder level listed.
const MAX_DEPTH: usize = 8;
/// Largest file the core reads for a run; the platform's own limit is far lower.
pub const MAX_READ_BYTES: u64 = 256 * 1024 * 1024;
const MAX_KEY_NAME_CHARS: usize = 40;

/// Which folder of a tool the person picks.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Role {
    Input,
    Output,
}

/// A picked folder as the web view sees it: a token and a path to show.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PickedFolder {
    pub token: String,
    /// The path as the person knows it; display only, never sent back.
    pub path: String,
    pub name: String,
}

/// The folders remembered for a tool that still exist.
#[derive(Debug, Default, Serialize)]
pub struct Remembered {
    pub input: Option<PickedFolder>,
    pub output: Option<PickedFolder>,
}

/// One file of a listing; `path` is relative to the folder, with `/`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ListedFile {
    pub path: String,
    pub name: String,
    pub size: u64,
}

/// Why a file was left out of a listing.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SkipReason {
    /// A link (shortcut, junction): never followed.
    Link,
    /// The folder or file could not be read.
    Unreadable,
    /// A subfolder below [`MAX_DEPTH`] levels: not searched.
    TooDeep,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SkippedEntry {
    pub path: String,
    pub reason: SkipReason,
}

/// What a folder holds for a tool.
#[derive(Debug, Default, PartialEq, Eq, Serialize)]
pub struct Listing {
    pub files: Vec<ListedFile>,
    pub skipped: Vec<SkippedEntry>,
    /// Files of another type, hidden or temporary files: not listed, only counted.
    pub ignored: u32,
    /// More than [`MAX_LISTED`] files; the listing stops there.
    pub truncated: bool,
}

/// How the output folder lies to the input folder.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Relation {
    Apart,
    /// The same folder: refused.
    Same,
    /// The output lies inside the input: allowed with a warning (the next
    /// run would find the results among the originals).
    Inside,
    /// The input lies inside the output: harmless.
    Contains,
}

/// The folders picked this session, by token.
#[derive(Default)]
pub struct ToolFolders {
    picked: Mutex<Vec<(String, PathBuf)>>,
}

impl ToolFolders {
    /// Keeps `path` and returns what the web view may know. The same folder
    /// keeps its token, so a re-pick does not invalidate what the UI holds.
    pub fn register(&self, path: &Path) -> AppResult<PickedFolder> {
        let mut picked =
            self.picked.lock().map_err(|_| AppError::Internal("folder state poisoned".into()))?;
        let token =
            if let Some((token, _)) = picked.iter().find(|(_, known)| known.as_path() == path) {
                token.clone()
            } else {
                if picked.len() >= MAX_PICKED {
                    picked.remove(0);
                }
                let token = random_token();
                picked.push((token.clone(), path.to_path_buf()));
                token
            };
        Ok(PickedFolder { token, name: folder_name(path), path: display_path(path) })
    }

    /// The folder behind `token`, which must still be a folder.
    pub fn dir(&self, token: &str) -> AppResult<PathBuf> {
        let picked =
            self.picked.lock().map_err(|_| AppError::Internal("folder state poisoned".into()))?;
        let path = picked
            .iter()
            .find(|(known, _)| known == token)
            .map(|(_, path)| path.clone())
            .ok_or(AppError::ToolFolderUnknown)?;
        if path.is_dir() {
            Ok(path)
        } else {
            Err(AppError::ToolFolderUnknown)
        }
    }
}

fn random_token() -> String {
    use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
    use rand::RngCore;
    let mut bytes = [0u8; 16];
    rand::rng().fill_bytes(&mut bytes);
    URL_SAFE_NO_PAD.encode(bytes)
}

fn folder_name(path: &Path) -> String {
    path.file_name().map_or_else(|| display_path(path), |name| name.to_string_lossy().into_owned())
}

/// The path without Windows' `\\?\` prefix, for the person to read.
fn display_path(path: &Path) -> String {
    let text = path.to_string_lossy();
    text.strip_prefix(r"\\?\").unwrap_or(&text).to_owned()
}

// ---- Remembered folders ---------------------------------------------------------

/// The store key of a tool: `toolfolders.<tool id, made plain>`.
pub fn store_key(tool_id: &str) -> String {
    let name: String = tool_id
        .to_ascii_lowercase()
        .chars()
        .map(|c| if c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' { c } else { '_' })
        .take(MAX_KEY_NAME_CHARS)
        .collect();
    format!("toolfolders.{}", if name.is_empty() { "tool" } else { &name })
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct SavedFolders {
    input: Option<String>,
    output: Option<String>,
}

/// Keeps `path` as the tool's last folder for `role`.
pub fn remember(store: &AppStore, tool_id: &str, role: Role, path: &Path) -> AppResult<()> {
    let key = store_key(tool_id);
    let mut saved: SavedFolders = store.read(&key).unwrap_or_default();
    let text = Some(path.to_string_lossy().into_owned());
    match role {
        Role::Input => saved.input = text,
        Role::Output => saved.output = text,
    }
    store.set(&key, &saved)
}

/// The tool's last folders that are still folders on disk.
pub fn remembered_paths(store: &AppStore, tool_id: &str) -> (Option<PathBuf>, Option<PathBuf>) {
    let saved: SavedFolders = store.read(&store_key(tool_id)).unwrap_or_default();
    let existing = |text: Option<String>| text.map(PathBuf::from).filter(|path| path.is_dir());
    (existing(saved.input), existing(saved.output))
}

// ---- Listing and reading --------------------------------------------------------

/// Names that are never the person's documents.
fn is_noise(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    name.starts_with('.')
        || name.starts_with("~$")
        || lower == "thumbs.db"
        || lower == "desktop.ini"
}

#[cfg(windows)]
fn is_hidden(metadata: &fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    const HIDDEN: u32 = 0x2;
    const SYSTEM: u32 = 0x4;
    metadata.file_attributes() & (HIDDEN | SYSTEM) != 0
}

#[cfg(not(windows))]
fn is_hidden(_metadata: &fs::Metadata) -> bool {
    false
}

fn extension_of(name: &str) -> String {
    name.rfind('.')
        .filter(|dot| *dot > 0)
        .map_or_else(String::new, |dot| name[dot..].to_lowercase())
}

/// Lists the files of `root` (its subfolders too when `recursive`) whose
/// extension is in `extensions` (`".pdf"`; empty: every file). Links are not
/// followed, hidden and temporary files are only counted.
pub fn list_folder(root: &Path, recursive: bool, extensions: &[String]) -> AppResult<Listing> {
    let root =
        fs::canonicalize(root).map_err(|error| AppError::FileReadFailed(error.to_string()))?;
    let wanted: Vec<String> = extensions.iter().map(|e| e.to_lowercase()).collect();
    let mut listing = Listing::default();
    walk(&root, &root, "", recursive, &wanted, 0, &mut listing)?;
    Ok(listing)
}

fn walk(
    root: &Path,
    dir: &Path,
    prefix: &str,
    recursive: bool,
    wanted: &[String],
    depth: usize,
    listing: &mut Listing,
) -> AppResult<()> {
    let entries = fs::read_dir(dir).map_err(|error| AppError::FileReadFailed(error.to_string()));
    let mut entries: Vec<_> = match entries {
        Ok(entries) => entries.filter_map(Result::ok).collect(),
        // The picked folder itself cannot be read: that is an error; a
        // subfolder is only skipped.
        Err(error) if depth == 0 => return Err(error),
        Err(_) => {
            listing.skipped.push(SkippedEntry {
                path: prefix.trim_end_matches('/').into(),
                reason: SkipReason::Unreadable,
            });
            return Ok(());
        }
    };
    entries.sort_by_key(|entry| entry.file_name().to_string_lossy().to_lowercase());
    for entry in entries {
        let name = entry.file_name().to_string_lossy().into_owned();
        let relative = format!("{prefix}{name}");
        let Ok(file_type) = entry.file_type() else {
            listing.skipped.push(SkippedEntry { path: relative, reason: SkipReason::Unreadable });
            continue;
        };
        if file_type.is_symlink() {
            listing.skipped.push(SkippedEntry { path: relative, reason: SkipReason::Link });
            continue;
        }
        let Ok(metadata) = entry.metadata() else {
            listing.skipped.push(SkippedEntry { path: relative, reason: SkipReason::Unreadable });
            continue;
        };
        if is_noise(&name) || is_hidden(&metadata) {
            listing.ignored += 1;
            continue;
        }
        if file_type.is_dir() {
            if !recursive {
                continue;
            }
            if depth >= MAX_DEPTH {
                listing.skipped.push(SkippedEntry { path: relative, reason: SkipReason::TooDeep });
                continue;
            }
            // A junction can look like a folder: only walk what stays inside.
            let inside = fs::canonicalize(entry.path()).is_ok_and(|real| real.starts_with(root));
            if !inside {
                listing.skipped.push(SkippedEntry { path: relative, reason: SkipReason::Link });
                continue;
            }
            walk(
                root,
                &entry.path(),
                &format!("{relative}/"),
                recursive,
                wanted,
                depth + 1,
                listing,
            )?;
            if listing.truncated {
                return Ok(());
            }
        } else if file_type.is_file() {
            if !wanted.is_empty() && !wanted.contains(&extension_of(&name)) {
                listing.ignored += 1;
                continue;
            }
            if listing.files.len() >= MAX_LISTED {
                listing.truncated = true;
                return Ok(());
            }
            listing.files.push(ListedFile { path: relative, name, size: metadata.len() });
        }
    }
    Ok(())
}

/// The file `relative` (a path from a listing) inside `root`, checked: only
/// plain names, no `..`, no drive or root, and after resolving links still
/// inside `root` and a file.
pub fn resolve_file(root: &Path, relative: &str) -> AppResult<PathBuf> {
    let root =
        fs::canonicalize(root).map_err(|error| AppError::FileReadFailed(error.to_string()))?;
    let mut path = root.clone();
    let mut any = false;
    for component in Path::new(relative).components() {
        match component {
            Component::Normal(part) => {
                path.push(part);
                any = true;
            }
            _ => return Err(AppError::InvalidArgument("the path leaves the folder".into())),
        }
    }
    if !any || relative.contains('\\') {
        return Err(AppError::InvalidArgument("the path leaves the folder".into()));
    }
    let real =
        fs::canonicalize(&path).map_err(|error| AppError::FileReadFailed(error.to_string()))?;
    if !real.starts_with(&root) || !real.is_file() {
        return Err(AppError::InvalidArgument("the path leaves the folder".into()));
    }
    Ok(real)
}

/// The bytes of one file of the input folder, at most [`MAX_READ_BYTES`].
pub fn read_file(root: &Path, relative: &str) -> AppResult<Vec<u8>> {
    let path = resolve_file(root, relative)?;
    let file =
        fs::File::open(&path).map_err(|error| AppError::FileReadFailed(error.to_string()))?;
    let mut bytes = Vec::new();
    file.take(MAX_READ_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| AppError::FileReadFailed(error.to_string()))?;
    if bytes.len() as u64 > MAX_READ_BYTES {
        return Err(AppError::InvalidArgument("the file is too large".into()));
    }
    Ok(bytes)
}

/// How `output` lies to `input`, on the real places (links resolved, case as stored).
pub fn relation(input: &Path, output: &Path) -> io::Result<Relation> {
    let input = fs::canonicalize(input)?;
    let output = fs::canonicalize(output)?;
    Ok(if input == output {
        Relation::Same
    } else if output.starts_with(&input) {
        Relation::Inside
    } else if input.starts_with(&output) {
        Relation::Contains
    } else {
        Relation::Apart
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::files;
    use crate::folders::tests::TempDir;
    use crate::store::tests::store_in;

    fn touch(dir: &Path, relative: &str, bytes: &[u8]) {
        let path = dir.join(relative);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap_or_default();
        }
        fs::write(path, bytes).unwrap_or_default();
    }

    fn names(listing: &Listing) -> Vec<&str> {
        listing.files.iter().map(|f| f.path.as_str()).collect()
    }

    #[test]
    fn lists_the_top_level_filtered_by_type() {
        let dir = TempDir::new();
        touch(&dir.0, "b.PDF", b"12345");
        touch(&dir.0, "a.pdf", b"1");
        touch(&dir.0, "notes.txt", b"x");
        touch(&dir.0, "sub/c.pdf", b"x");
        touch(&dir.0, ".hidden.pdf", b"x");
        touch(&dir.0, "~$temp.pdf", b"x");
        let listing = list_folder(&dir.0, false, &[".pdf".into()]).unwrap_or_default();
        assert_eq!(names(&listing), ["a.pdf", "b.PDF"]);
        assert_eq!(listing.files[1].size, 5);
        // notes.txt, .hidden.pdf and ~$temp.pdf; the subfolder is not entered.
        assert_eq!(listing.ignored, 3);
        assert!(!listing.truncated);
    }

    #[test]
    fn subfolders_only_when_asked_and_without_a_filter_everything() {
        let dir = TempDir::new();
        touch(&dir.0, "a.pdf", b"x");
        touch(&dir.0, "sub/deeper/c.pdf", b"x");
        touch(&dir.0, "sub/d.txt", b"x");
        let all = list_folder(&dir.0, true, &[]).unwrap_or_default();
        assert_eq!(names(&all), ["a.pdf", "sub/d.txt", "sub/deeper/c.pdf"]);
        let pdfs = list_folder(&dir.0, true, &[".pdf".into()]).unwrap_or_default();
        assert_eq!(names(&pdfs), ["a.pdf", "sub/deeper/c.pdf"]);
    }

    #[test]
    fn a_missing_folder_is_an_error() {
        let dir = TempDir::new();
        assert!(list_folder(&dir.0.join("gone"), false, &[]).is_err());
    }

    #[test]
    fn reads_only_inside_the_folder() {
        let dir = TempDir::new();
        let outer = TempDir::new();
        touch(&dir.0, "a.pdf", b"hello");
        touch(&dir.0, "sub/b.pdf", b"deep");
        touch(&outer.0, "secret.pdf", b"secret");
        assert_eq!(read_file(&dir.0, "a.pdf").ok(), Some(b"hello".to_vec()));
        assert_eq!(read_file(&dir.0, "sub/b.pdf").ok(), Some(b"deep".to_vec()));
        for bad in [
            "",
            "..",
            "../secret.pdf",
            "sub/../../secret.pdf",
            "sub\\..\\a.pdf",
            "/a.pdf",
            "C:\\Windows\\win.ini",
            "C:/Windows/win.ini",
            "sub",
            "missing.pdf",
        ] {
            assert!(read_file(&dir.0, bad).is_err(), "{bad:?}");
        }
        let escape =
            format!("../{}/secret.pdf", outer.0.file_name().unwrap_or_default().to_string_lossy());
        assert!(read_file(&dir.0, &escape).is_err());
    }

    #[test]
    fn relates_the_two_folders() {
        let dir = TempDir::new();
        fs::create_dir_all(dir.0.join("in/out")).unwrap_or_default();
        fs::create_dir_all(dir.0.join("other")).unwrap_or_default();
        let input = dir.0.join("in");
        assert_eq!(relation(&input, &input).ok(), Some(Relation::Same));
        // The same place spelled another way.
        assert_eq!(relation(&input, &input.join("out").join("..")).ok(), Some(Relation::Same));
        assert_eq!(relation(&input, &input.join("out")).ok(), Some(Relation::Inside));
        assert_eq!(relation(&input.join("out"), &input).ok(), Some(Relation::Contains));
        assert_eq!(relation(&input, &dir.0.join("other")).ok(), Some(Relation::Apart));
        assert!(relation(&input, &dir.0.join("gone")).is_err());
    }

    #[test]
    fn a_folder_keeps_its_token_and_a_stale_one_is_refused() {
        let dir = TempDir::new();
        let folders = ToolFolders::default();
        let first = folders.register(&dir.0);
        let again = folders.register(&dir.0);
        let (Ok(first), Ok(again)) = (first, again) else { panic!("register failed") };
        assert_eq!(first.token, again.token);
        assert_eq!(folders.dir(&first.token).ok(), Some(dir.0.clone()));
        assert!(matches!(folders.dir("made-up"), Err(AppError::ToolFolderUnknown)));
        drop(dir);
        assert!(matches!(folders.dir(&first.token), Err(AppError::ToolFolderUnknown)));
    }

    #[test]
    fn remembers_the_last_folders_per_tool_and_drops_vanished_ones() {
        let store_dir = TempDir::new();
        let store = store_in(&store_dir.0);
        let input = TempDir::new();
        let output = TempDir::new();
        assert!(store.bind_account(store.epoch(), "user-1", "de"));
        assert_eq!(remembered_paths(&store, "rename-literature"), (None, None));
        assert!(remember(&store, "rename-literature", Role::Input, &input.0).is_ok());
        assert!(remember(&store, "rename-literature", Role::Output, &output.0).is_ok());
        assert_eq!(
            remembered_paths(&store, "rename-literature"),
            (Some(input.0.clone()), Some(output.0.clone()))
        );
        // Another tool has its own.
        assert_eq!(remembered_paths(&store, "summarizer"), (None, None));
        drop(output);
        assert_eq!(remembered_paths(&store, "rename-literature"), (Some(input.0.clone()), None));
    }

    #[test]
    fn store_keys_are_valid_whatever_the_tool_id() {
        for id in ["rename-literature", "Rename Literature!", "", "ä/ö\\..", &"x".repeat(200)] {
            assert!(crate::store::valid_key(&store_key(id)), "{id:?}");
        }
        assert_ne!(store_key("a"), store_key("b"));
    }

    #[test]
    fn written_names_are_numbered_not_replaced() {
        // The output goes through the save path; the numbering is the rule of the feature.
        let dir = TempDir::new();
        let name = files::sanitize_file_name("Meier 2021 - Lernen.pdf", "Ergebnis");
        let target = dir.0.join(&name);
        assert_eq!(
            files::write_new(&target, b"1").ok(),
            Some(dir.0.join("Meier 2021 - Lernen.pdf"))
        );
        assert_eq!(
            files::write_new(&target, b"2").ok(),
            Some(dir.0.join("Meier 2021 - Lernen (2).pdf"))
        );
        assert_eq!(
            files::write_new(&target, b"3").ok(),
            Some(dir.0.join("Meier 2021 - Lernen (3).pdf"))
        );
        assert_eq!(fs::read(&target).unwrap_or_default(), b"1");
    }

    #[test]
    fn says_which_subfolders_lie_too_deep() {
        let dir = TempDir::new();
        let chain = |levels: usize| "e/".repeat(levels);
        touch(&dir.0, &format!("{}ok.pdf", chain(8)), b"x");
        touch(&dir.0, &format!("{}tief.pdf", chain(10)), b"x");
        let listing = list_folder(&dir.0, true, &[]).unwrap_or_default();
        assert_eq!(names(&listing), [format!("{}ok.pdf", chain(8))]);
        let skipped: Vec<_> = listing.skipped.iter().map(|s| s.path.as_str()).collect();
        assert_eq!(skipped, [chain(9).trim_end_matches('/')]);
        let flat = list_folder(&dir.0, false, &[]).unwrap_or_default();
        assert_eq!(flat.skipped, [], "without subfolders nothing is missed");
    }
}
