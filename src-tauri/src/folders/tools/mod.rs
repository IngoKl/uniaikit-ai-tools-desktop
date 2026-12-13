//! The folder tools a `tool_request` names (contract `RunEventToolRequest`).
//!
//! | Tool                                          | Module     |
//! | --------------------------------------------- | ---------- |
//! | `list_files`, `read_file`, `search_files`     | `read.rs`  |
//! | `write_file`                                  | `write.rs` |
//! | `move_files`, `copy_files`, `make_folders`,   | `ops.rs`   |
//! | `delete_files` (to the Recycle Bin)           |            |
//!
//! Each runs on one grant root, after `resolve.rs` checked every path, and
//! is blocking: callers run it off the async runtime. Files of any type are
//! listed, read (raw bytes; the platform extracts the text), written, moved
//! and copied. Links (symbolic links and junctions) inside a folder are
//! never followed while listing, searching or copying.
//!
//! **Nothing is replaced unless the model expected it.** `write_file` with
//! `expected_version` `null` creates a new file only, a string must still
//! match the file, and a replaced file's old content is kept under the
//! instance's `versions/` folder first. A move or copy onto a taken name
//! fails with `file_exists`. A delete only ever moves to the Recycle Bin.

mod ops;
mod read;
mod write;

use std::fs;
use std::ops::ControlFlow;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde_json::{Map, Value};

use super::grants::GrantRoot;
use super::resolve::{resolve, segments};
use super::ToolError;

pub use read::read_text;
pub use write::sweep_versions;

/// Largest file `write_file` downloads from `content_url`.
pub const MAX_DOWNLOAD_BYTES: u64 = 50 * 1024 * 1024;

/// The tools this client runs. The platform's set is open; anything else
/// is answered `unknown_tool`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Tool {
    ListFiles,
    ReadFile,
    SearchFiles,
    WriteFile,
    MoveFiles,
    CopyFiles,
    MakeFolders,
    DeleteFiles,
}

impl Tool {
    /// The tool a `tool_request` names, if this client runs it.
    pub fn parse(name: &str) -> Option<Self> {
        Some(match name {
            "list_files" => Self::ListFiles,
            "read_file" => Self::ReadFile,
            "search_files" => Self::SearchFiles,
            "write_file" => Self::WriteFile,
            "move_files" => Self::MoveFiles,
            "copy_files" => Self::CopyFiles,
            "make_folders" => Self::MakeFolders,
            "delete_files" => Self::DeleteFiles,
            _ => return None,
        })
    }
}

/// What a tool produced: the `result` JSON, the file to upload for
/// `read_file`, and the path it touched (for the activity log).
#[derive(Debug, Default)]
pub struct ToolOutput {
    pub result: Value,
    pub file: Option<(String, Vec<u8>)>,
    pub path: Option<String>,
}

impl ToolOutput {
    fn result(result: Value) -> Self {
        Self { result, file: None, path: None }
    }
}

/// The bytes a `write_file` wants fetched before it runs.
pub struct Download<'a> {
    pub url: &'a str,
    pub size: Option<u64>,
}

/// The download a call needs first: a `write_file` naming `content_url`.
pub fn download_of(tool: Tool, args: &Map<String, Value>) -> Option<Download<'_>> {
    if tool != Tool::WriteFile {
        return None;
    }
    let url = args.get("content_url").and_then(Value::as_str).filter(|url| !url.is_empty())?;
    Some(Download { url, size: args.get("size").and_then(Value::as_u64) })
}

/// Runs `tool` on `grant`. `versions` is where replaced files' old content
/// goes; `downloaded` holds the bytes of a `write_file` that names
/// `content_url`, fetched by the caller ([`download_of`]).
pub fn run(
    tool: Tool,
    args: &Map<String, Value>,
    grant: &GrantRoot,
    versions: &Path,
    downloaded: Option<Vec<u8>>,
) -> Result<ToolOutput, ToolError> {
    match tool {
        Tool::ListFiles => read::list_files(args, &grant.root),
        Tool::ReadFile => read::read_file(args, &grant.root),
        Tool::SearchFiles => read::search_files(args, &grant.root),
        Tool::WriteFile => write::write_file(args, grant, versions, downloaded),
        Tool::MoveFiles => ops::move_files(args, grant),
        Tool::CopyFiles => ops::copy_files(args, grant),
        Tool::MakeFolders => ops::make_folders(args, grant),
        Tool::DeleteFiles => ops::delete_files(args, grant),
    }
}

/// The contract's opaque version: modified time (ns since the epoch) and size.
pub fn version_of(meta: &fs::Metadata) -> String {
    let nanos = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_nanos());
    format!("{nanos}-{}", meta.len())
}

fn string_arg<'a>(args: &'a Map<String, Value>, name: &str) -> Result<&'a str, ToolError> {
    args.get(name)
        .and_then(Value::as_str)
        .ok_or_else(|| ToolError::bad_arguments(&format!("`{name}` must be a string")))
}

fn optional_string_arg<'a>(
    args: &'a Map<String, Value>,
    name: &str,
) -> Result<Option<&'a str>, ToolError> {
    match args.get(name) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(value)) => Ok(Some(value)),
        Some(_) => Err(ToolError::bad_arguments(&format!("`{name}` must be a string"))),
    }
}

/// An existing file or folder under `root`.
fn existing(root: &Path, raw: &str) -> Result<(PathBuf, fs::Metadata), ToolError> {
    let path = resolve(root, &segments(raw)?)?;
    let meta = fs::metadata(&path).map_err(|e| ToolError::io(&e))?;
    Ok((path, meta))
}

/// Visits every entry under `start`, depth first and sorted by name,
/// without following links. Stops after `limit` entries (answering `true`:
/// truncated) or when `visit` breaks (answering `false`).
fn walk(
    start: &Path,
    limit: usize,
    mut visit: impl FnMut(&Path, &fs::Metadata) -> ControlFlow<()>,
) -> bool {
    let mut stack = vec![start.to_path_buf()];
    let mut seen = 0usize;
    while let Some(dir) = stack.pop() {
        let Ok(read) = fs::read_dir(&dir) else { continue };
        let mut entries: Vec<_> = read.filter_map(Result::ok).collect();
        entries.sort_by_key(fs::DirEntry::file_name);
        let mut subdirs = Vec::new();
        for entry in entries {
            let Ok(kind) = entry.file_type() else { continue };
            // Symbolic links and junctions are skipped: they can lead out.
            if kind.is_symlink() {
                continue;
            }
            let Ok(meta) = entry.metadata() else { continue };
            if seen >= limit {
                return true;
            }
            seen += 1;
            let path = entry.path();
            if visit(&path, &meta).is_break() {
                return false;
            }
            if kind.is_dir() {
                subdirs.push(path);
            }
        }
        stack.extend(subdirs.into_iter().rev());
    }
    false
}

#[cfg(test)]
mod fixture {
    //! A small granted folder for the tool tests.

    use std::fs;

    use serde_json::{Map, Value};

    use super::{run, Tool, ToolOutput};
    use crate::folders::grants::GrantRoot;
    use crate::folders::tests::TempDir;
    use crate::folders::ToolError;

    pub struct Fixture {
        pub dir: TempDir,
        pub versions: TempDir,
        pub grant: GrantRoot,
    }

    /// `Scans/a.txt` (two lines of text) and `notiz.md` (`# Notiz`).
    pub fn fixture(writable: bool) -> Fixture {
        let dir = TempDir::new();
        let versions = TempDir::new();
        let root = dir.canonical();
        fs::create_dir_all(root.join("Scans")).unwrap_or_default();
        fs::write(root.join("Scans").join("a.txt"), "Rechnung Stadtwerke\nzweite Zeile")
            .unwrap_or_default();
        fs::write(root.join("notiz.md"), "# Notiz").unwrap_or_default();
        Fixture { dir, versions, grant: GrantRoot { root, writable } }
    }

    #[allow(clippy::needless_pass_by_value)]
    pub fn args(value: Value) -> Map<String, Value> {
        value.as_object().cloned().unwrap_or_default()
    }

    /// Runs `tool` (by its contract name) on the fixture.
    pub fn call(f: &Fixture, tool: &str, value: Value) -> Result<ToolOutput, ToolError> {
        call_with(f, tool, value, None)
    }

    pub fn call_with(
        f: &Fixture,
        tool: &str,
        value: Value,
        downloaded: Option<Vec<u8>>,
    ) -> Result<ToolOutput, ToolError> {
        let tool = Tool::parse(tool).ok_or_else(|| ToolError::bad_arguments("unknown tool"))?;
        run(tool, &args(value), &f.grant, &f.versions.0, downloaded)
    }

    /// The code of a failed call, as the contract spells it.
    pub fn code_of(result: Result<ToolOutput, ToolError>) -> Option<&'static str> {
        result.err().map(|e| e.code.as_str())
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::fixture::args;
    use super::*;

    #[test]
    fn parses_the_tools_it_runs_only() {
        assert_eq!(Tool::parse("write_file"), Some(Tool::WriteFile));
        assert_eq!(Tool::parse("delete_files"), Some(Tool::DeleteFiles));
        assert_eq!(Tool::parse("format_disk"), None);
    }

    #[test]
    fn downloads_only_for_a_write_with_a_content_url() {
        let with_url = args(json!({"content_url": "/x", "size": 3}));
        assert_eq!(
            download_of(Tool::WriteFile, &with_url).map(|d| (d.url, d.size)),
            Some(("/x", Some(3)))
        );
        assert!(download_of(Tool::ReadFile, &with_url).is_none());
        assert!(download_of(Tool::WriteFile, &args(json!({"content_url": ""}))).is_none());
        assert!(download_of(Tool::WriteFile, &args(json!({"content": "x"}))).is_none());
    }
}
