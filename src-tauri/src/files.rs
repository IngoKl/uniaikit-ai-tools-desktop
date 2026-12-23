//! Saving results as new files („Als Datei speichern“).
//!
//! The web view never names a path. It asks the core to show the save
//! dialog (`save_choose`, which calls [`Saves::remember`]), gets an opaque
//! token for the place the person picked, and hands the bytes over with that
//! token (`save_write`, [`Saves::write`]). So a
//! compromised page can only write where the person just pointed, once.
//!
//! The app never overwrites (docs/architecture.md, „What Lives Where“): if the name exists,
//! the file gets a number, `Bericht – Zusammenfassung (2).md`.

use std::collections::HashMap;
use std::fs::{File, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use rand::RngCore;
use serde::{Deserialize, Serialize};

use crate::dictation::paste::is_hidden_control;
use crate::error::{AppError, AppResult};

/// A file type the person may save as, e.g. `{extension: "md", label: "Markdown"}`.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveFormat {
    pub extension: String,
    pub label: String,
}

/// Where the person chose to save, as the web view sees it: no path.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveTarget {
    pub token: String,
    pub file_name: String,
    pub extension: String,
}

/// A file that was written; `id` lets the UI show it in Explorer.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedFile {
    pub id: String,
    pub file_name: String,
}

/// Save targets waiting for their bytes, and files written this session.
#[derive(Default)]
pub struct Saves {
    pending: Mutex<HashMap<String, PathBuf>>,
    saved: Mutex<HashMap<String, PathBuf>>,
}

/// Targets the person chose but the UI never wrote to (a download failed)
/// pile up; past this many they are all forgotten.
const MAX_PENDING: usize = 16;
/// Gives up numbering after this many existing names; something is wrong then.
const MAX_NUMBER: u32 = 999;
const MAX_STEM_CHARS: usize = 120;
const MAX_EXTENSION_CHARS: usize = 10;
/// File types that run something when a person opens them: programs,
/// installers, scripts and the shortcuts and libraries that lead to one. The
/// platform returns documents, pictures and the person's own files, and names
/// them; it is never the one to bring a program onto this PC.
const RUNNABLE_TYPES: &[&str] = &[
    "appx", "bat", "chm", "cmd", "com", "cpl", "dll", "exe", "hta", "jar", "js", "jse", "lnk",
    "msc", "msi", "msix", "msp", "pif", "ps1", "psm1", "reg", "scf", "scr", "tvlink", "url", "vbe",
    "vbs", "website", "wsf", "wsh", "xll",
];

impl Saves {
    /// Remembers a chosen path and returns what the web view may know of it.
    pub fn remember(&self, path: PathBuf, extension: String) -> AppResult<SaveTarget> {
        let file_name = file_name_of(&path);
        let token = random_id();
        let mut pending = lock(&self.pending)?;
        if pending.len() >= MAX_PENDING {
            pending.clear();
        }
        pending.insert(token.clone(), path);
        Ok(SaveTarget { token, file_name, extension })
    }

    /// Remembers a place in `folder` for a result file, under the name the
    /// server gave it, made safe ([`sanitize_file_name`]). No dialog shows the
    /// person this name before the file is there, so one of
    /// [`RUNNABLE_TYPES`] is refused, judged by the name the file would get.
    pub fn remember_result(&self, folder: &Path, server_name: &str) -> AppResult<SaveTarget> {
        let name = sanitize_file_name(server_name, "Ergebnis");
        let extension =
            name.rsplit_once('.').map(|(_, extension)| extension.to_owned()).unwrap_or_default();
        refuse_runnable(&extension)?;
        self.remember(folder.join(name), extension)
    }

    /// Writes the bytes to the target behind `token`; each token works once.
    pub fn write(&self, token: &str, bytes: &[u8]) -> AppResult<SavedFile> {
        let path = lock(&self.pending)?.remove(token).ok_or(AppError::SaveTargetUnknown)?;
        let written = write_new(&path, bytes)
            .map_err(|error| AppError::FileWriteFailed(error.to_string()))?;
        let id = random_id();
        let file_name = file_name_of(&written);
        lock(&self.saved)?.insert(id.clone(), written);
        Ok(SavedFile { id, file_name })
    }

    /// The path of a file written this session.
    pub fn saved_path(&self, id: &str) -> AppResult<PathBuf> {
        lock(&self.saved)?.get(id).cloned().ok_or(AppError::SaveTargetUnknown)
    }
}

fn lock<T>(mutex: &Mutex<T>) -> AppResult<std::sync::MutexGuard<'_, T>> {
    mutex.lock().map_err(|_| AppError::Internal("save state poisoned".into()))
}

fn random_id() -> String {
    let mut bytes = [0u8; 16];
    rand::rng().fill_bytes(&mut bytes);
    URL_SAFE_NO_PAD.encode(bytes)
}

fn file_name_of(path: &Path) -> String {
    path.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default()
}

fn refuse_runnable(extension: &str) -> AppResult<()> {
    if RUNNABLE_TYPES.iter().any(|known| known.eq_ignore_ascii_case(extension)) {
        return Err(AppError::FileTypeRefused);
    }
    Ok(())
}

/// Checks the formats the UI offers: 1 to 8 ASCII letters or digits each, and
/// none of [`RUNNABLE_TYPES`] (the type of a result file is the server's word).
pub fn validate_formats(formats: &[SaveFormat]) -> AppResult<()> {
    if formats.is_empty() {
        return Err(AppError::InvalidArgument("no save format".into()));
    }
    for format in formats {
        let ext = &format.extension;
        if ext.is_empty() || ext.len() > 8 || !ext.bytes().all(|b| b.is_ascii_alphanumeric()) {
            return Err(AppError::InvalidArgument(format!("bad extension {ext:?}")));
        }
        refuse_runnable(ext)?;
    }
    Ok(())
}

/// Turns a suggested name (from the server or a tool name) into a stem
/// Windows accepts: no reserved characters, no control characters or bidi
/// overrides, no trailing dots or spaces, no device names, not too long.
pub fn sanitize_stem(name: &str, fallback: &str) -> String {
    let replaced: String = name
        .chars()
        .map(|c| if is_hidden_control(c) || r#"<>:"/\|?*"#.contains(c) { ' ' } else { c })
        .collect();
    let collapsed = replaced.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut stem: String = collapsed.chars().take(MAX_STEM_CHARS).collect();
    stem = stem.trim_end_matches(['.', ' ']).to_owned();
    if stem.is_empty() {
        return fallback.to_owned();
    }
    if is_device_name(&stem) {
        stem.push('_');
    }
    stem
}

/// Turns a file name the server gave (a tool's result file) into one that is
/// safe to join onto a folder the person picked: only the last path part
/// (a `/` or `\\` never leads out), a stem that passes [`sanitize_stem`]
/// (no reserved characters, no device names, no trailing dots) and an
/// extension of ASCII letters and digits. An empty or hopeless name becomes
/// `fallback`.
pub fn sanitize_file_name(name: &str, fallback: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or("").trim();
    let (stem, extension) = match base.rfind('.') {
        Some(dot) if dot > 0 => (&base[..dot], &base[dot + 1..]),
        _ => (base, ""),
    };
    let extension: String =
        extension.chars().filter(char::is_ascii_alphanumeric).take(MAX_EXTENSION_CHARS).collect();
    let stem = sanitize_stem(stem, fallback);
    if extension.is_empty() {
        stem
    } else {
        format!("{stem}.{extension}")
    }
}

fn is_device_name(stem: &str) -> bool {
    let upper = stem.split('.').next().unwrap_or("").to_ascii_uppercase();
    matches!(upper.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || ((upper.starts_with("COM") || upper.starts_with("LPT"))
            && upper.len() == 4
            && upper.as_bytes()[3].is_ascii_digit())
}

/// The path the dialog returned, with an extension the person may save as.
/// A name typed without one (or with another) gets the first format's.
pub fn resolve_choice(path: PathBuf, formats: &[SaveFormat]) -> (PathBuf, String) {
    let current = path.extension().map(|e| e.to_string_lossy().to_ascii_lowercase());
    if let Some(found) = current
        .as_deref()
        .and_then(|ext| formats.iter().find(|f| f.extension.eq_ignore_ascii_case(ext)))
    {
        return (path, found.extension.clone());
    }
    let extension = formats.first().map(|f| f.extension.clone()).unwrap_or_default();
    let mut name = path.file_name().map(std::ffi::OsStr::to_os_string).unwrap_or_default();
    name.push(format!(".{extension}"));
    (path.with_file_name(name), extension)
}

/// `Bericht.md` → `Bericht (n).md`.
fn numbered(path: &Path, n: u32) -> PathBuf {
    let stem = path.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let name = match path.extension() {
        Some(ext) => format!("{stem} ({n}).{}", ext.to_string_lossy()),
        None => format!("{stem} ({n})"),
    };
    path.with_file_name(name)
}

/// Writes a new file and returns where it went. Never replaces a file: an
/// existing name is skipped for the next free number. `create_new` makes the
/// check and the creation one step, so two saves cannot race.
pub fn write_new(path: &Path, bytes: &[u8]) -> io::Result<PathBuf> {
    let (mut file, written) = create_new_numbered(path)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    Ok(written)
}

/// Creates a new, empty file at `path`, or at the next free numbered name;
/// for writers that stream (the meeting recorder's export).
pub fn create_new_numbered(path: &Path) -> io::Result<(File, PathBuf)> {
    for n in 1..=MAX_NUMBER {
        let candidate = if n == 1 { path.to_path_buf() } else { numbered(path, n) };
        match OpenOptions::new().write(true).create_new(true).open(&candidate) {
            Ok(file) => return Ok((file, candidate)),
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(error),
        }
    }
    Err(io::Error::new(io::ErrorKind::AlreadyExists, "no free file name"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn formats(exts: &[&str]) -> Vec<SaveFormat> {
        exts.iter()
            .map(|e| SaveFormat { extension: (*e).to_owned(), label: e.to_uppercase() })
            .collect()
    }

    /// A fresh folder under the system temp folder, removed on drop.
    struct TempDir(PathBuf);
    impl TempDir {
        fn new() -> Self {
            let dir = std::env::temp_dir().join(format!("uniaikit-test-{}", random_id()));
            std::fs::create_dir_all(&dir).unwrap_or_default();
            Self(dir)
        }
    }
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn cleans_names_for_windows() {
        assert_eq!(sanitize_stem("Bericht – Zusammenfassung", "x"), "Bericht – Zusammenfassung");
        assert_eq!(sanitize_stem("a/b\\c:d*e?\"f<g>h|i", "x"), "a b c d e f g h i");
        assert_eq!(sanitize_stem("  Notizen...  ", "x"), "Notizen");
        assert_eq!(sanitize_stem("CON", "x"), "CON_");
        assert_eq!(sanitize_stem("com1", "x"), "com1_");
        assert_eq!(sanitize_stem("Computer", "x"), "Computer");
        assert_eq!(sanitize_stem("???", "Ergebnis"), "Ergebnis");
        assert_eq!(sanitize_stem("Rechnung_\u{202E}fdp\u{2066}", "x"), "Rechnung_ fdp");
        assert_eq!(sanitize_stem(&"a".repeat(300), "x").chars().count(), MAX_STEM_CHARS);
    }

    #[test]
    fn server_file_names_never_leave_the_folder() {
        let clean = |name: &str| sanitize_file_name(name, "Ergebnis");
        assert_eq!(clean("Meier 2021 - Lernen.pdf"), "Meier 2021 - Lernen.pdf");
        assert_eq!(clean("../../Windows/evil.pdf"), "evil.pdf");
        assert_eq!(clean("..\\..\\evil.pdf"), "evil.pdf");
        assert_eq!(clean("C:\\Users\\x\\evil.pdf"), "evil.pdf");
        assert_eq!(clean("/etc/passwd"), "passwd");
        assert_eq!(clean("a/b/"), "Ergebnis");
        assert_eq!(clean(".."), "Ergebnis");
        assert_eq!(clean("."), "Ergebnis");
        assert_eq!(clean(""), "Ergebnis");
        assert_eq!(clean("   "), "Ergebnis");
        // Reserved characters and device names, with and without an extension.
        assert_eq!(clean("Frage: Was? .pdf"), "Frage Was.pdf");
        assert_eq!(clean("CON.pdf"), "CON_.pdf");
        assert_eq!(clean("nul"), "nul_");
        assert_eq!(clean("com1.txt"), "com1_.txt");
        // A stream suffix or a doubled dot cannot hide anything.
        assert_eq!(clean("a.pdf:secret"), "a.pdfsecret");
        assert_eq!(clean("Bericht..."), "Bericht");
        assert_eq!(clean("x.tar.gz"), "x.tar.gz");
        assert_eq!(clean("notes.p d f"), "notes.pdf");
        assert_eq!(clean(&format!("{}.pdf", "a".repeat(300))).chars().count(), MAX_STEM_CHARS + 4);
        let long_extension = clean(&format!("a.{}", "b".repeat(50)));
        assert_eq!(long_extension.len(), 2 + MAX_EXTENSION_CHARS);
    }

    #[test]
    fn accepts_only_plain_extensions() {
        assert!(validate_formats(&formats(&["md", "docx", "pdf"])).is_ok());
        assert!(validate_formats(&[]).is_err());
        assert!(validate_formats(&formats(&["exe/.."])).is_err());
        assert!(validate_formats(&formats(&[""])).is_err());
        assert!(validate_formats(&formats(&["md;rm"])).is_err());
    }

    #[test]
    fn no_result_is_saved_as_something_that_runs() {
        let dir = TempDir::new();
        let saves = Saves::default();
        let refused = |result: AppResult<()>| matches!(result, Err(AppError::FileTypeRefused));
        for name in [
            "Meier 2021.pdf.exe",
            "Rechnung\u{202E}fdp.exe",
            "start.BAT",
            "x.lnk",
            "version.dll",
            // The type that counts is the one of the cleaned name.
            "Meier 2021.exe...",
            "Meier 2021.exe.???",
            "Meier 2021.e x e",
            "../.ps1",
        ] {
            assert!(refused(saves.remember_result(&dir.0, name).map(drop)), "{name}");
        }
        assert!(refused(validate_formats(&formats(&["pdf", "Exe"]))));

        for (name, saved) in [
            ("Meier 2021 - Lernen.pdf", "Meier 2021 - Lernen.pdf"),
            ("setup.exe.docx", "setup.exe.docx"),
            ("exe", "exe"),
            ("a/b/", "Ergebnis"),
        ] {
            let Ok(target) = saves.remember_result(&dir.0, name) else { panic!("refused {name}") };
            assert_eq!(target.file_name, saved);
            let written = saves.write(&target.token, b"x");
            assert_eq!(written.ok().map(|file| file.file_name).as_deref(), Some(saved));
        }
    }

    #[test]
    fn keeps_a_chosen_extension_or_adds_the_first() {
        let offered = formats(&["md", "docx"]);
        let (path, ext) = resolve_choice(PathBuf::from("C:/x/Bericht.DOCX"), &offered);
        assert_eq!((path, ext.as_str()), (PathBuf::from("C:/x/Bericht.DOCX"), "docx"));
        let (path, ext) = resolve_choice(PathBuf::from("C:/x/Bericht"), &offered);
        assert_eq!((path, ext.as_str()), (PathBuf::from("C:/x/Bericht.md"), "md"));
        let (path, _) = resolve_choice(PathBuf::from("C:/x/v1.2 Notizen"), &offered);
        assert_eq!(path, PathBuf::from("C:/x/v1.2 Notizen.md"));
    }

    #[test]
    fn never_overwrites_and_numbers_instead() {
        let dir = TempDir::new();
        let path = dir.0.join("Bericht.md");
        assert_eq!(write_new(&path, b"one").ok(), Some(path.clone()));
        let second = write_new(&path, b"two").ok();
        assert_eq!(second, Some(dir.0.join("Bericht (2).md")));
        let third = write_new(&path, b"three").ok();
        assert_eq!(third, Some(dir.0.join("Bericht (3).md")));
        assert_eq!(std::fs::read(&path).unwrap_or_default(), b"one");
    }

    #[test]
    fn a_token_writes_once() {
        let dir = TempDir::new();
        let store = Saves::default();
        let target = store.remember(dir.0.join("Quiz.md"), "md".into());
        let Ok(target) = target else { panic!("remember failed") };
        assert_eq!(target.file_name, "Quiz.md");

        let written = store.write(&target.token, b"# Quiz");
        let Ok(written) = written else { panic!("write failed") };
        assert_eq!(written.file_name, "Quiz.md");
        assert_eq!(store.saved_path(&written.id).ok(), Some(dir.0.join("Quiz.md")));
        assert!(matches!(store.write(&target.token, b"again"), Err(AppError::SaveTargetUnknown)));
        assert!(matches!(store.write("made-up", b"x"), Err(AppError::SaveTargetUnknown)));
    }
}
