//! Tools that only read: `list_files`, `read_file`, `search_files`, and the
//! text of a file for the diff on an approval card ([`read_text`]).

use std::borrow::Cow;
use std::fs;
use std::ops::ControlFlow;
use std::path::Path;

use encoding_rs::WINDOWS_1252;
use serde_json::{json, Map, Value};

use super::{existing, optional_string_arg, string_arg, version_of, walk, ToolOutput};
use crate::folders::resolve::relative;
use crate::folders::ToolError;

/// Most entries a listing returns.
const MAX_LIST_ENTRIES: usize = 2000;
/// Largest file `read_file` sends.
const MAX_READ_BYTES: u64 = 20 * 1024 * 1024;
/// Most entries a search looks at.
const MAX_SEARCH_VISITS: usize = 20_000;
const MAX_SEARCH_MATCHES: usize = 50;
const MAX_SEARCH_FILE_BYTES: u64 = 1024 * 1024;
const MAX_EXCERPT_CHARS: usize = 200;
const MAX_QUERY_CHARS: usize = 500;
/// Largest text [`read_text`] hands the UI for a diff.
const MAX_TEXT_BYTES: u64 = 200 * 1024;

/// Extensions whose content `search_files` reads as text.
const TEXT_EXTENSIONS: &[&str] = &[
    "txt", "md", "markdown", "csv", "tsv", "json", "xml", "html", "htm", "yaml", "yml", "ini",
    "log", "tex", "py", "js", "ts", "rs", "java", "c", "h", "cpp", "css", "sql", "toml",
];

pub(super) fn list_files(args: &Map<String, Value>, root: &Path) -> Result<ToolOutput, ToolError> {
    let directory = optional_string_arg(args, "directory")?.unwrap_or("");
    let (start, meta) = existing(root, directory)?;
    if !meta.is_dir() {
        return Err(ToolError::bad_arguments("not a folder"));
    }
    let mut entries = Vec::new();
    let truncated = walk(&start, MAX_LIST_ENTRIES, |path, meta| {
        let rel = relative(root, path);
        entries.push(if meta.is_dir() {
            json!({"path": rel, "dir": true})
        } else {
            json!({"path": rel, "dir": false, "size": meta.len(), "version": version_of(meta)})
        });
        ControlFlow::Continue(())
    });
    Ok(ToolOutput {
        result: json!({"entries": entries, "truncated": truncated}),
        file: None,
        path: Some(relative(root, &start)),
    })
}

pub(super) fn read_file(args: &Map<String, Value>, root: &Path) -> Result<ToolOutput, ToolError> {
    let (path, meta) = existing(root, string_arg(args, "path")?)?;
    if !meta.is_file() {
        return Err(ToolError::bad_arguments("not a file"));
    }
    if meta.len() > MAX_READ_BYTES {
        return Err(ToolError::too_large("the file is larger than the client sends"));
    }
    let bytes = fs::read(&path).map_err(|e| ToolError::io(&e))?;
    let rel = relative(root, &path);
    let name = path.file_name().map_or_else(|| "file".to_owned(), |n| n.to_string_lossy().into());
    Ok(ToolOutput {
        result: json!({"path": rel, "size": meta.len(), "version": version_of(&meta)}),
        file: Some((name, bytes)),
        path: Some(rel),
    })
}

pub(super) fn search_files(
    args: &Map<String, Value>,
    root: &Path,
) -> Result<ToolOutput, ToolError> {
    let query = string_arg(args, "query")?.trim();
    if query.is_empty() || query.chars().count() > MAX_QUERY_CHARS {
        return Err(ToolError::bad_arguments("`query` must be 1 to 500 characters"));
    }
    let needle = query.to_lowercase();
    let mut matches = Vec::new();
    let mut name_only = false;
    let mut truncated = walk(root, MAX_SEARCH_VISITS, |path, meta| {
        let rel = relative(root, path);
        let name = path.file_name().map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default();
        if name.contains(&needle) {
            matches.push(json!({"path": rel}));
        } else if meta.is_file() && meta.len() <= MAX_SEARCH_FILE_BYTES && is_text(path) {
            if is_online_only(meta) {
                name_only = true;
            } else if let Some(excerpt) = excerpt(path, &needle) {
                matches.push(json!({"path": rel, "excerpt": excerpt}));
            }
        }
        // One match past the cap tells that there are more.
        if matches.len() > MAX_SEARCH_MATCHES {
            ControlFlow::Break(())
        } else {
            ControlFlow::Continue(())
        }
    });
    if matches.len() > MAX_SEARCH_MATCHES {
        matches.truncate(MAX_SEARCH_MATCHES);
        truncated = true;
    }
    // The contract's only word for "not everything was searched".
    truncated |= name_only;
    Ok(ToolOutput::result(json!({"matches": matches, "truncated": truncated})))
}

/// Whether reading the file would fetch it first (`OneDrive` Files On-Demand
/// and the like): `OFFLINE`, `RECALL_ON_OPEN` or `RECALL_ON_DATA_ACCESS`.
#[cfg(windows)]
fn is_online_only(meta: &fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    meta.file_attributes() & (0x1000 | 0x4_0000 | 0x40_0000) != 0
}

#[cfg(not(windows))]
fn is_online_only(_meta: &fs::Metadata) -> bool {
    false
}

fn is_text(path: &Path) -> bool {
    path.extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase())
        .is_some_and(|e| TEXT_EXTENSIONS.contains(&e.as_str()))
}

/// The first line containing `needle`, cut to `MAX_EXCERPT_CHARS`.
fn excerpt(path: &Path, needle: &str) -> Option<String> {
    let bytes = fs::read(path).ok()?;
    let text = decode(&bytes);
    let line = text.lines().find(|line| line.to_lowercase().contains(needle))?;
    Some(line.trim().chars().take(MAX_EXCERPT_CHARS).collect())
}

/// A file's text: UTF-8, or UTF-16 by its byte order mark, or else
/// Windows-1252, which German Excel and older editors write. A UTF-8 byte
/// order mark is removed.
fn decode(bytes: &[u8]) -> Cow<'_, str> {
    match std::str::from_utf8(bytes) {
        Ok(text) => Cow::Borrowed(text.strip_prefix('\u{FEFF}').unwrap_or(text)),
        // `decode` follows a byte order mark over the encoding it is called on.
        Err(_) => WINDOWS_1252.decode(bytes).0,
    }
}

/// The text of a file in `root`, for the diff on an approval card; `None`
/// when it does not exist, is too large or is not UTF-8. Stays on the PC.
pub fn read_text(root: &Path, raw: &str) -> Option<String> {
    let (path, meta) = existing(root, raw).ok()?;
    if !meta.is_file() || meta.len() > MAX_TEXT_BYTES {
        return None;
    }
    String::from_utf8(fs::read(path).ok()?).ok()
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::read_text;
    use crate::folders::tools::fixture::{call, code_of, fixture};

    #[test]
    fn lists_reads_and_searches() {
        let f = fixture(false);
        let listed = call(&f, "list_files", json!({})).map(|o| o.result).unwrap_or_default();
        let paths: Vec<_> =
            listed["entries"].as_array().into_iter().flatten().map(|e| e["path"].clone()).collect();
        assert_eq!(paths, vec![json!("Scans"), json!("notiz.md"), json!("Scans/a.txt")]);
        assert_eq!(listed["truncated"], json!(false));

        let read = call(&f, "read_file", json!({"path": "Scans/a.txt"}));
        let Ok(read) = read else { panic!("read failed") };
        assert_eq!(read.file.as_ref().map(|(n, _)| n.as_str()), Some("a.txt"));
        assert_eq!(read.result["path"], json!("Scans/a.txt"));

        let found = call(&f, "search_files", json!({"query": "stadtwerke"}))
            .map(|o| o.result)
            .unwrap_or_default();
        assert_eq!(found["matches"][0]["path"], json!("Scans/a.txt"));
        assert_eq!(found["matches"][0]["excerpt"], json!("Rechnung Stadtwerke"));
        let by_name = call(&f, "search_files", json!({"query": "NOTIZ"})).map(|o| o.result);
        assert_eq!(by_name.map(|r| r["matches"][0]["path"].clone()).ok(), Some(json!("notiz.md")));
    }

    #[test]
    fn refuses_what_it_must() {
        let f = fixture(false);
        assert_eq!(code_of(call(&f, "read_file", json!({"path": "../x"}))), Some("outside_grant"));
        assert_eq!(code_of(call(&f, "read_file", json!({"path": "fehlt.txt"}))), Some("not_found"));
        assert_eq!(code_of(call(&f, "read_file", json!({}))), Some("bad_arguments"));
        assert_eq!(
            code_of(call(&f, "list_files", json!({"directory": "notiz.md"}))),
            Some("bad_arguments")
        );
    }

    #[test]
    fn reads_text_for_a_diff() {
        let f = fixture(false);
        assert_eq!(read_text(&f.grant.root, "notiz.md").as_deref(), Some("# Notiz"));
        assert_eq!(read_text(&f.grant.root, "fehlt.md"), None);
        assert_eq!(read_text(&f.grant.root, "../notiz.md"), None);
    }

    #[test]
    fn searches_windows_1252_and_utf_16_files() {
        let f = fixture(false);
        let root = &f.grant.root;
        // As German Excel writes a CSV.
        std::fs::write(root.join("liste.csv"), b"Name;Ort\r\nM\xFCller;K\xF6ln\r\n")
            .unwrap_or_default();
        let utf16: Vec<u8> =
            "\u{FEFF}Herr Jäger".encode_utf16().flat_map(u16::to_le_bytes).collect();
        std::fs::write(root.join("wide.txt"), utf16).unwrap_or_default();
        std::fs::write(root.join("bom.txt"), "\u{FEFF}Frau Öz").unwrap_or_default();
        let excerpt = |query: &str| {
            call(&f, "search_files", json!({"query": query}))
                .map(|o| o.result["matches"][0]["excerpt"].clone())
                .ok()
        };
        assert_eq!(excerpt("müller"), Some(json!("Müller;Köln")));
        assert_eq!(excerpt("jäger"), Some(json!("Herr Jäger")));
        assert_eq!(excerpt("öz"), Some(json!("Frau Öz")));
    }

    /// An online-only file would be downloaded by reading it.
    #[cfg(windows)]
    #[test]
    fn searches_an_online_only_file_by_name_only() {
        use std::io::Write as _;
        use std::os::windows::fs::OpenOptionsExt;
        const OFFLINE: u32 = 0x1000;
        let f = fixture(false);
        let mut cloud = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .attributes(OFFLINE)
            .open(f.grant.root.join("wolke.txt"))
            .unwrap_or_else(|e| panic!("cannot create: {e}"));
        cloud.write_all(b"Geheimwort").unwrap_or_default();
        drop(cloud);
        let found = |query: &str| {
            call(&f, "search_files", json!({"query": query})).map(|o| o.result).unwrap_or_default()
        };
        let by_content = found("geheimwort");
        assert_eq!(by_content["matches"], json!([]));
        assert_eq!(by_content["truncated"], json!(true), "not everything was searched");
        assert_eq!(found("wolke")["matches"], json!([{"path": "wolke.txt"}]));
    }
}
