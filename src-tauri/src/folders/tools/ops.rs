//! Batch tools on files and folders of any type: `move_files`,
//! `copy_files`, `make_folders`, `delete_files`.
//!
//! Each call takes a list (at most [`MAX_BATCH_ITEMS`]) and answers per
//! item `done` or `failed` with a code; a read-only grant refuses the whole
//! call. Both ends of every item are resolved inside the grant.
//!
//! **Never replaces.** A taken target fails with `file_exists`; a move that
//! only changes a name's capitalization is a rename of the item itself. A file is
//! moved with a hard link and a delete (the link fails on a taken name); a
//! folder, or a file on a drive without hard links (FAT), is renamed after
//! checking the target is free, which leaves a tiny race with another
//! program creating that name in between. A folder is never moved or
//! copied into itself, whatever the case of the names (Windows names are
//! case-insensitive).
//!
//! **Never plants unasked.** An item whose target would run by itself or
//! become a program (`autorun.rs`) fails with `not_confirmed` unless the person agreed to
//! that target. Judged as its turn comes: an earlier item can have moved a
//! link that leads there.
//!
//! **Never deletes outright.** `delete_files` sends files and folders (with
//! their contents) to the Recycle Bin; where the bin cannot take an item (a
//! drive without one, a host other than Windows) it fails with
//! `trash_unavailable` and the item stays. A link or junction is trashed as
//! the link itself, never followed to its target. The granted folder itself
//! cannot be deleted (`outside_grant`).

use std::fs::{self, OpenOptions};
use std::io;
use std::ops::ControlFlow;
use std::path::Path;

use serde_json::{json, Map, Value};

use super::{autorun, string_arg, walk, Destructive, ToolOutput};
use crate::folders::grants::GrantRoot;
use crate::folders::resolve::{
    check_inside, check_new_names, real_place, relative, resolve, segments,
};
use crate::folders::{ToolCode, ToolError};

/// Most items one call takes.
const MAX_BATCH_ITEMS: usize = 200;
/// Most entries one folder copy copies.
const MAX_COPY_ENTRIES: usize = 20_000;

#[derive(Clone, Copy)]
enum Transfer {
    Move,
    Copy,
}

pub(super) fn move_files(
    args: &Map<String, Value>,
    grant: &GrantRoot,
    confirmed: Option<&Destructive>,
) -> Result<ToolOutput, ToolError> {
    transfers(args, grant, "moves", Transfer::Move, confirmed)
}

pub(super) fn copy_files(
    args: &Map<String, Value>,
    grant: &GrantRoot,
    confirmed: Option<&Destructive>,
) -> Result<ToolOutput, ToolError> {
    transfers(args, grant, "copies", Transfer::Copy, confirmed)
}

pub(super) fn make_folders(
    args: &Map<String, Value>,
    grant: &GrantRoot,
) -> Result<ToolOutput, ToolError> {
    let items = batch_items(args, grant, "paths")?;
    let (mut done, mut failed) = (Vec::new(), Vec::new());
    for item in items {
        let raw = item.as_str().unwrap_or_default();
        match make_folder(&grant.root, raw) {
            Ok(path) => done.push(json!(path)),
            Err(error) => failed.push(json!({"path": raw, "code": error.code})),
        }
    }
    Ok(ToolOutput::result(json!({"done": done, "failed": failed})))
}

pub(super) fn delete_files(
    args: &Map<String, Value>,
    grant: &GrantRoot,
    confirmed: Option<&Destructive>,
) -> Result<ToolOutput, ToolError> {
    let items = batch_items(args, grant, "paths")?;
    if !matches!(confirmed, Some(Destructive::Delete(_))) {
        return Err(ToolError::not_confirmed());
    }
    let (mut done, mut failed) = (Vec::new(), Vec::new());
    for item in items {
        let raw = item.as_str().unwrap_or_default();
        match delete(&grant.root, raw) {
            Ok(path) => done.push(json!(path)),
            Err(error) => failed.push(json!({"path": raw, "code": error.code})),
        }
    }
    Ok(ToolOutput::result(json!({"done": done, "failed": failed})))
}

/// The items of a batch call under `key`, checked: a writable grant and a
/// list of 1 to [`MAX_BATCH_ITEMS`] items.
fn batch_items<'a>(
    args: &'a Map<String, Value>,
    grant: &GrantRoot,
    key: &str,
) -> Result<&'a Vec<Value>, ToolError> {
    if !grant.writable {
        return Err(ToolError::read_only());
    }
    let items = args
        .get(key)
        .and_then(Value::as_array)
        .ok_or_else(|| ToolError::bad_arguments(&format!("`{key}` must be a list")))?;
    if items.is_empty() || items.len() > MAX_BATCH_ITEMS {
        return Err(ToolError::bad_arguments("between 1 and 200 items"));
    }
    Ok(items)
}

/// Moves or copies every `{from, to}` item of `key`.
fn transfers(
    args: &Map<String, Value>,
    grant: &GrantRoot,
    key: &str,
    kind: Transfer,
    confirmed: Option<&Destructive>,
) -> Result<ToolOutput, ToolError> {
    let items = batch_items(args, grant, key)?;
    let (mut done, mut failed) = (Vec::new(), Vec::new());
    for item in items {
        let fields = item.as_object().cloned().unwrap_or_default();
        match transfer(&grant.root, &fields, kind, confirmed) {
            Ok((from, to)) => done.push(json!({"from": from, "to": to})),
            Err(error) => {
                let from = fields.get("from").cloned().unwrap_or(Value::Null);
                failed.push(json!({"from": from, "code": error.code}));
            }
        }
    }
    Ok(ToolOutput::result(json!({"done": done, "failed": failed})))
}

/// Moves or copies one `{from, to}` item inside `root`; never replaces.
fn transfer(
    root: &Path,
    item: &Map<String, Value>,
    kind: Transfer,
    confirmed: Option<&Destructive>,
) -> Result<(String, String), ToolError> {
    let target = string_arg(item, "to")?;
    let from_parts = segments(string_arg(item, "from")?)?;
    let to_parts = segments(target)?;
    if from_parts.is_empty() || to_parts.is_empty() {
        return Err(ToolError::bad_arguments("the granted folder itself cannot be moved"));
    }
    check_new_names(root, &to_parts)?;
    let from = resolve(root, &from_parts)?;
    let to = resolve(root, &to_parts)?;
    let meta = fs::symlink_metadata(&from).map_err(|e| ToolError::io(&e))?;
    if meta.file_type().is_symlink() {
        return Err(ToolError::bad_arguments("links are not moved or copied"));
    }
    // A folder is no program, whatever its name ends in.
    let from_file = (!meta.is_dir()).then_some(from.as_path());
    autorun::check(root, &to, from_file, target, confirmed)?;
    // Before the checks below: the taken target is the item itself.
    if matches!(kind, Transfer::Move) && only_case_differs(&from, &to) {
        fs::rename(&from, &to).map_err(|e| ToolError::io(&e))?;
        return Ok((relative(root, &from), relative(root, &to)));
    }
    if meta.is_dir() && into_itself(root, &from, &to)? {
        return Err(ToolError::bad_arguments("a folder cannot go into itself"));
    }
    if fs::symlink_metadata(&to).is_ok() {
        return Err(ToolError::name_taken());
    }
    let parent = to.parent().ok_or_else(|| ToolError::outside_grant("no parent"))?;
    fs::create_dir_all(parent).map_err(|e| ToolError::io(&e))?;
    check_inside(root, parent)?;
    match (kind, meta.is_dir()) {
        (Transfer::Copy, true) => copy_folder(&from, &to)?,
        (Transfer::Copy, false) => copy_file(&from, &to)?,
        (Transfer::Move, true) => fs::rename(&from, &to).map_err(|e| ToolError::io(&e))?,
        (Transfer::Move, false) => move_file(&from, &to)?,
    }
    Ok((relative(root, &from), relative(root, &to)))
}

/// Whether `to` is `from` itself, in the same folder, with its name
/// capitalized differently: the one move onto a "taken" name.
fn only_case_differs(from: &Path, to: &Path) -> bool {
    let (Some(old), Some(new)) = (from.file_name(), to.file_name()) else { return false };
    let same = |a: &Path, b: &Path| matches!((fs::canonicalize(a), fs::canonicalize(b)), (Ok(a), Ok(b)) if a == b);
    old != new
        && old.to_string_lossy().to_lowercase() == new.to_string_lossy().to_lowercase()
        && from.parent().zip(to.parent()).is_some_and(|(a, b)| same(a, b))
        && same(from, to)
}

/// Whether `to` lies inside the folder `from`, judged by where both really
/// are. Comparing the raw paths would miss `Scans` → `scans/x` on Windows.
fn into_itself(root: &Path, from: &Path, to: &Path) -> Result<bool, ToolError> {
    let from = fs::canonicalize(from).map_err(|e| ToolError::io(&e))?;
    Ok(real_place(root, to)?.starts_with(&from))
}

/// A hard link fails on a taken name, so the move never replaces a file;
/// without hard links (FAT drives) the free name was checked just before.
fn move_file(from: &Path, to: &Path) -> Result<(), ToolError> {
    match fs::hard_link(from, to) {
        Ok(()) => fs::remove_file(from).map_err(|e| {
            let _ = fs::remove_file(to);
            ToolError::io(&e)
        }),
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => Err(ToolError::name_taken()),
        Err(_) => fs::rename(from, to).map_err(|e| ToolError::io(&e)),
    }
}

fn copy_file(from: &Path, to: &Path) -> Result<(), ToolError> {
    let mut source = fs::File::open(from).map_err(|e| ToolError::io(&e))?;
    // `create_new`: a taken name fails (`AlreadyExists` → `file_exists`).
    let mut target =
        OpenOptions::new().write(true).create_new(true).open(to).map_err(|e| ToolError::io(&e))?;
    io::copy(&mut source, &mut target).and_then(|_| target.sync_all()).map_err(|e| {
        let _ = fs::remove_file(to);
        ToolError::io(&e)
    })
}

/// Copies a folder's files and subfolders, skipping links; stops at the
/// first failure.
fn copy_folder(from: &Path, to: &Path) -> Result<(), ToolError> {
    fs::create_dir(to).map_err(|e| ToolError::io(&e))?;
    let mut result = Ok(());
    let truncated = walk(from, MAX_COPY_ENTRIES, |path, meta| {
        let Ok(rest) = path.strip_prefix(from) else { return ControlFlow::Continue(()) };
        let target = to.join(rest);
        result = if meta.is_dir() {
            fs::create_dir_all(&target).map_err(|e| ToolError::io(&e))
        } else {
            copy_file(path, &target)
        };
        if result.is_err() {
            ControlFlow::Break(())
        } else {
            ControlFlow::Continue(())
        }
    });
    if truncated {
        return Err(ToolError::too_large("the folder holds too many entries to copy"));
    }
    result
}

/// Sends one item to the Recycle Bin. Only its parent is resolved through
/// links, so a link named here is trashed itself, not what it points to.
fn delete(root: &Path, raw: &str) -> Result<String, ToolError> {
    let parts = segments(raw)?;
    let Some((name, parent_parts)) = parts.split_last() else {
        return Err(ToolError::outside_grant("the granted folder itself cannot be deleted"));
    };
    let path = resolve(root, parent_parts)?.join(name);
    fs::symlink_metadata(&path).map_err(|e| ToolError::io(&e))?;
    trash_item(&path)?;
    Ok(relative(root, &path))
}

/// Moves `path` (absolute) to the Recycle Bin. `trash` recycles through the
/// shell's `RecycleItem`, which leaves an item in place when the bin cannot
/// take it (network share, too large, no bin) instead of deleting it.
#[cfg(windows)]
fn trash_item(path: &Path) -> Result<(), ToolError> {
    /// `COPYENGINE_E_RECYCLE_UNKNOWN_ERROR` ..= `COPYENGINE_E_RECYCLE_BIN_NOT_FOUND`:
    /// the bin cannot take the item (`sherrors.h`).
    const RECYCLE_REFUSED: std::ops::RangeInclusive<u32> = 0x8027_0035..=0x8027_003A;
    trash::delete(path).map_err(|error| match error {
        trash::Error::Os { code, .. } if !RECYCLE_REFUSED.contains(&code.cast_unsigned()) => {
            ToolError::new(ToolCode::IoError, "the item is in use or access is denied")
        }
        trash::Error::CouldNotAccess { .. } => {
            ToolError::new(ToolCode::IoError, "the item is in use or access is denied")
        }
        _ => ToolError::new(ToolCode::TrashUnavailable, "the Recycle Bin cannot take this item"),
    })
}

#[cfg(not(windows))]
fn trash_item(_path: &Path) -> Result<(), ToolError> {
    Err(ToolError::new(ToolCode::TrashUnavailable, "no Recycle Bin on this system"))
}

fn make_folder(root: &Path, raw: &str) -> Result<String, ToolError> {
    let parts = segments(raw)?;
    if parts.is_empty() {
        return Err(ToolError::bad_arguments("no folder named"));
    }
    check_new_names(root, &parts)?;
    let path = resolve(root, &parts)?;
    if fs::metadata(&path).is_ok_and(|m| !m.is_dir()) {
        return Err(ToolError::new(ToolCode::FileExists, "a file has that name"));
    }
    fs::create_dir_all(&path).map_err(|e| ToolError::io(&e))?;
    check_inside(root, &path)?;
    Ok(relative(root, &path))
}

#[cfg(test)]
mod tests {
    use std::fs;

    use serde_json::json;

    use crate::folders::tests::link_dir;
    use crate::folders::tools::fixture::{call, call_unconfirmed, code_of, fixture};

    #[test]
    fn moves_without_replacing_and_stays_inside() {
        let f = fixture(true);
        let root = &f.grant.root;
        let moved = call(
            &f,
            "move_files",
            json!({"moves": [
                {"from": "Scans/a.txt", "to": "Rechnungen/2026/Stadtwerke.txt"},
                {"from": "notiz.md", "to": "Rechnungen/2026/Stadtwerke.txt"},
                {"from": "notiz.md", "to": "../draußen.md"},
                {"from": "Scans", "to": "Scans/innen"}
            ]}),
        )
        .map(|o| o.result)
        .unwrap_or_default();
        assert_eq!(
            moved["done"],
            json!([{"from": "Scans/a.txt", "to": "Rechnungen/2026/Stadtwerke.txt"}])
        );
        let codes: Vec<_> =
            moved["failed"].as_array().into_iter().flatten().map(|f| f["code"].clone()).collect();
        assert_eq!(
            codes,
            vec![json!("file_exists"), json!("outside_grant"), json!("bad_arguments")]
        );
        assert!(!root.join("Scans").join("a.txt").exists());
        assert_eq!(fs::read_to_string(root.join("notiz.md")).ok().as_deref(), Some("# Notiz"));
    }

    /// Windows names are case-insensitive: `scans/kopie` is inside `Scans`.
    #[cfg(windows)]
    #[test]
    fn never_copies_a_folder_into_itself_in_another_case() {
        let f = fixture(true);
        let copied =
            call(&f, "copy_files", json!({"copies": [{"from": "Scans", "to": "scans/kopie"}]}))
                .map(|o| o.result)
                .unwrap_or_default();
        assert_eq!(copied["failed"][0]["code"], json!("bad_arguments"));
        assert!(!f.grant.root.join("Scans").join("kopie").exists());
    }

    #[test]
    fn copies_folders_and_makes_folders() {
        let f = fixture(true);
        let root = &f.grant.root;
        let copied = call(&f, "copy_files", json!({"copies": [{"from": "Scans", "to": "Kopie"}]}));
        assert_eq!(copied.map(|o| o.result["done"][0]["to"].clone()).ok(), Some(json!("Kopie")));
        assert!(
            root.join("Kopie").join("a.txt").exists() && root.join("Scans").join("a.txt").exists()
        );
        let made =
            call(&f, "make_folders", json!({"paths": ["A/B", "notiz.md"]})).map(|o| o.result);
        assert_eq!(
            made.map(|r| (r["done"].clone(), r["failed"][0]["code"].clone())).ok(),
            Some((json!(["A/B"]), json!("file_exists")))
        );
        let ro = fixture(false);
        assert_eq!(code_of(call(&ro, "make_folders", json!({"paths": ["x"]}))), Some("read_only"));
    }

    #[test]
    fn deletes_to_the_bin_but_never_the_grant_itself() {
        let f = fixture(true);
        let deleted = call(&f, "delete_files", json!({"paths": ["", "fehlt.txt", "notiz.md"]}))
            .map(|o| o.result)
            .unwrap_or_default();
        let codes: Vec<_> =
            deleted["failed"].as_array().into_iter().flatten().map(|f| f["code"].clone()).collect();
        assert_eq!(codes[..2], [json!("outside_grant"), json!("not_found")]);
        if cfg!(windows) {
            assert_eq!(deleted["done"], json!(["notiz.md"]));
            assert!(!f.grant.root.join("notiz.md").exists());
        } else {
            assert_eq!(codes[2], json!("trash_unavailable"));
        }
        let ro = fixture(false);
        assert_eq!(
            code_of(call(&ro, "delete_files", json!({"paths": ["notiz.md"]}))),
            Some("read_only")
        );
        assert!(ro.grant.root.join("notiz.md").exists());
    }

    #[test]
    fn never_deletes_unconfirmed() {
        let f = fixture(true);
        let refused = call_unconfirmed(&f, "delete_files", json!({"paths": ["notiz.md"]}));
        assert_eq!(code_of(refused), Some("not_confirmed"));
        assert!(f.grant.root.join("notiz.md").exists());
    }

    #[test]
    fn never_plants_what_would_run_by_itself_unconfirmed() {
        let f = fixture(true);
        let root = &f.grant.root;
        let result =
            |tool, args| call_unconfirmed(&f, tool, args).map(|o| o.result).unwrap_or_default();
        let moved = result(
            "move_files",
            json!({"moves": [
                {"from": "notiz.md", "to": ".git/hooks/pre-commit"},
                {"from": "Scans/a.txt", "to": "b.txt"}
            ]}),
        );
        assert_eq!(moved["failed"], json!([{"from": "notiz.md", "code": "not_confirmed"}]));
        assert_eq!(moved["done"], json!([{"from": "Scans/a.txt", "to": "b.txt"}]));
        let copied = result("copy_files", json!({"copies": [{"from": "Scans", "to": ".vscode"}]}));
        assert_eq!(copied["failed"], json!([{"from": "Scans", "code": "not_confirmed"}]));
        assert!(root.join("notiz.md").exists());
        assert!(!root.join(".git").exists() && !root.join(".vscode").exists());
    }

    #[test]
    fn makes_no_program_unconfirmed_but_moves_one() {
        let f = fixture(true);
        let root = &f.grant.root;
        fs::write(root.join("setup.exe"), "MZ").unwrap_or_default();
        let batch = json!({"moves": [
            {"from": "notiz.md", "to": "notiz.exe"},
            {"from": "setup.exe", "to": "Programme/setup.exe"}
        ]});
        let moved = call_unconfirmed(&f, "move_files", batch).map(|o| o.result).unwrap_or_default();
        assert_eq!(moved["failed"], json!([{"from": "notiz.md", "code": "not_confirmed"}]));
        assert_eq!(moved["done"], json!([{"from": "setup.exe", "to": "Programme/setup.exe"}]));
    }

    /// Before the call `b/tor` is no place on disk; after its first item it
    /// leads into `.git`.
    #[test]
    fn a_link_moved_by_the_same_call_plants_nothing() {
        let f = fixture(true);
        let root = &f.grant.root;
        fs::create_dir_all(root.join(".git")).unwrap_or_default();
        fs::create_dir_all(root.join("a")).unwrap_or_default();
        if !link_dir(&root.join("a").join("tor"), &root.join(".git")) {
            return;
        }
        let moved = call(
            &f,
            "move_files",
            json!({"moves": [
                {"from": "a", "to": "b"},
                {"from": "notiz.md", "to": "b/tor/hooks/pre-commit"}
            ]}),
        )
        .map(|o| o.result)
        .unwrap_or_default();
        assert_eq!(moved["done"], json!([{"from": "a", "to": "b"}]));
        assert_eq!(moved["failed"], json!([{"from": "notiz.md", "code": "not_confirmed"}]));
        assert!(!root.join(".git").join("hooks").exists());
    }

    #[test]
    fn renames_only_the_capitalization() {
        let f = fixture(true);
        let root = &f.grant.root;
        let renamed = call(
            &f,
            "move_files",
            json!({"moves": [
                {"from": "notiz.md", "to": "Notiz.md"},
                {"from": "Scans/a.txt", "to": "scans/A.txt"},
                {"from": "Scans", "to": "SCANS"}
            ]}),
        )
        .map(|o| o.result)
        .unwrap_or_default();
        assert_eq!(renamed["failed"], json!([]));
        let names = |dir: &std::path::Path| -> Vec<String> {
            let mut names: Vec<_> = fs::read_dir(dir)
                .into_iter()
                .flatten()
                .filter_map(Result::ok)
                .map(|e| e.file_name().to_string_lossy().into_owned())
                .collect();
            names.sort();
            names
        };
        assert_eq!(names(root), ["Notiz.md", "SCANS"]);
        assert_eq!(names(&root.join("SCANS")), ["A.txt"]);
        // A copy in another capitalization would be the file itself.
        let copied =
            call(&f, "copy_files", json!({"copies": [{"from": "Notiz.md", "to": "notiz.md"}]}))
                .map(|o| o.result)
                .unwrap_or_default();
        assert_eq!(copied["failed"][0]["code"], json!("file_exists"));
    }

    #[cfg(windows)]
    #[test]
    fn creates_no_name_that_reads_as_another() {
        let f = fixture(true);
        let root = &f.grant.root;
        let spoof = "Rechnung_\u{202E}fdp.cmd";
        let written = call(&f, "write_file", json!({"path": spoof, "content": "x"}));
        assert_eq!(code_of(written), Some("bad_arguments"));
        let result = |tool, args| call(&f, tool, args).map(|o| o.result).unwrap_or_default();
        let moved = result("move_files", json!({"moves": [{"from": "notiz.md", "to": spoof}]}));
        assert_eq!(moved["failed"][0]["code"], json!("bad_arguments"));
        let copied = result("copy_files", json!({"copies": [{"from": "notiz.md", "to": spoof}]}));
        assert_eq!(copied["failed"][0]["code"], json!("bad_arguments"));
        let made = result("make_folders", json!({"paths": ["a\u{2066}b"]}));
        assert_eq!(made["failed"][0]["code"], json!("bad_arguments"));
        assert!(!root.join(spoof).exists() && !root.join("a\u{2066}b").exists());

        // What is on disk already can still be read, renamed and written.
        fs::write(root.join(spoof), "x").unwrap_or_default();
        let replaced = call(&f, "write_file", json!({"path": spoof, "content": "y"}));
        assert!(replaced.is_ok());
        let renamed =
            result("move_files", json!({"moves": [{"from": spoof, "to": "Rechnung.cmd"}]}));
        assert_eq!(renamed["failed"], json!([]));
    }
}
