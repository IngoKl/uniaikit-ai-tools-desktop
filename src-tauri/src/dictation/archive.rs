//! Verifying and unpacking downloaded models.
//!
//! A download is used only after its SHA-256 matches the catalog. A
//! `tar_bz2` archive holds one top-level folder; its files are unpacked
//! into a folder of our own with that top folder stripped. Only plain files
//! and folders are taken: absolute paths, `..`, links and device entries
//! are refused, and the unpacked size is capped.

use std::fs::{self, File};
use std::io::{self, BufReader, Read, Write};
use std::path::{Component, Path, PathBuf};

use sha2::{Digest, Sha256};

use super::DictationCode;

/// The most an archive may unpack to (the Parakeet models are ~0.7 GB).
pub const MAX_UNPACKED_BYTES: u64 = 4 * 1024 * 1024 * 1024;
const MAX_ENTRIES: usize = 10_000;

/// Lower-case hex of `bytes`.
pub fn hex(bytes: &[u8]) -> String {
    use std::fmt::Write as _;
    bytes.iter().fold(String::with_capacity(bytes.len() * 2), |mut out, b| {
        let _ = write!(out, "{b:02x}");
        out
    })
}

/// Lower-case hex SHA-256 of a file.
pub fn sha256_file(path: &Path) -> io::Result<String> {
    let mut reader = BufReader::with_capacity(1 << 20, File::open(path)?);
    let mut hasher = Sha256::new();
    let mut buffer = vec![0_u8; 1 << 20];
    loop {
        let read = reader.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(hex(&hasher.finalize()))
}

/// Whether the file's SHA-256 is `expected`.
pub fn verify_sha256(path: &Path, expected: &str) -> Result<(), DictationCode> {
    let actual = sha256_file(path).map_err(|_| DictationCode::ModelDownloadFailed)?;
    if actual == expected {
        Ok(())
    } else {
        Err(DictationCode::ModelChecksumMismatch)
    }
}

/// Whether one name inside an archive is a plain file or folder name on
/// Windows: not empty, valid Unicode, no `:` (a drive prefix such as `C:`
/// or an alternate stream), no `\` or other characters Windows refuses,
/// no control characters, not ending in a dot or a space (Windows drops
/// those, so two names could meet) and no reserved device name (`CON`,
/// `nul.txt`, `COM1`, `LPT9.log`, any case).
fn safe_name(part: &std::ffi::OsStr) -> bool {
    let Some(name) = part.to_str() else { return false };
    !name.is_empty()
        && name.chars().count() <= 255
        && !name.chars().any(|c| {
            c.is_control() || matches!(c, ':' | '\\' | '/' | '<' | '>' | '"' | '|' | '?' | '*')
        })
        && !name.ends_with('.')
        && !name.ends_with(' ')
        && !crate::folders::resolve::is_reserved(name)
}

/// The path inside the archive without its top folder; `None` for the top
/// folder itself. Refuses anything that could leave the target folder:
/// `..`, roots, prefixes and any name that is not [`safe_name`] (on Windows
/// `top/C:evil.dll` is one `Normal` component on its own, but collected
/// again it becomes a drive-relative path that `join` lets replace the base).
fn inner_path(raw: &Path) -> Result<Option<PathBuf>, DictationCode> {
    let mut parts = Vec::new();
    for component in raw.components() {
        match component {
            Component::Normal(part) if safe_name(part) => parts.push(part.to_owned()),
            Component::CurDir => {}
            _ => return Err(DictationCode::ModelInvalidArchive),
        }
    }
    if parts.len() <= 1 {
        return Ok(None);
    }
    let relative: PathBuf = parts[1..].iter().collect();
    // Collected again, the path must still be plain names only.
    let plain =
        !relative.has_root() && relative.components().all(|c| matches!(c, Component::Normal(_)));
    if !plain {
        return Err(DictationCode::ModelInvalidArchive);
    }
    Ok(Some(relative))
}

/// `dest` joined with an entry's relative path, refused unless the result
/// still lies inside `dest`.
fn target_in(dest: &Path, relative: &Path) -> Result<PathBuf, DictationCode> {
    let target = dest.join(relative);
    if target.starts_with(dest) && target.components().count() > dest.components().count() {
        Ok(target)
    } else {
        Err(DictationCode::ModelInvalidArchive)
    }
}

/// Unpacks a `.tar.bz2` into `dest` (which must not exist yet), stripping
/// the archive's top folder.
pub fn unpack_tar_bz2(archive: &Path, dest: &Path) -> Result<(), DictationCode> {
    let file = File::open(archive).map_err(|_| DictationCode::ModelInvalidArchive)?;
    unpack_reader(bzip2::read::BzDecoder::new(BufReader::new(file)), dest)
}

fn unpack_reader(reader: impl Read, dest: &Path) -> Result<(), DictationCode> {
    let invalid = |_| DictationCode::ModelInvalidArchive;
    fs::create_dir_all(dest).map_err(|_| DictationCode::ModelDownloadFailed)?;
    let mut archive = tar::Archive::new(reader);
    let mut total: u64 = 0;
    let mut top: Option<std::ffi::OsString> = None;
    for (count, entry) in archive.entries().map_err(invalid)?.enumerate() {
        if count >= MAX_ENTRIES {
            return Err(DictationCode::ModelInvalidArchive);
        }
        let mut entry = entry.map_err(invalid)?;
        // A backslash is a separator only on Windows and a colon a drive or
        // stream there: refused in the raw name, whatever the host.
        if entry.path_bytes().iter().any(|b| matches!(b, b'\\' | b':')) {
            return Err(DictationCode::ModelInvalidArchive);
        }
        let raw = entry.path().map_err(invalid)?.into_owned();
        // One top-level folder for every entry.
        let first = raw.components().find_map(|c| match c {
            Component::Normal(part) => Some(part.to_owned()),
            _ => None,
        });
        match (&top, first) {
            (None, Some(first)) => top = Some(first),
            (Some(known), Some(first)) if *known == first => {}
            _ => return Err(DictationCode::ModelInvalidArchive),
        }
        let Some(relative) = inner_path(&raw)? else { continue };
        let target = target_in(dest, &relative)?;
        let kind = entry.header().entry_type();
        if kind.is_dir() {
            fs::create_dir_all(&target).map_err(|_| DictationCode::ModelDownloadFailed)?;
        } else if kind.is_file() {
            let size = entry.size();
            total = total.saturating_add(size);
            if total > MAX_UNPACKED_BYTES {
                return Err(DictationCode::ModelInvalidArchive);
            }
            if let Some(parent) = target.parent() {
                fs::create_dir_all(parent).map_err(|_| DictationCode::ModelDownloadFailed)?;
            }
            let mut out = File::create(&target).map_err(|_| DictationCode::ModelDownloadFailed)?;
            // Never more than the header promised.
            let copied = io::copy(&mut (&mut entry).take(size), &mut out)
                .map_err(|_| DictationCode::ModelInvalidArchive)?;
            if copied != size {
                return Err(DictationCode::ModelInvalidArchive);
            }
            out.flush().map_err(|_| DictationCode::ModelDownloadFailed)?;
        } else if matches!(kind, tar::EntryType::XGlobalHeader | tar::EntryType::XHeader) {
            // pax metadata; tar applies it itself.
        } else {
            // Links, devices, FIFOs: never in a model.
            return Err(DictationCode::ModelInvalidArchive);
        }
    }
    if top.is_none() {
        return Err(DictationCode::ModelInvalidArchive);
    }
    Ok(())
}

/// The files of a sherpa-onnx transducer (Parakeet TDT) model.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TransducerFiles {
    pub encoder: PathBuf,
    pub decoder: PathBuf,
    pub joiner: PathBuf,
    pub tokens: PathBuf,
}

/// Finds `<part>.int8.onnx` (preferred) or `<part>.onnx`.
fn onnx_file(dir: &Path, part: &str) -> Option<PathBuf> {
    [format!("{part}.int8.onnx"), format!("{part}.onnx")]
        .into_iter()
        .map(|name| dir.join(name))
        .find(|path| path.is_file())
}

/// Checks that an unpacked folder holds a usable transducer model.
pub fn transducer_files(dir: &Path) -> Result<TransducerFiles, DictationCode> {
    let missing = DictationCode::ModelInvalidArchive;
    let tokens = dir.join("tokens.txt");
    if !tokens.is_file() {
        return Err(missing);
    }
    Ok(TransducerFiles {
        encoder: onnx_file(dir, "encoder").ok_or(missing)?,
        decoder: onnx_file(dir, "decoder").ok_or(missing)?,
        joiner: onnx_file(dir, "joiner").ok_or(missing)?,
        tokens,
    })
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use crate::folders::tests::TempDir;

    /// A `.tar.bz2` in memory with `(path, content)` entries under `top/`.
    pub fn tar_bz2(top: &str, files: &[(&str, &[u8])]) -> Vec<u8> {
        let encoder = bzip2::write::BzEncoder::new(Vec::new(), bzip2::Compression::fast());
        let mut builder = tar::Builder::new(encoder);
        for (path, content) in files {
            let mut header = tar::Header::new_gnu();
            header.set_size(content.len() as u64);
            header.set_mode(0o644);
            header.set_cksum();
            let _ = builder.append_data(&mut header, format!("{top}/{path}"), *content);
        }
        builder.into_inner().and_then(bzip2::write::BzEncoder::finish).unwrap_or_default()
    }

    pub fn model_files() -> Vec<(&'static str, &'static [u8])> {
        vec![
            ("encoder.int8.onnx", b"enc"),
            ("decoder.int8.onnx", b"dec"),
            ("joiner.int8.onnx", b"join"),
            ("tokens.txt", b"a 0\n"),
            ("test_wavs/de.wav", b"RIFF"),
        ]
    }

    #[test]
    fn sha256_of_a_file() -> io::Result<()> {
        let dir = TempDir::new();
        let path = dir.0.join("x.bin");
        fs::write(&path, b"abc")?;
        let expected = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        assert_eq!(sha256_file(&path)?, expected);
        assert_eq!(verify_sha256(&path, expected), Ok(()));
        assert_eq!(
            verify_sha256(&path, &"0".repeat(64)),
            Err(DictationCode::ModelChecksumMismatch)
        );
        Ok(())
    }

    #[test]
    fn unpacks_and_strips_the_top_folder() -> io::Result<()> {
        let dir = TempDir::new();
        let archive = dir.0.join("m.tar.bz2");
        fs::write(&archive, tar_bz2("parakeet", &model_files()))?;
        let dest = dir.0.join("model");
        assert_eq!(unpack_tar_bz2(&archive, &dest), Ok(()));
        assert_eq!(fs::read(dest.join("joiner.int8.onnx"))?, b"join");
        assert!(dest.join("test_wavs").join("de.wav").is_file());
        let files = transducer_files(&dest).map_err(|_| io::Error::other("invalid"))?;
        assert_eq!(files.encoder, dest.join("encoder.int8.onnx"));
        Ok(())
    }

    #[test]
    fn a_model_missing_a_part_is_invalid() -> io::Result<()> {
        let dir = TempDir::new();
        let archive = dir.0.join("m.tar.bz2");
        let mut files = model_files();
        files.retain(|(name, _)| *name != "tokens.txt");
        fs::write(&archive, tar_bz2("p", &files))?;
        let dest = dir.0.join("model");
        assert_eq!(unpack_tar_bz2(&archive, &dest), Ok(()));
        assert_eq!(transducer_files(&dest), Err(DictationCode::ModelInvalidArchive));
        Ok(())
    }

    #[test]
    fn archives_with_two_top_folders_or_garbage_are_refused() -> io::Result<()> {
        let dir = TempDir::new();
        let encoder = bzip2::write::BzEncoder::new(Vec::new(), bzip2::Compression::fast());
        let mut builder = tar::Builder::new(encoder);
        for path in ["a/x.txt", "b/y.txt"] {
            let mut header = tar::Header::new_gnu();
            header.set_size(1);
            header.set_cksum();
            builder.append_data(&mut header, path, &b"1"[..])?;
        }
        let bytes = builder.into_inner()?.finish()?;
        let archive = dir.0.join("two.tar.bz2");
        fs::write(&archive, bytes)?;
        assert_eq!(
            unpack_tar_bz2(&archive, &dir.0.join("out")),
            Err(DictationCode::ModelInvalidArchive)
        );

        let garbage = dir.0.join("garbage.tar.bz2");
        fs::write(&garbage, b"not an archive")?;
        assert_eq!(
            unpack_tar_bz2(&garbage, &dir.0.join("out2")),
            Err(DictationCode::ModelInvalidArchive)
        );
        Ok(())
    }

    /// A raw tar with one entry whose name is written into the header
    /// directly (the `tar` builder refuses `..` itself).
    fn raw_tar(name: &[u8], kind: tar::EntryType, content: &[u8]) -> Vec<u8> {
        let mut header = tar::Header::new_old();
        header.as_old_mut().name[..name.len()].copy_from_slice(name);
        header.set_size(content.len() as u64);
        header.set_entry_type(kind);
        header.set_cksum();
        let mut out = header.as_bytes().to_vec();
        out.extend_from_slice(content);
        out.resize(out.len().div_ceil(512) * 512 + 1024, 0);
        out
    }

    #[test]
    fn escaping_paths_and_links_are_refused() {
        let dir = TempDir::new();
        for (name, kind) in [
            (&b"top/../../evil.txt"[..], tar::EntryType::Regular),
            (&b"/abs/evil.txt"[..], tar::EntryType::Regular),
            (&b"top/link"[..], tar::EntryType::Symlink),
        ] {
            let tar = raw_tar(name, kind, b"x");
            let dest = dir.0.join(format!("out-{}", name.len()));
            assert_eq!(
                unpack_reader(&tar[..], &dest),
                Err(DictationCode::ModelInvalidArchive),
                "{name:?}"
            );
        }
        assert!(!dir.0.join("evil.txt").exists());
    }

    #[test]
    fn drive_prefixes_streams_and_backslashes_are_refused() {
        let dir = TempDir::new();
        let names: [&[u8]; 7] = [
            b"top/C:evil.dll",
            b"top/a/C:x",
            b"top/x:y",
            b"top/file.txt:stream",
            b"top/a\\..\\..\\evil.txt",
            b"top/a\\b",
            b"top/\\\\?\\C:\\evil.dll",
        ];
        for (i, name) in names.into_iter().enumerate() {
            let tar = raw_tar(name, tar::EntryType::Regular, b"x");
            let dest = dir.0.join(format!("drive-{i}"));
            assert_eq!(
                unpack_reader(&tar[..], &dest),
                Err(DictationCode::ModelInvalidArchive),
                "{:?}",
                String::from_utf8_lossy(name)
            );
        }
        assert!(!dir.0.join("evil.dll").exists());
        assert!(!Path::new("C:evil.dll").exists());
    }

    #[test]
    fn device_names_and_names_windows_would_alter_are_refused() {
        let dir = TempDir::new();
        let names: [&[u8]; 12] = [
            b"top/CON",
            b"top/con.txt",
            b"top/Nul.onnx",
            b"top/aux",
            b"top/PRN.x.y",
            b"top/COM1",
            b"top/com9.log",
            b"top/LPT1",
            b"top/lpt3.txt",
            b"top/sub/CONOUT$",
            b"top/name.",
            b"top/name ",
        ];
        for (i, name) in names.into_iter().enumerate() {
            let tar = raw_tar(name, tar::EntryType::Regular, b"x");
            let dest = dir.0.join(format!("dev-{i}"));
            assert_eq!(
                unpack_reader(&tar[..], &dest),
                Err(DictationCode::ModelInvalidArchive),
                "{:?}",
                String::from_utf8_lossy(name)
            );
        }
        // A reserved top folder is refused as well.
        let tar = raw_tar(b"CON/x.txt", tar::EntryType::Regular, b"x");
        assert_eq!(
            unpack_reader(&tar[..], &dir.0.join("dev-top")),
            Err(DictationCode::ModelInvalidArchive)
        );
    }

    #[test]
    fn names_are_checked_one_by_one() {
        use std::ffi::OsStr;
        for good in ["encoder.int8.onnx", "tokens.txt", "test_wavs", "console.txt", "com10", "a b"]
        {
            assert!(safe_name(OsStr::new(good)), "{good}");
        }
        for bad in ["", "C:x", "a:b", "a\\b", "a/b", "x.", "x ", "CON", "lpt¹", "a?b", "a\u{1}b"] {
            assert!(!safe_name(OsStr::new(bad)), "{bad:?}");
        }
        assert!(!safe_name(OsStr::new(&"a".repeat(256))));
    }

    #[test]
    fn paths_stay_relative_and_inside_the_target() {
        assert_eq!(inner_path(Path::new("top")), Ok(None));
        assert_eq!(inner_path(Path::new("top/./a/b.txt")), Ok(Some(Path::new("a").join("b.txt"))));
        for bad in ["top/../x", "/top/x", "top/C:x", "top/a/nul"] {
            assert_eq!(
                inner_path(Path::new(bad)),
                Err(DictationCode::ModelInvalidArchive),
                "{bad}"
            );
        }
        let dest = Path::new("base").join("model.partial");
        assert_eq!(target_in(&dest, Path::new("a")), Ok(dest.join("a")));
        assert_eq!(target_in(&dest, Path::new("")), Err(DictationCode::ModelInvalidArchive));
        #[cfg(windows)]
        {
            assert_eq!(
                target_in(&dest, Path::new("C:evil.dll")),
                Err(DictationCode::ModelInvalidArchive)
            );
            assert_eq!(
                target_in(&dest, Path::new("\\evil.dll")),
                Err(DictationCode::ModelInvalidArchive)
            );
        }
        assert_eq!(target_in(&dest, Path::new("/evil")), Err(DictationCode::ModelInvalidArchive));
    }
}
