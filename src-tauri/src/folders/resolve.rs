//! Turns a model's relative path into a place inside a granted folder.
//!
//! The platform sends `{grant, path}` with a `/`-separated path relative to
//! the folder. Nothing the server sends is trusted: a path is checked here
//! on every call, whatever the platform's policy already allowed.
//!
//! - Only plain relative paths: no drive letters, no leading slash, no UNC
//!   or `\\?\` prefixes, no `.` or `..` segments, no `:` (alternate data
//!   streams), no reserved device names, no characters Windows refuses, no
//!   segment ending in a dot or a space (Windows strips them, so they alias
//!   another name).
//! - No name is created with a bidi override or isolate, which would show
//!   `…fdp.cmd` as `…dmc.pdf` ([`check_new_names`]).
//! - The deepest part of the path that exists is canonicalised and must
//!   stay under the canonical grant root, so a junction or symbolic link
//!   inside the folder cannot lead out of it.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use super::ToolError;
use crate::dictation::paste::is_hidden_control;

/// Longest relative path accepted, in characters.
const MAX_PATH_CHARS: usize = 1024;
/// Longest single segment accepted, in characters (NTFS limit).
const MAX_SEGMENT_CHARS: usize = 255;

const RESERVED_NAMES: &[&str] = &["CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$"];

/// The segments of a relative path; `""` (and `"/"`, `"."`-free) is the root.
pub fn segments(raw: &str) -> Result<Vec<String>, ToolError> {
    if raw.chars().count() > MAX_PATH_CHARS {
        return Err(ToolError::bad_arguments("path too long"));
    }
    if raw.starts_with('/') || raw.starts_with('\\') {
        return Err(ToolError::outside_grant("absolute path"));
    }
    if raw.contains(':') {
        return Err(ToolError::outside_grant("drive letter or stream name"));
    }
    let trimmed = raw.trim_end_matches(['/', '\\']);
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }
    trimmed.split(['/', '\\']).map(segment).collect()
}

fn segment(part: &str) -> Result<String, ToolError> {
    if part.is_empty() {
        return Err(ToolError::bad_arguments("empty path segment"));
    }
    if part == "." || part == ".." {
        return Err(ToolError::outside_grant("relative segment"));
    }
    if part.chars().count() > MAX_SEGMENT_CHARS {
        return Err(ToolError::bad_arguments("path segment too long"));
    }
    if part.chars().any(|c| c.is_control() || matches!(c, '<' | '>' | '"' | '|' | '?' | '*')) {
        return Err(ToolError::bad_arguments("character not allowed in a file name"));
    }
    if part.ends_with('.') || part.ends_with(' ') {
        return Err(ToolError::bad_arguments("name ends in a dot or a space"));
    }
    if is_reserved(part) {
        return Err(ToolError::bad_arguments("reserved device name"));
    }
    Ok(part.to_owned())
}

/// `CON`, `nul.txt`, `COM1`, `lpt9.log`, `COM¹` and the like (any case,
/// with or without an extension). Also used by the model unpacker.
pub fn is_reserved(part: &str) -> bool {
    let stem = part.split('.').next().unwrap_or(part).trim_end().to_ascii_uppercase();
    if RESERVED_NAMES.contains(&stem.as_str()) {
        return true;
    }
    let mut chars = stem.chars();
    let prefix: String = chars.by_ref().take(3).collect();
    let rest: Vec<char> = chars.collect();
    (prefix == "COM" || prefix == "LPT")
        && matches!(rest.as_slice(), [c] if c.is_ascii_digit() || matches!(c, '¹' | '²' | '³'))
}

/// The place `segments` names under `root` (canonical), checked against
/// escapes through links. The place itself need not exist.
pub fn resolve(root: &Path, segments: &[String]) -> Result<PathBuf, ToolError> {
    let mut path = root.to_path_buf();
    for part in segments {
        path.push(part);
    }
    check_inside(root, &path)?;
    Ok(path)
}

/// Refuses a bidi override or isolate in a name the call would create under
/// `root`. What is on disk already keeps its name and stays reachable.
pub fn check_new_names(root: &Path, segments: &[String]) -> Result<(), ToolError> {
    let mut path = root.to_path_buf();
    for part in segments {
        path.push(part);
        if part.chars().any(is_hidden_control) && fs::symlink_metadata(&path).is_err() {
            return Err(ToolError::bad_arguments("character not allowed in a new file name"));
        }
    }
    Ok(())
}

/// Fails unless the deepest existing ancestor of `path` (or `path`
/// itself) canonicalises to a place under `root`.
pub fn check_inside(root: &Path, path: &Path) -> Result<(), ToolError> {
    if real_anchor(root, path)?.starts_with(root) {
        Ok(())
    } else {
        Err(ToolError::outside_grant("the path leads out of the folder"))
    }
}

/// The canonical form of the deepest existing ancestor of `path` (or of
/// `path` itself): where it really is on disk, links resolved and names in
/// their stored case. Climbing above `root` is refused.
pub fn real_anchor(root: &Path, path: &Path) -> Result<PathBuf, ToolError> {
    let mut probe = path;
    loop {
        match fs::canonicalize(probe) {
            Ok(real) => return Ok(real),
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                probe = probe
                    .parent()
                    .ok_or_else(|| ToolError::outside_grant("no existing ancestor"))?;
                if !probe.starts_with(root) {
                    return Err(ToolError::outside_grant("the path leads out of the folder"));
                }
            }
            Err(error) => return Err(ToolError::io(&error)),
        }
    }
}

/// `path` relative to `root`, `/`-separated, for results and the log.
pub fn relative(root: &Path, path: &Path) -> String {
    path.strip_prefix(root)
        .map(|rest| {
            rest.components()
                .map(|c| c.as_os_str().to_string_lossy().into_owned())
                .collect::<Vec<_>>()
                .join("/")
        })
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::folders::tests::TempDir;

    fn code(raw: &str) -> &'static str {
        segments(raw).err().map_or("ok", |e| e.code.as_str())
    }

    #[test]
    fn accepts_plain_relative_paths() {
        assert_eq!(segments("").ok(), Some(vec![]));
        assert_eq!(segments("a/b.txt").ok(), Some(vec!["a".to_owned(), "b.txt".to_owned()]));
        assert_eq!(segments("a\\b").ok(), Some(vec!["a".to_owned(), "b".to_owned()]));
        assert_eq!(segments("Übersicht.md").ok(), Some(vec!["Übersicht.md".to_owned()]));
        assert_eq!(segments("Ordner/").ok(), Some(vec!["Ordner".to_owned()]));
        assert_eq!(code("Computer.txt"), "ok");
        assert_eq!(code("console.log"), "ok");
        assert_eq!(code("COM10"), "ok");
    }

    #[test]
    fn refuses_escapes() {
        assert_eq!(code(".."), "outside_grant");
        assert_eq!(code("a/../../b"), "outside_grant");
        assert_eq!(code("./a"), "outside_grant");
        assert_eq!(code("/etc/passwd"), "outside_grant");
        assert_eq!(code("\\Windows"), "outside_grant");
        assert_eq!(code("\\\\server\\share\\x"), "outside_grant");
        assert_eq!(code("\\\\?\\C:\\x"), "outside_grant");
        assert_eq!(code("C:\\Windows"), "outside_grant");
        assert_eq!(code("C:x"), "outside_grant");
        assert_eq!(code("file.txt:secret"), "outside_grant");
    }

    #[test]
    fn refuses_names_windows_would_alias() {
        assert_eq!(code("CON"), "bad_arguments");
        assert_eq!(code("nul.txt"), "bad_arguments");
        assert_eq!(code("a/com1"), "bad_arguments");
        assert_eq!(code("LPT9.log"), "bad_arguments");
        assert_eq!(code("name."), "bad_arguments");
        assert_eq!(code("name "), "bad_arguments");
        assert_eq!(code("a//b"), "bad_arguments");
        assert_eq!(code("a\0b"), "bad_arguments");
        assert_eq!(code("what?.txt"), "bad_arguments");
        assert_eq!(code(&"a".repeat(300)), "bad_arguments");
    }

    #[test]
    fn resolves_inside_the_root() {
        let dir = TempDir::new();
        let root = dir.canonical();
        let path = resolve(&root, &["neu".to_owned(), "x.md".to_owned()]);
        assert_eq!(path.ok(), Some(root.join("neu").join("x.md")));
        assert_eq!(relative(&root, &root.join("neu").join("x.md")), "neu/x.md");
    }

    #[test]
    fn refuses_a_link_out_of_the_root() {
        let outside = TempDir::new();
        let dir = TempDir::new();
        let root = dir.canonical();
        let link = root.join("link");
        // A directory symlink needs a privilege on Windows; a junction does
        // not, and std cannot make one, so `mklink /J` does. Skip when
        // neither works here.
        #[cfg(windows)]
        let made = std::os::windows::fs::symlink_dir(outside.canonical(), &link).is_ok()
            || std::process::Command::new("cmd")
                .args(["/C", "mklink", "/J"])
                .arg(&link)
                .arg(&outside.0)
                .output()
                .is_ok_and(|out| out.status.success());
        #[cfg(unix)]
        let made = std::os::unix::fs::symlink(outside.canonical(), &link).is_ok();
        if !made {
            return;
        }
        let escaped = resolve(&root, &["link".to_owned(), "x.txt".to_owned()]);
        assert_eq!(escaped.err().map(|e| e.code.as_str()), Some("outside_grant"));
    }
}
