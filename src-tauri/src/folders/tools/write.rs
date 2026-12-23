//! `write_file`: text, or bytes the platform rendered (`content_url`).
//!
//! What the call expects decides what may happen (`expected_version`):
//!
//! | `expected_version` | File absent      | File present                          |
//! | ------------------ | ---------------- | ------------------------------------- |
//! | absent             | created          | replaced                              |
//! | `null`             | created          | `file_exists`, untouched              |
//! | a version string   | `file_changed`   | replaced if it matches, else `file_changed` |
//!
//! Replacing needs the person's confirmation (`confirmed`); without it a
//! file present at the time of writing is refused with `not_confirmed`. So
//! is a new file that would run by itself or is a program (`autorun.rs`).
//!
//! A new file is created with `create_new`, so it never replaces one that
//! appeared in between. A replaced file's old content is copied to the
//! instance's `versions/` folder first, and the new content is swapped in
//! through a temporary file in the same folder, so a crash never leaves
//! half a file.

use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::Path;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde_json::{json, Map, Value};

use super::{autorun, string_arg, version_of, Destructive, ToolOutput};
use crate::folders::grants::GrantRoot;
use crate::folders::resolve::{check_inside, check_new_names, relative, resolve, segments};
use crate::folders::{ToolCode, ToolError};

/// Largest text `write_file` writes.
const MAX_WRITE_BYTES: usize = 10 * 1024 * 1024;

/// What `expected_version` asks for.
enum Expected<'a> {
    Any,
    New,
    Version(&'a str),
}

impl<'a> Expected<'a> {
    fn of(args: &'a Map<String, Value>) -> Result<Self, ToolError> {
        match args.get("expected_version") {
            None => Ok(Self::Any),
            Some(Value::Null) => Ok(Self::New),
            Some(Value::String(version)) => Ok(Self::Version(version)),
            Some(_) => Err(ToolError::bad_arguments("`expected_version` must be a string")),
        }
    }
}

/// The bytes to write: the downloaded ones for a call naming `content_url`,
/// else `content` as UTF-8.
fn content_of(
    args: &Map<String, Value>,
    downloaded: Option<Vec<u8>>,
) -> Result<Vec<u8>, ToolError> {
    if args.contains_key("content_url") {
        return downloaded
            .ok_or_else(|| ToolError::bad_arguments("the content was not downloaded"));
    }
    let text = string_arg(args, "content")?;
    if text.len() > MAX_WRITE_BYTES {
        return Err(ToolError::too_large("the text is too large to write"));
    }
    Ok(text.as_bytes().to_vec())
}

pub(super) fn write_file(
    args: &Map<String, Value>,
    grant: &GrantRoot,
    versions: &Path,
    downloaded: Option<Vec<u8>>,
    confirmed: Option<&Destructive>,
) -> Result<ToolOutput, ToolError> {
    if !grant.writable {
        return Err(ToolError::read_only());
    }
    let raw = string_arg(args, "path")?;
    let content = content_of(args, downloaded)?;
    let expected = Expected::of(args)?;
    let parts = segments(raw)?;
    if parts.is_empty() {
        return Err(ToolError::bad_arguments("`path` names no file"));
    }
    let root = &grant.root;
    check_new_names(root, &parts)?;
    let path = resolve(root, &parts)?;
    let parent = path.parent().ok_or_else(|| ToolError::outside_grant("no parent"))?;
    fs::create_dir_all(parent).map_err(|e| ToolError::io(&e))?;
    // Created folders could have raced with a link; check again.
    check_inside(root, parent)?;
    check_inside(root, &path)?;

    let current = match fs::metadata(&path) {
        Ok(meta) if meta.is_dir() => {
            return Err(ToolError::bad_arguments("a folder has that name"))
        }
        Ok(meta) => Some(meta),
        Err(e) if e.kind() == io::ErrorKind::NotFound => None,
        Err(e) => return Err(ToolError::io(&e)),
    };
    let created = match (&expected, &current) {
        (Expected::New, Some(_)) => {
            return Err(ToolError::new(ToolCode::FileExists, "the file exists already"));
        }
        (Expected::Version(_), None) => {
            return Err(ToolError::new(ToolCode::FileChanged, "the file is gone"));
        }
        (Expected::Version(want), Some(meta)) if version_of(meta) != *want => {
            return Err(ToolError::new(
                ToolCode::FileChanged,
                "the file changed since it was read",
            ));
        }
        (Expected::Version(_) | Expected::Any, Some(_))
            if !matches!(confirmed, Some(Destructive::Replace(_))) =>
        {
            return Err(ToolError::not_confirmed());
        }
        (Expected::New | Expected::Any, None) => {
            autorun::check(root, &path, None, raw, confirmed)?;
            create_new(&path, &content)?;
            true
        }
        (Expected::Version(_) | Expected::Any, Some(_)) => {
            replace(&path, &content, versions)?;
            false
        }
    };
    let meta = fs::metadata(&path).map_err(|e| ToolError::io(&e))?;
    let rel = relative(root, &path);
    Ok(ToolOutput {
        result: json!({"path": rel, "version": version_of(&meta), "created": created}),
        file: None,
        path: Some(rel),
    })
}

/// Creates the file; another file of that name is never replaced.
fn create_new(path: &Path, bytes: &[u8]) -> Result<(), ToolError> {
    let mut file = OpenOptions::new().write(true).create_new(true).open(path).map_err(|e| {
        if e.kind() == io::ErrorKind::AlreadyExists {
            ToolError::new(ToolCode::FileExists, "the file exists already")
        } else {
            ToolError::io(&e)
        }
    })?;
    file.write_all(bytes).and_then(|()| file.sync_all()).map_err(|e| ToolError::io(&e))
}

/// Keeps the old content, then swaps in the new one through a temporary
/// file in the same folder.
fn replace(path: &Path, bytes: &[u8], versions: &Path) -> Result<(), ToolError> {
    keep_version(path, versions)?;
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let temp = path.with_file_name(format!(".{name}.{:08x}.uniaikit-tmp", rand::random::<u32>()));
    let written = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temp)
        .and_then(|mut file| file.write_all(bytes).and_then(|()| file.sync_all()))
        // `rename` replaces the target on Windows and Unix alike.
        .and_then(|()| fs::rename(&temp, path));
    if let Err(error) = written {
        let _ = fs::remove_file(&temp);
        return Err(ToolError::io(&error));
    }
    Ok(())
}

/// Copies `path` into `versions` under a timestamped, random name.
fn keep_version(path: &Path, versions: &Path) -> Result<(), ToolError> {
    fs::create_dir_all(versions).map_err(|e| ToolError::io(&e))?;
    let stamp = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs());
    let ext = path.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
    let kept = versions.join(format!("{stamp}-{:08x}{ext}", rand::random::<u32>()));
    fs::copy(path, kept).map(|_| ()).map_err(|e| ToolError::io(&e))
}

/// When a kept version was made: the Unix seconds its name starts with. The
/// file's own times are the original's, which `fs::copy` keeps on Windows.
fn kept_at(name: &str) -> Option<SystemTime> {
    let (stamp, _) = name.split_once('-')?;
    UNIX_EPOCH.checked_add(Duration::from_secs(stamp.parse().ok()?))
}

/// Deletes versions kept longer ago than `max_age`; a file not named by
/// [`keep_version`] counts from its modified time. Best effort.
pub fn sweep_versions(versions: &Path, max_age: Duration) {
    let Ok(read) = fs::read_dir(versions) else { return };
    let now = SystemTime::now();
    for entry in read.filter_map(Result::ok) {
        let old = kept_at(&entry.file_name().to_string_lossy())
            .or_else(|| entry.metadata().and_then(|m| m.modified()).ok())
            .and_then(|t| now.duration_since(t).ok())
            .is_some_and(|age| age > max_age);
        if old {
            let _ = fs::remove_file(entry.path());
        }
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::time::{Duration, SystemTime};

    use serde_json::json;

    use super::sweep_versions;

    use crate::folders::tools::fixture::{call, call_unconfirmed, call_with, code_of, fixture};
    use crate::folders::tools::version_of;

    #[test]
    fn refuses_a_read_only_grant() {
        let f = fixture(false);
        let written = call(&f, "write_file", json!({"path": "x.md", "content": "x"}));
        assert_eq!(code_of(written), Some("read_only"));
    }

    #[test]
    fn writes_new_files_and_never_replaces_unexpectedly() {
        let f = fixture(true);
        let root = &f.grant.root;
        let new = call(
            &f,
            "write_file",
            json!({"path": "Neu/Übersicht.md", "content": "eins", "expected_version": null}),
        );
        assert_eq!(new.map(|o| o.result["created"].clone()).ok(), Some(json!(true)));
        assert_eq!(
            fs::read_to_string(root.join("Neu").join("Übersicht.md")).ok().as_deref(),
            Some("eins")
        );

        let again = call(
            &f,
            "write_file",
            json!({"path": "Neu/Übersicht.md", "content": "zwei", "expected_version": null}),
        );
        assert_eq!(code_of(again), Some("file_exists"));

        let stale = call(
            &f,
            "write_file",
            json!({"path": "notiz.md", "content": "x", "expected_version": "1-1"}),
        );
        assert_eq!(code_of(stale), Some("file_changed"));
        assert_eq!(fs::read_to_string(root.join("notiz.md")).ok().as_deref(), Some("# Notiz"));
    }

    #[test]
    fn replaces_a_file_of_the_expected_version_and_keeps_the_old_one() {
        let f = fixture(true);
        let root = &f.grant.root;
        let version =
            fs::metadata(root.join("notiz.md")).map(|m| version_of(&m)).unwrap_or_default();
        let replaced = call(
            &f,
            "write_file",
            json!({"path": "notiz.md", "content": "# Neu", "expected_version": version}),
        );
        assert_eq!(replaced.map(|o| o.result["created"].clone()).ok(), Some(json!(false)));
        assert_eq!(fs::read_to_string(root.join("notiz.md")).ok().as_deref(), Some("# Neu"));
        let kept: Vec<_> =
            fs::read_dir(&f.versions.0).into_iter().flatten().filter_map(Result::ok).collect();
        assert_eq!(kept.len(), 1);
        assert_eq!(
            kept.first().and_then(|e| fs::read_to_string(e.path()).ok()).as_deref(),
            Some("# Notiz")
        );
        let leftovers = fs::read_dir(root)
            .into_iter()
            .flatten()
            .filter_map(Result::ok)
            .filter(|e| e.file_name().to_string_lossy().ends_with(".uniaikit-tmp"))
            .count();
        assert_eq!(leftovers, 0);
        assert!(f.dir.0.exists());
    }

    #[test]
    fn never_replaces_unconfirmed() {
        let f = fixture(true);
        let root = &f.grant.root;
        let refused =
            call_unconfirmed(&f, "write_file", json!({"path": "notiz.md", "content": "x"}));
        assert_eq!(code_of(refused), Some("not_confirmed"));
        assert_eq!(fs::read_to_string(root.join("notiz.md")).ok().as_deref(), Some("# Notiz"));
        let created = call_unconfirmed(&f, "write_file", json!({"path": "neu.md", "content": "x"}));
        assert_eq!(created.map(|o| o.result["created"].clone()).ok(), Some(json!(true)));
    }

    #[test]
    fn never_writes_what_would_run_by_itself_unconfirmed() {
        let f = fixture(true);
        let profile = json!({"path": "PowerShell/profile.ps1", "content": "x"});
        let refused = call_unconfirmed(&f, "write_file", profile.clone());
        assert_eq!(code_of(refused), Some("not_confirmed"));
        assert!(!f.grant.root.join("PowerShell").join("profile.ps1").exists());
        assert!(call(&f, "write_file", profile).is_ok());
        let program = json!({"path": "setup.exe", "content": "x"});
        let refused = call_unconfirmed(&f, "write_file", program);
        assert_eq!(code_of(refused), Some("not_confirmed"));
        assert!(!f.grant.root.join("setup.exe").exists());
    }

    #[test]
    fn writes_downloaded_bytes() {
        let f = fixture(true);
        let pdf = b"%PDF-1.7 binary\x00\x01".to_vec();
        let written = call_with(
            &f,
            "write_file",
            json!({"path": "Bericht.pdf", "content_url": "/x", "content_type": "application/pdf",
                   "size": pdf.len(), "expected_version": null}),
            Some(pdf.clone()),
        );
        assert_eq!(written.map(|o| o.result["created"].clone()).ok(), Some(json!(true)));
        assert_eq!(fs::read(f.grant.root.join("Bericht.pdf")).ok(), Some(pdf));

        let missing = call(&f, "write_file", json!({"path": "B.pdf", "content_url": "/x"}));
        assert_eq!(code_of(missing), Some("bad_arguments"));
    }

    #[test]
    fn a_kept_version_ages_from_when_it_was_kept() {
        let f = fixture(true);
        let file = f.grant.root.join("notiz.md");
        let long_ago = SystemTime::now() - Duration::from_secs(90 * 24 * 3600);
        fs::File::options()
            .write(true)
            .open(&file)
            .and_then(|f| f.set_modified(long_ago))
            .unwrap_or_default();
        assert!(call(&f, "write_file", json!({"path": "notiz.md", "content": "neu"})).is_ok());
        let past = f.versions.0.join("1000-0000abcd.md");
        fs::write(&past, "alt").unwrap_or_default();

        sweep_versions(&f.versions.0, Duration::from_secs(30 * 24 * 3600));

        let kept: Vec<_> = fs::read_dir(&f.versions.0)
            .into_iter()
            .flatten()
            .filter_map(Result::ok)
            .filter_map(|e| fs::read_to_string(e.path()).ok())
            .collect();
        assert_eq!(kept, ["# Notiz"], "today's copy of an old file stays, an old copy goes");
    }
}
