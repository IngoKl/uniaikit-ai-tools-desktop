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
//!
//! **Some calls need the person (BUG-0351).** A delete, a write onto an
//! existing file, and a write, move or copy to a place where it would run
//! by itself or be a new program (`autorun.rs`) run only as `confirmed`: what the person said
//! yes to in a dialog the core showed ([`destructive`] says which calls
//! need it). Without that yes a delete is refused whole, and a write that
//! would replace a file (one that appeared after the check, too) or an item
//! that would run by itself is refused with `not_confirmed`.

pub(super) mod autorun;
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
/// `content_url`, fetched by the caller ([`download_of`]). `confirmed` is
/// what [`destructive`] named and the person agreed to; the yes covers
/// nothing else.
pub fn run(
    tool: Tool,
    args: &Map<String, Value>,
    grant: &GrantRoot,
    versions: &Path,
    downloaded: Option<Vec<u8>>,
    confirmed: Option<&Destructive>,
) -> Result<ToolOutput, ToolError> {
    match tool {
        Tool::ListFiles => read::list_files(args, &grant.root),
        Tool::ReadFile => read::read_file(args, &grant.root),
        Tool::SearchFiles => read::search_files(args, &grant.root),
        Tool::WriteFile => write::write_file(args, grant, versions, downloaded, confirmed),
        Tool::MoveFiles => ops::move_files(args, grant, confirmed),
        Tool::CopyFiles => ops::copy_files(args, grant, confirmed),
        Tool::MakeFolders => ops::make_folders(args, grant),
        Tool::DeleteFiles => ops::delete_files(args, grant, confirmed),
    }
}

/// What the person confirms before a call runs (BUG-0351). Moves and copies
/// never replace (a taken name fails), so only where they lead can need it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Destructive {
    /// `delete_files`: the items as the call names them.
    Delete(Vec<String>),
    /// `write_file` onto a file that exists.
    Replace(String),
    /// `write_file`, `move_files` or `copy_files` to a place where it would
    /// run by itself, or that makes a new program (`autorun.rs`): those
    /// targets, as the call names them.
    Autorun(Vec<String>),
}

/// The confirmation a call needs before it runs, or `None`. Only for a
/// writable grant (a read-only one refuses the call anyway).
pub fn destructive(
    tool: Tool,
    args: &Map<String, Value>,
    grant: &GrantRoot,
) -> Option<Destructive> {
    if !grant.writable {
        return None;
    }
    match tool {
        Tool::DeleteFiles => {
            let items: Vec<String> = args
                .get("paths")?
                .as_array()?
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect();
            (!items.is_empty()).then_some(Destructive::Delete(items))
        }
        Tool::WriteFile => {
            let raw = args.get("path")?.as_str()?;
            let path = resolve(&grant.root, &segments(raw).ok()?).ok()?;
            if fs::metadata(&path).is_ok_and(|m| m.is_file()) {
                // `expected_version: null` creates a new file only.
                let new_only = args.get("expected_version").is_some_and(Value::is_null);
                return (!new_only).then(|| Destructive::Replace(raw.to_owned()));
            }
            autorun::needs_yes(&grant.root, &path, None)
                .then(|| Destructive::Autorun(vec![raw.to_owned()]))
        }
        Tool::MoveFiles | Tool::CopyFiles => {
            let place = |raw: &str| segments(raw).and_then(|parts| resolve(&grant.root, &parts));
            let asks = |from: Option<&str>, to: &str| {
                // A folder is no program, whatever its name ends in.
                let from = from.and_then(|raw| place(raw).ok()).filter(|path| !path.is_dir());
                place(to).is_ok_and(|to| autorun::needs_yes(&grant.root, &to, from.as_deref()))
            };
            let items: Vec<String> = args
                .get(transfer_key(tool))?
                .as_array()?
                .iter()
                .filter_map(|item| {
                    let to = item.get("to")?.as_str()?;
                    let from = item.get("from").and_then(Value::as_str);
                    asks(from, to).then(|| to.to_owned())
                })
                .collect();
            (!items.is_empty()).then_some(Destructive::Autorun(items))
        }
        _ => None,
    }
}

/// Where a move or a copy lists its `{from, to}` items.
fn transfer_key(tool: Tool) -> &'static str {
    if tool == Tool::MoveFiles {
        "moves"
    } else {
        "copies"
    }
}

/// Checks a request's arguments before anything runs: the shapes the
/// contract names, and every path relative and free of escapes and names
/// Windows would alias ([`segments`]). The request comes from the web
/// view; one path out of the grant refuses the whole call.
pub fn validate(tool: Tool, args: &Map<String, Value>) -> Result<(), ToolError> {
    let path = |name: &str| string_arg(args, name).and_then(segments).map(|_| ());
    match tool {
        Tool::ListFiles => {
            optional_string_arg(args, "directory")?.map_or(Ok(()), |d| segments(d).map(|_| ()))
        }
        Tool::ReadFile => path("path"),
        Tool::SearchFiles => string_arg(args, "query").map(|_| ()),
        Tool::WriteFile => {
            if !args.contains_key("content_url") {
                string_arg(args, "content")?;
            }
            path("path")
        }
        Tool::MoveFiles | Tool::CopyFiles => {
            for item in batch(args, transfer_key(tool))? {
                let fields = item
                    .as_object()
                    .ok_or_else(|| ToolError::bad_arguments("each item is `{from, to}`"))?;
                string_arg(fields, "from").and_then(segments)?;
                string_arg(fields, "to").and_then(segments)?;
            }
            Ok(())
        }
        Tool::MakeFolders | Tool::DeleteFiles => {
            for item in batch(args, "paths")? {
                segments(
                    item.as_str()
                        .ok_or_else(|| ToolError::bad_arguments("each path is a string"))?,
                )?;
            }
            Ok(())
        }
    }
}

/// A batch's list under `key` (its length is checked by the tool).
fn batch<'a>(args: &'a Map<String, Value>, key: &str) -> Result<&'a Vec<Value>, ToolError> {
    args.get(key)
        .and_then(Value::as_array)
        .ok_or_else(|| ToolError::bad_arguments(&format!("`{key}` must be a list")))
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

    use super::{destructive, run, Tool, ToolOutput};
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

    /// Runs `tool` (by its contract name) on the fixture; the person says
    /// yes to whatever it asks.
    pub fn call(f: &Fixture, tool: &str, value: Value) -> Result<ToolOutput, ToolError> {
        call_with(f, tool, value, None)
    }

    /// Runs `tool` without the person's confirmation.
    pub fn call_unconfirmed(
        f: &Fixture,
        tool: &str,
        value: Value,
    ) -> Result<ToolOutput, ToolError> {
        let tool = Tool::parse(tool).ok_or_else(|| ToolError::bad_arguments("unknown tool"))?;
        run(tool, &args(value), &f.grant, &f.versions.0, None, None)
    }

    pub fn call_with(
        f: &Fixture,
        tool: &str,
        value: Value,
        downloaded: Option<Vec<u8>>,
    ) -> Result<ToolOutput, ToolError> {
        let tool = Tool::parse(tool).ok_or_else(|| ToolError::bad_arguments("unknown tool"))?;
        let args = args(value);
        let confirmed = destructive(tool, &args, &f.grant);
        run(tool, &args, &f.grant, &f.versions.0, downloaded, confirmed.as_ref())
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

    #[test]
    fn names_deletes_and_replacing_writes_as_destructive() {
        let f = fixture::fixture(true);
        let delete = args(json!({"paths": ["notiz.md", "Scans"]}));
        assert_eq!(
            destructive(Tool::DeleteFiles, &delete, &f.grant),
            Some(Destructive::Delete(vec!["notiz.md".into(), "Scans".into()]))
        );
        let replace = args(json!({"path": "notiz.md", "content": "x"}));
        assert_eq!(
            destructive(Tool::WriteFile, &replace, &f.grant),
            Some(Destructive::Replace("notiz.md".into()))
        );
        let versioned =
            args(json!({"path": "notiz.md", "content": "x", "expected_version": "1-1"}));
        assert!(destructive(Tool::WriteFile, &versioned, &f.grant).is_some());
        for harmless in [
            (Tool::WriteFile, json!({"path": "neu.md", "content": "x"})),
            (
                Tool::WriteFile,
                json!({"path": "notiz.md", "content": "x", "expected_version": null}),
            ),
            (Tool::MoveFiles, json!({"moves": [{"from": "notiz.md", "to": "a.md"}]})),
            (Tool::CopyFiles, json!({"copies": [{"from": "notiz.md", "to": "Scans/a.txt"}]})),
            (Tool::ReadFile, json!({"path": "notiz.md"})),
            (Tool::WriteFile, json!({"path": "aufraeumen.ps1", "content": "x"})),
        ] {
            assert_eq!(destructive(harmless.0, &args(harmless.1), &f.grant), None);
        }
        let ro = fixture::fixture(false);
        assert_eq!(destructive(Tool::DeleteFiles, &delete, &ro.grant), None);
    }

    #[test]
    fn asks_before_something_new_would_run_by_itself() {
        let f = fixture::fixture(true);
        let asks = |tool, value| destructive(tool, &args(value), &f.grant);
        let autorun = |items: &[&str]| {
            Some(Destructive::Autorun(items.iter().map(|&item| item.to_owned()).collect()))
        };
        let hook = ".git/hooks/pre-commit";
        assert_eq!(asks(Tool::WriteFile, json!({"path": hook, "content": "x"})), autorun(&[hook]));
        assert_eq!(
            asks(Tool::WriteFile, json!({"path": hook, "content": "x", "expected_version": null})),
            autorun(&[hook])
        );
        // Only the items that would: the others need no yes.
        assert_eq!(
            asks(
                Tool::MoveFiles,
                json!({"moves": [
                    {"from": "notiz.md", "to": "PowerShell/profile.ps1"},
                    {"from": "Scans/a.txt", "to": "b.txt"},
                    {"from": "Scans", "to": "Projekt/.vscode"}
                ]})
            ),
            autorun(&["PowerShell/profile.ps1", "Projekt/.vscode"])
        );
        assert_eq!(
            asks(
                Tool::CopyFiles,
                json!({"copies": [{"from": "notiz.md", "to": "Rechnung.pdf.lnk"}]})
            ),
            autorun(&["Rechnung.pdf.lnk"])
        );
        assert_eq!(
            asks(Tool::WriteFile, json!({"path": "setup.exe", "content": "x"})),
            autorun(&["setup.exe"])
        );
        assert_eq!(
            asks(
                Tool::MoveFiles,
                json!({"moves": [
                    {"from": "notiz.md", "to": "notiz.exe"},
                    {"from": "alt.exe", "to": "Programme/alt.exe"}
                ]})
            ),
            autorun(&["notiz.exe"])
        );
    }

    #[test]
    fn validates_shapes_and_paths_before_anything_runs() {
        let ok = |tool, value| validate(tool, &args(value)).map_err(|e| e.code.as_str());
        assert_eq!(ok(Tool::ReadFile, json!({"path": "Scans/a.txt"})), Ok(()));
        assert_eq!(ok(Tool::ListFiles, json!({})), Ok(()));
        assert_eq!(ok(Tool::ListFiles, json!({"directory": "../.."})), Err("outside_grant"));
        assert_eq!(ok(Tool::ReadFile, json!({"path": "C:/Windows/win.ini"})), Err("outside_grant"));
        assert_eq!(ok(Tool::ReadFile, json!({})), Err("bad_arguments"));
        assert_eq!(ok(Tool::WriteFile, json!({"path": "a.md"})), Err("bad_arguments"));
        assert_eq!(ok(Tool::WriteFile, json!({"path": "a.md", "content_url": "/x"})), Ok(()));
        assert_eq!(
            ok(
                Tool::MoveFiles,
                json!({"moves": [{"from": "a", "to": "b"}, {"from": "a", "to": "../b"}]})
            ),
            Err("outside_grant")
        );
        assert_eq!(ok(Tool::CopyFiles, json!({"copies": ["a"]})), Err("bad_arguments"));
        assert_eq!(ok(Tool::DeleteFiles, json!({"paths": ["a", "..\\b"]})), Err("outside_grant"));
        assert_eq!(ok(Tool::DeleteFiles, json!({"paths": [3]})), Err("bad_arguments"));
        assert_eq!(ok(Tool::MakeFolders, json!({"paths": "a"})), Err("bad_arguments"));
    }
}
