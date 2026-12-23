//! Text files the editor opens and saves back (docs/architecture.md#text-editor).
//!
//! The web view never names a path. `document_open` shows the open dialog
//! and answers the text with an opaque handle; `document_save` writes back
//! to exactly that file, and `document_save_as` to a place the person just
//! picked in the save dialog (which asks before it replaces a file). So a
//! compromised page can only write to a file the person opened or chose.
//!
//! A save back is refused with `file_changed` when the file on disk is no
//! longer the one the editor read (another program wrote it, or it is
//! gone), unless the person chose to overwrite it. The file keeps its line
//! breaks (CRLF or LF) and its UTF-8 byte order mark; the web view always
//! sees LF. Writes go to a temporary file in the same folder that then
//! replaces the original, so a failed write never leaves half a file.
//!
//! One file has one handle, whatever path leads to it, so the editor never
//! shows it in two tabs that overwrite each other.

use std::collections::HashMap;
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::UNIX_EPOCH;

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use rand::RngCore;
use serde::Serialize;

use crate::error::{AppError, AppResult};

/// The largest file the editor opens or saves (bytes, as on disk).
pub const MAX_DOCUMENT_BYTES: u64 = 5 * 1024 * 1024;
/// Documents remembered per session; past this many the oldest are forgotten.
const MAX_DOCUMENTS: usize = 64;
const BOM: &[u8] = b"\xEF\xBB\xBF";

/// An opened file as the web view sees it: no path.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenedDocument {
    pub handle: String,
    pub file_name: String,
    /// The text with LF line breaks.
    pub text: String,
    /// Identifies the file's state on disk; sent back with the save.
    pub stamp: String,
}

/// A file after a save.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedDocument {
    pub handle: String,
    pub file_name: String,
    pub stamp: String,
}

#[derive(Debug, Clone)]
struct Entry {
    path: PathBuf,
    /// Where the file really is ([`place_of`]): what makes it the same file.
    place: PathBuf,
    crlf: bool,
    bom: bool,
    /// Order of use, to forget the oldest.
    used: u64,
}

/// The files opened or saved this session, by handle.
#[derive(Default)]
pub struct Documents {
    entries: Mutex<(u64, HashMap<String, Entry>)>,
}

impl Documents {
    /// Reads `path` and remembers it: under the handle it has when it is
    /// open already, else under a new one.
    pub fn open(&self, path: PathBuf) -> AppResult<OpenedDocument> {
        let read = read_document(&path)?;
        let file_name = file_name_of(&path);
        let handle = self.remember(path, read.crlf, read.bom)?;
        Ok(OpenedDocument { handle, file_name, text: read.text, stamp: read.stamp })
    }

    /// Writes `text` back to the file behind `handle`. With `expected_stamp`
    /// the write is refused when the file changed since or is gone.
    pub fn save(
        &self,
        handle: &str,
        text: &str,
        expected_stamp: Option<&str>,
    ) -> AppResult<SavedDocument> {
        let entry = self.entry(handle)?;
        if let Some(expected) = expected_stamp {
            let current = fs::metadata(&entry.path).ok().map(|meta| stamp_of(&meta));
            if current.as_deref() != Some(expected) {
                return Err(AppError::FileChanged);
            }
        }
        let bytes = encode(text, entry.crlf, entry.bom)?;
        replace_file(&entry.path, &bytes)
            .map_err(|error| AppError::FileWriteFailed(error.to_string()))?;
        let stamp = current_stamp(&entry.path)?;
        Ok(SavedDocument { handle: handle.to_owned(), file_name: file_name_of(&entry.path), stamp })
    }

    /// Writes `text` to a place the person chose in the save dialog and
    /// remembers it like an opened file. Keeps the line breaks and byte
    /// order mark of the document it came from, if any.
    /// `others`: the documents in the other tabs; a file one of them shows
    /// is refused (`already_open`).
    /// `may_replace`: the person confirmed this exact path in the dialog;
    /// otherwise an existing file is refused (`file_exists`), never replaced.
    pub fn save_as(
        &self,
        path: PathBuf,
        text: &str,
        like: Option<&str>,
        others: &[String],
        may_replace: bool,
    ) -> AppResult<SavedDocument> {
        if self.shows(others, &place_of(&path))? {
            return Err(AppError::AlreadyOpen);
        }
        if !may_replace && path.exists() {
            return Err(AppError::FileExists);
        }
        let (crlf, bom) = match like.map(|handle| self.entry(handle)) {
            Some(Ok(entry)) => (entry.crlf, entry.bom),
            _ => (true, false),
        };
        let bytes = encode(text, crlf, bom)?;
        replace_file(&path, &bytes)
            .map_err(|error| AppError::FileWriteFailed(error.to_string()))?;
        let stamp = current_stamp(&path)?;
        let file_name = file_name_of(&path);
        let handle = self.remember(path, crlf, bom)?;
        Ok(SavedDocument { handle, file_name, stamp })
    }

    /// Forgets a handle; later calls naming it are refused.
    pub fn close(&self, handle: &str) -> AppResult<()> {
        lock(&self.entries)?.1.remove(handle);
        Ok(())
    }

    fn entry(&self, handle: &str) -> AppResult<Entry> {
        let mut guard = lock(&self.entries)?;
        let (counter, entries) = &mut *guard;
        *counter += 1;
        let entry = entries.get_mut(handle).ok_or(AppError::DocumentUnknown)?;
        entry.used = *counter;
        Ok(entry.clone())
    }

    /// Whether one of `handles` is the file at `place`.
    fn shows(&self, handles: &[String], place: &Path) -> AppResult<bool> {
        let guard = lock(&self.entries)?;
        let (_, entries) = &*guard;
        Ok(handles.iter().any(|handle| entries.get(handle).is_some_and(|e| e.place == place)))
    }

    /// Keeps the file at `path` and answers its handle.
    fn remember(&self, path: PathBuf, crlf: bool, bom: bool) -> AppResult<String> {
        let place = place_of(&path);
        let mut guard = lock(&self.entries)?;
        let (counter, entries) = &mut *guard;
        let known = entries.iter().find(|(_, e)| e.place == place).map(|(k, _)| k.clone());
        if known.is_none() && entries.len() >= MAX_DOCUMENTS {
            let oldest = entries.iter().min_by_key(|(_, e)| e.used).map(|(k, _)| k.clone());
            if let Some(oldest) = oldest {
                entries.remove(&oldest);
            }
        }
        *counter += 1;
        let handle = known.unwrap_or_else(random_id);
        entries.insert(handle.clone(), Entry { path, place, crlf, bom, used: *counter });
        Ok(handle)
    }
}

/// Where `path` leads on disk, in the stored case, so every way to name a
/// file gives the same place. A file that is not there yet is named by its
/// folder.
fn place_of(path: &Path) -> PathBuf {
    let in_folder = || Some(fs::canonicalize(path.parent()?).ok()?.join(path.file_name()?));
    fs::canonicalize(path).ok().or_else(in_folder).unwrap_or_else(|| path.to_path_buf())
}

struct ReadDocument {
    text: String,
    crlf: bool,
    bom: bool,
    stamp: String,
}

fn read_document(path: &Path) -> AppResult<ReadDocument> {
    let meta = fs::metadata(path).map_err(|e| AppError::FileReadFailed(e.to_string()))?;
    if !meta.is_file() {
        return Err(AppError::NotText);
    }
    if meta.len() > MAX_DOCUMENT_BYTES {
        return Err(AppError::DocumentTooLarge);
    }
    let bytes = fs::read(path).map_err(|e| AppError::FileReadFailed(e.to_string()))?;
    let decoded = decode(&bytes)?;
    Ok(ReadDocument {
        text: decoded.text,
        crlf: decoded.crlf,
        bom: decoded.bom,
        stamp: stamp_of(&meta),
    })
}

struct Decoded {
    text: String,
    crlf: bool,
    bom: bool,
}

/// UTF-8 text without NUL bytes; anything else is not a text file.
fn decode(bytes: &[u8]) -> AppResult<Decoded> {
    let bom = bytes.starts_with(BOM);
    let body = if bom { &bytes[BOM.len()..] } else { bytes };
    if body.contains(&0) {
        return Err(AppError::NotText);
    }
    let text = std::str::from_utf8(body).map_err(|_| AppError::NotText)?;
    let crlf = text.contains("\r\n");
    Ok(Decoded { text: text.replace("\r\n", "\n"), crlf, bom })
}

/// The web view's LF text as the file's bytes.
fn encode(text: &str, crlf: bool, bom: bool) -> AppResult<Vec<u8>> {
    let normalized = text.replace("\r\n", "\n");
    let body = if crlf { normalized.replace('\n', "\r\n") } else { normalized };
    let mut bytes = Vec::with_capacity(body.len() + BOM.len());
    if bom {
        bytes.extend_from_slice(BOM);
    }
    bytes.extend_from_slice(body.as_bytes());
    if bytes.len() as u64 > MAX_DOCUMENT_BYTES {
        return Err(AppError::DocumentTooLarge);
    }
    Ok(bytes)
}

/// Size and modification time: what changes when another program writes.
fn stamp_of(meta: &fs::Metadata) -> String {
    let modified = meta
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |duration| duration.as_nanos());
    format!("{}-{modified}", meta.len())
}

fn current_stamp(path: &Path) -> AppResult<String> {
    fs::metadata(path)
        .map(|meta| stamp_of(&meta))
        .map_err(|e| AppError::FileWriteFailed(e.to_string()))
}

/// Writes a temporary file next to `path` and moves it over `path`.
/// The only formats a document is saved as (docs/architecture.md#text-editor): Markdown and
/// plain text. The web view names the dialog's filters; the core keeps them
/// to these, so no other kind of file can be written through the editor.
pub const DOCUMENT_EXTENSIONS: [&str; 3] = ["md", "markdown", "txt"];

/// Refuses a save format outside [`DOCUMENT_EXTENSIONS`].
pub fn check_formats(formats: &[crate::files::SaveFormat]) -> AppResult<()> {
    for format in formats {
        let ext = format.extension.to_ascii_lowercase();
        if !DOCUMENT_EXTENSIONS.contains(&ext.as_str()) {
            return Err(AppError::InvalidArgument(format!("not a document format {ext:?}")));
        }
    }
    Ok(())
}

fn replace_file(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let dir = path.parent().ok_or_else(|| io::Error::other("no parent folder"))?;
    let temp = dir.join(format!(".{}.{}.tmp", file_name_of(path), random_id()));
    let written = (|| {
        let mut file = OpenOptions::new().write(true).create_new(true).open(&temp)?;
        file.write_all(bytes)?;
        file.sync_all()
    })();
    let moved = written.and_then(|()| {
        // A read-only file must not be replaced behind the person's back.
        if fs::metadata(path).is_ok_and(|meta| meta.permissions().readonly()) {
            return Err(io::Error::new(io::ErrorKind::PermissionDenied, "the file is read-only"));
        }
        fs::rename(&temp, path)
    });
    if moved.is_err() {
        let _ = fs::remove_file(&temp);
    }
    moved
}

fn lock<T>(mutex: &Mutex<T>) -> AppResult<std::sync::MutexGuard<'_, T>> {
    mutex.lock().map_err(|_| AppError::Internal("document state poisoned".into()))
}

fn random_id() -> String {
    let mut bytes = [0u8; 16];
    rand::rng().fill_bytes(&mut bytes);
    URL_SAFE_NO_PAD.encode(bytes)
}

fn file_name_of(path: &Path) -> String {
    path.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A fresh folder under the system temp folder, removed on drop.
    struct TempDir(PathBuf);
    impl TempDir {
        fn new() -> Self {
            let dir = std::env::temp_dir().join(format!("uniaikit-doc-{}", random_id()));
            fs::create_dir_all(&dir).unwrap_or_default();
            Self(dir)
        }
    }
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn write(path: &Path, bytes: &[u8]) {
        fs::write(path, bytes).unwrap_or_default();
    }

    #[test]
    fn opens_and_saves_back_keeping_crlf_and_bom() {
        let dir = TempDir::new();
        let path = dir.0.join("Notizen.txt");
        write(&path, b"\xEF\xBB\xBFeins\r\nzwei\r\n");
        let docs = Documents::default();
        let Ok(opened) = docs.open(path.clone()) else { panic!("open failed") };
        assert_eq!(opened.text, "eins\nzwei\n");
        assert_eq!(opened.file_name, "Notizen.txt");

        let saved = docs.save(&opened.handle, "eins\nzwei\ndrei\n", Some(&opened.stamp));
        assert!(saved.is_ok());
        assert_eq!(fs::read(&path).unwrap_or_default(), b"\xEF\xBB\xBFeins\r\nzwei\r\ndrei\r\n");
        let names: Vec<_> = fs::read_dir(&dir.0)
            .map(|entries| entries.filter_map(Result::ok).map(|e| e.file_name()).collect())
            .unwrap_or_default();
        assert_eq!(names.len(), 1, "no temporary file is left behind");
    }

    #[test]
    fn keeps_lf_files_lf() {
        let dir = TempDir::new();
        let path = dir.0.join("Plan.md");
        write(&path, b"# Plan\n");
        let docs = Documents::default();
        let Ok(opened) = docs.open(path.clone()) else { panic!("open failed") };
        assert!(docs.save(&opened.handle, "# Plan\nneu\n", None).is_ok());
        assert_eq!(fs::read(&path).unwrap_or_default(), b"# Plan\nneu\n");
    }

    #[test]
    fn refuses_a_save_over_a_changed_or_missing_file() {
        let dir = TempDir::new();
        let path = dir.0.join("Plan.md");
        write(&path, b"alt");
        let docs = Documents::default();
        let Ok(opened) = docs.open(path.clone()) else { panic!("open failed") };
        write(&path, b"von woanders geaendert");
        let refused = docs.save(&opened.handle, "mein Text", Some(&opened.stamp));
        assert!(matches!(refused, Err(AppError::FileChanged)));
        assert_eq!(fs::read(&path).unwrap_or_default(), b"von woanders geaendert");
        // Overwriting is the person's choice: no stamp.
        assert!(docs.save(&opened.handle, "mein Text", None).is_ok());
        assert_eq!(fs::read(&path).unwrap_or_default(), b"mein Text");

        let Ok(reopened) = docs.open(path.clone()) else { panic!("open failed") };
        let _ = fs::remove_file(&path);
        let gone = docs.save(&reopened.handle, "x", Some(&reopened.stamp));
        assert!(matches!(gone, Err(AppError::FileChanged)));
    }

    #[test]
    fn refuses_binary_and_oversized_files() {
        let dir = TempDir::new();
        let binary = dir.0.join("bild.png");
        write(&binary, b"\x89PNG\r\n\x1a\n\0\0");
        let docs = Documents::default();
        assert!(matches!(docs.open(binary), Err(AppError::NotText)));
        let latin1 = dir.0.join("alt.txt");
        write(&latin1, b"Gr\xfc\xdfe");
        assert!(matches!(docs.open(latin1), Err(AppError::NotText)));
        assert!(matches!(
            encode(&"a".repeat(usize::try_from(MAX_DOCUMENT_BYTES).unwrap_or(0) + 1), false, false),
            Err(AppError::DocumentTooLarge)
        ));
    }

    #[test]
    fn unknown_or_closed_handles_are_refused() {
        let dir = TempDir::new();
        let path = dir.0.join("a.md");
        write(&path, b"a");
        let docs = Documents::default();
        assert!(matches!(docs.save("made-up", "x", None), Err(AppError::DocumentUnknown)));
        let Ok(opened) = docs.open(path) else { panic!("open failed") };
        assert!(docs.close(&opened.handle).is_ok());
        assert!(matches!(docs.save(&opened.handle, "x", None), Err(AppError::DocumentUnknown)));
    }

    #[test]
    fn save_as_writes_a_new_handle_with_the_source_line_breaks() {
        let dir = TempDir::new();
        let source = dir.0.join("a.md");
        write(&source, b"a\nb\n");
        let docs = Documents::default();
        let Ok(opened) = docs.open(source) else { panic!("open failed") };
        let target = dir.0.join("b.md");
        let Ok(saved) = docs.save_as(target.clone(), "a\nb\nc\n", Some(&opened.handle), &[], true)
        else {
            panic!("save as failed")
        };
        assert_ne!(saved.handle, opened.handle);
        assert_eq!(saved.file_name, "b.md");
        assert_eq!(fs::read(&target).unwrap_or_default(), b"a\nb\nc\n");
        // A new note without a source gets Windows line breaks.
        let note = dir.0.join("c.txt");
        assert!(docs.save_as(note.clone(), "x\ny", None, &[], true).is_ok());
        assert_eq!(fs::read(&note).unwrap_or_default(), b"x\r\ny");
    }

    #[test]
    fn save_as_never_replaces_a_file_nobody_confirmed() {
        let dir = TempDir::new();
        let existing = dir.0.join("Bericht.md");
        write(&existing, b"wichtig");
        let docs = Documents::default();
        // The person typed „Bericht“; the core added „.md“, so the dialog's
        // replace question was never asked about this file.
        assert!(matches!(
            docs.save_as(existing.clone(), "neu", None, &[], false),
            Err(AppError::FileExists)
        ));
        assert_eq!(fs::read(&existing).unwrap_or_default(), b"wichtig");
        // A new name is fine without confirmation; a confirmed one may replace.
        assert!(docs.save_as(dir.0.join("Neu.md"), "neu", None, &[], false).is_ok());
        assert!(docs.save_as(existing.clone(), "neu", None, &[], true).is_ok());
    }

    #[test]
    fn a_file_opened_again_keeps_its_handle() {
        let dir = TempDir::new();
        let path = dir.0.join("Plan.md");
        write(&path, b"alt\n");
        let docs = Documents::default();
        let Ok(first) = docs.open(path.clone()) else { panic!("open failed") };
        write(&path, b"von woanders\r\n");
        let Ok(again) = docs.open(path.clone()) else { panic!("open failed") };
        assert_eq!(again.handle, first.handle);
        assert_eq!(again.text, "von woanders\n");
        // The state it was first read in stays refused, the new one saves
        // with the line breaks the file has now.
        assert!(matches!(
            docs.save(&first.handle, "meins\n", Some(&first.stamp)),
            Err(AppError::FileChanged)
        ));
        assert!(docs.save(&again.handle, "meins\n", Some(&again.stamp)).is_ok());
        assert_eq!(fs::read(&path).unwrap_or_default(), b"meins\r\n");

        // Another way to write the path leads to the same file.
        let detour = dir.0.join("Unterordner");
        assert!(fs::create_dir(&detour).is_ok());
        let Ok(detoured) = docs.open(detour.join("..").join("Plan.md")) else {
            panic!("open failed")
        };
        assert_eq!(detoured.handle, first.handle);
        #[cfg(windows)]
        {
            let Ok(other_case) = docs.open(dir.0.join("PLAN.MD")) else { panic!("open failed") };
            assert_eq!(other_case.handle, first.handle);
        }

        // Closed, it is a new document.
        assert!(docs.close(&first.handle).is_ok());
        let Ok(reopened) = docs.open(path) else { panic!("open failed") };
        assert_ne!(reopened.handle, first.handle);
    }

    #[test]
    fn save_as_refuses_a_file_that_another_tab_shows() {
        let dir = TempDir::new();
        let open = dir.0.join("Plan.md");
        write(&open, b"Plan");
        let docs = Documents::default();
        let Ok(plan) = docs.open(open.clone()) else { panic!("open failed") };
        let others = [plan.handle.clone()];
        // Confirmed in the dialog or not, and also once the file is gone.
        for may_replace in [true, false] {
            let refused = docs.save_as(open.clone(), "neu", None, &others, may_replace);
            assert!(matches!(refused, Err(AppError::AlreadyOpen)));
        }
        assert_eq!(fs::read(&open).unwrap_or_default(), b"Plan");
        let _ = fs::remove_file(&open);
        let refused = docs.save_as(open.clone(), "neu", None, &others, true);
        assert!(matches!(refused, Err(AppError::AlreadyOpen)));
        assert!(!open.exists());

        // Its own file is no other tab's, and it stays the same document.
        let Ok(own) = docs.save_as(open.clone(), "neu", Some(&plan.handle), &[], true) else {
            panic!("save as failed")
        };
        assert_eq!(own.handle, plan.handle);
        assert_eq!(fs::read(&open).unwrap_or_default(), b"neu");
    }

    #[test]
    fn documents_are_saved_only_as_markdown_or_text() {
        let format = |extension: &str| crate::files::SaveFormat {
            extension: extension.into(),
            label: "Textdatei".into(),
        };
        assert!(check_formats(&[format("md"), format("TXT"), format("markdown")]).is_ok());
        for bad in ["bat", "cmd", "ps1", "hta", "exe"] {
            assert!(check_formats(&[format("md"), format(bad)]).is_err(), "{bad}");
        }
    }

    #[test]
    fn forgets_the_oldest_past_the_limit() {
        let dir = TempDir::new();
        let docs = Documents::default();
        let open = |name: String| {
            let path = dir.0.join(name);
            write(&path, b"a");
            docs.open(path)
        };
        let Ok(first) = open("a.md".into()) else { panic!("open failed") };
        for index in 0..MAX_DOCUMENTS {
            assert!(open(format!("{index}.md")).is_ok());
        }
        assert!(matches!(docs.save(&first.handle, "x", None), Err(AppError::DocumentUnknown)));
    }
}
