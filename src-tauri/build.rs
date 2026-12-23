//! Build script: Tauri's code generation with the app's command manifest
//! (so capabilities decide which window may call which command), a rebuild
//! when the locked platform address changes, and verifying and staging
//! sherpa-onnx's DLLs and the bundled VAD model (docs/architecture.md#dictation).

// Cargo reads its instructions from the build script's standard output.
#![allow(clippy::print_stdout)]

use std::fmt::Write as _;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::{env, fs};

use sha2::{Digest, Sha256};

/// Every `#[tauri::command]` in `src/commands.rs`. Tauri generates an
/// `allow-<name>` permission for each (underscores become dashes); a window
/// may call a command only when one of its capabilities grants it.
/// `capabilities/default.json` grants `main` every command except those of
/// the small windows (the screen agent's, its pill's and ink's, the quick
/// bar's clipboard read, the overlay's, Nib's desktop window's); each small
/// window's own capability names what it needs.
const COMMANDS: &[&str] = &[
    "app_info",
    "app_set_unsaved",
    "app_quit",
    "update_check",
    "update_download",
    "update_install",
    "autostart_get",
    "autostart_set",
    "instance_probe",
    "instance_select",
    "auth_access_token",
    "auth_refresh",
    "auth_has_session",
    "auth_sign_in",
    "auth_sign_in_cancel",
    "auth_sign_out",
    "open_external",
    "notices_open",
    "save_choose",
    "save_write",
    "save_reveal",
    "tool_folder_pick",
    "tool_folder_remembered",
    "tool_folder_list",
    "tool_folder_read",
    "tool_folder_relation",
    "tool_folder_target",
    "tool_folder_open",
    "document_open",
    "document_save",
    "document_save_as",
    "document_close",
    "folder_add",
    "folder_list",
    "folder_grants_reset",
    "folder_remove",
    "folder_execute",
    "folder_read_text",
    "screen_execute",
    "screen_stop",
    "agent_pill_open",
    "agent_pill_set_state",
    "agent_pill_listen",
    "agent_pill_listen_cancel",
    "agent_pill_microphone",
    "agent_pill_hide",
    "agent_pill_messages",
    "agent_pill_confirm_key",
    "agent_pill_notice_seen",
    "agent_pill_mark_notice_seen",
    "agent_ink_get",
    "agent_ink_clear",
    "agent_ink_preview",
    "store_get",
    "store_set",
    "inbox_unread_count",
    "inbox_set_unread",
    "timer_start",
    "timer_pause",
    "timer_resume",
    "timer_stop",
    "timer_state",
    "dictation_refresh_config",
    "dictation_state",
    "dictation_set_settings",
    "dictation_capture",
    "dictation_microphones",
    "dictation_mic_test",
    "dictation_overlay_stop",
    "dictation_overlay_cancel",
    "dictation_model_download",
    "dictation_model_cancel",
    "dictation_model_delete",
    "quick_bar_clipboard",
    "nib_pet_idle_seconds",
    "nib_pet_status",
    "nib_pet_open",
    "nib_pet_step",
    "nib_pet_hide",
    "nib_pet_bubble",
    "nib_pet_bubble_dismiss",
    "nib_pet_bubble_act",
    "nib_pet_expand",
    "nib_timer_start",
    "nib_timer_pause",
    "nib_timer_resume",
    "nib_timer_stop",
    "meeting_devices",
    "meeting_start",
    "meeting_pause",
    "meeting_resume",
    "meeting_stop",
    "meeting_live",
    "meeting_list",
    "meeting_get",
    "meeting_rename",
    "meeting_delete",
    "meeting_transcribe",
    "meeting_cancel_transcription",
    "meeting_transcript",
    "meeting_set_transcript",
    "meeting_save_analysis",
    "meeting_analysis",
    "meeting_delete_analysis",
    "meeting_export_audio",
    "meeting_reveal",
    "meeting_document",
    "meeting_set_shared",
    "meeting_synced",
    "meeting_settle",
    "meeting_apply_document",
    "meeting_unlink",
];

/// sherpa-onnx's prebuilt archive for x64 (`sherpa-onnx-sys` 2.0.4 fetches
/// it from `https://github.com/k2-fsa/sherpa-onnx/releases/download/v2.0.4/`)
/// and its SHA-256. Checked when the archive is in the cache; the DLLs below
/// are always checked.
const ARCHIVE_X64: (&str, &str) = (
    "sherpa-onnx-v2.0.4-win-x64-shared-MT-Release-lib.tar.bz2",
    "895a0160132486804490370626028fc97eac9c2fa3fcf6284b838ebbe4d15050",
);

/// The DLLs dictation needs at run time with their SHA-256 (x64, 2.0.4).
/// `sherpa-onnx-c-api.dll` imports only `onnxruntime.dll`; the C++ API DLL
/// is not needed. A new sherpa-onnx version means new hashes here (and in
/// docs/architecture.md#dictation).
const RUNTIME_DLLS_X64: [(&str, &str); 3] = [
    ("sherpa-onnx-c-api.dll", "31e8f5556639c8688dee865499f7684f40751bf4b7ffbc506bfdd5d1181991e4"),
    ("onnxruntime.dll", "7f66f939a881baf4f46a2216496798edf4a1429878b646d12674aa62f27d8a25"),
    (
        "onnxruntime_providers_shared.dll",
        "551d0e1fe4c227d8542314ba718d52f4379e0c7bfe729a37c59833a884e27b4d",
    ),
];

/// `resources/silero_vad.onnx`, from
/// `https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx`.
const SILERO_VAD: (&str, &str) =
    ("silero_vad.onnx", "9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6");

/// Lower-case hex SHA-256 of a file; `None` when it cannot be read.
fn sha256_file(path: &Path) -> Option<String> {
    let mut file = fs::File::open(path).ok()?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0_u8; 1 << 20];
    loop {
        let read = file.read(&mut buffer).ok()?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Some(hasher.finalize().iter().fold(String::with_capacity(64), |mut out, b| {
        let _ = write!(out, "{b:02x}");
        out
    }))
}

/// Fails the build unless `path` has the pinned hash.
fn verify(path: &Path, expected: &str) -> Result<(), String> {
    match sha256_file(path) {
        Some(actual) if actual == expected => Ok(()),
        Some(actual) => Err(format!(
            "{} has SHA-256 {actual}, expected {expected}: refusing to build with it",
            path.display()
        )),
        None => Err(format!("cannot read {}", path.display())),
    }
}

/// `sherpa-onnx-sys`'s cache folder (its own rule: `CARGO_TARGET_DIR`, else
/// the `target` folder above `OUT_DIR`).
fn prebuilt_cache(out_dir: &Path) -> Option<PathBuf> {
    let target = env::var_os("CARGO_TARGET_DIR").map(PathBuf::from).or_else(|| {
        out_dir
            .ancestors()
            .find(|p| p.file_name().is_some_and(|n| n == "target"))
            .map(Path::to_path_buf)
    });
    target.map(|t| t.join("sherpa-onnx-prebuilt"))
}

/// Extracts the pinned archive again when the DLLs are gone from the cache
/// folder. CI cache tools (`Swatinem/rust-cache`) prune `target/` down to
/// dependency artifacts and delete the files in `sherpa-onnx-prebuilt/`
/// (docs/building.md); `sherpa-onnx-sys` then does not run again, because
/// its fingerprint is still fresh. The archive comes from the cache folder or
/// from `SHERPA_ONNX_ARCHIVE_DIR` and must have the pinned SHA-256; nothing
/// is downloaded here.
fn restore_prebuilt(cache: &Path, archive_name: &str, archive_sha: &str) -> Result<(), String> {
    let mut candidates = vec![cache.join(archive_name)];
    if let Some(dir) = env::var_os("SHERPA_ONNX_ARCHIVE_DIR") {
        candidates.push(PathBuf::from(dir).join(archive_name));
    }
    let archive = candidates.iter().find(|p| p.is_file()).ok_or_else(|| {
        format!(
            "sherpa-onnx's DLLs are missing in {} and so is the archive {archive_name}. Delete \
             that folder and build again, or point SHERPA_ONNX_ARCHIVE_DIR at the pinned archive.",
            cache.display()
        )
    })?;
    verify(archive, archive_sha)?;
    let extracted = cache.join(archive_name.trim_end_matches(".tar.bz2"));
    if extracted.exists() {
        fs::remove_dir_all(&extracted)
            .map_err(|e| format!("cannot remove {}: {e}", extracted.display()))?;
    }
    fs::create_dir_all(cache).map_err(|e| format!("cannot create {}: {e}", cache.display()))?;
    let file = fs::File::open(archive).map_err(|e| format!("cannot open archive: {e}"))?;
    tar::Archive::new(bzip2::read::BzDecoder::new(file))
        .unpack(cache)
        .map_err(|e| format!("cannot extract {}: {e}", archive.display()))
}

/// Windows looks in System32 before `PATH`, and System32 has an older
/// `onnxruntime.dll` of its own; so the DLLs must sit next to every exe
/// that uses them. `sherpa-onnx-sys` copies them next to the app; this
/// verifies them against the pinned hashes and adds the profile folder,
/// the test binaries (`deps/`) and `resources/sherpa/` for the installer
/// (`tauri.windows.conf.json` puts them next to `UniAiKit.exe`).
fn stage_sherpa_dlls() -> Result<(), String> {
    if env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows") {
        return Ok(());
    }
    if env::var("CARGO_CFG_TARGET_ARCH").as_deref() != Ok("x86_64") {
        return Err("sherpa-onnx's DLLs are pinned for x86_64 only; add the hashes for this \
                    architecture to build.rs (docs/architecture.md#dictation)"
            .into());
    }
    let out_dir = env::var_os("OUT_DIR").map(PathBuf::from).ok_or("OUT_DIR is not set")?;
    // OUT_DIR is <profile>/build/<package>/out.
    let profile = out_dir.ancestors().nth(3).map(Path::to_path_buf).ok_or("no profile folder")?;
    let staged = PathBuf::from(env::var_os("CARGO_MANIFEST_DIR").unwrap_or_default())
        .join("resources")
        .join("sherpa");
    let cache = prebuilt_cache(&out_dir).ok_or("no target folder for sherpa-onnx's cache")?;
    let (archive_name, archive_sha) = ARCHIVE_X64;
    let archive = cache.join(archive_name);
    if archive.is_file() {
        verify(&archive, archive_sha)?;
    }
    let lib = cache.join(archive_name.trim_end_matches(".tar.bz2")).join("lib");
    if RUNTIME_DLLS_X64.iter().any(|(dll, _)| !lib.join(dll).is_file()) {
        restore_prebuilt(&cache, archive_name, archive_sha)?;
    }
    for (dll, sha) in RUNTIME_DLLS_X64 {
        println!("cargo:rerun-if-changed={}", lib.join(dll).display());
        verify(&lib.join(dll), sha).map_err(|error| {
            format!("{error}. Delete {} and build again, or point SHERPA_ONNX_ARCHIVE_DIR at the pinned archive.", cache.display())
        })?;
    }
    for dir in [profile.clone(), profile.join("deps"), staged] {
        fs::create_dir_all(&dir).map_err(|e| format!("cannot create {}: {e}", dir.display()))?;
        for (dll, sha) in RUNTIME_DLLS_X64 {
            let (from, to) = (lib.join(dll), dir.join(dll));
            if sha256_file(&to).as_deref() != Some(sha) {
                fs::copy(&from, &to).map_err(|e| format!("cannot copy {dll}: {e}"))?;
                verify(&to, sha)?;
            }
        }
    }
    Ok(())
}

/// The bundled VAD model must be the pinned file.
fn verify_vad_model() -> Result<(), String> {
    let (name, sha) = SILERO_VAD;
    let path = PathBuf::from(env::var_os("CARGO_MANIFEST_DIR").unwrap_or_default())
        .join("resources")
        .join(name);
    println!("cargo:rerun-if-changed={}", path.display());
    verify(&path, sha)
}

fn main() {
    // Rebuild when the platform address baked into the binary changes.
    println!("cargo:rerun-if-env-changed=UNIAIKIT_PLATFORM_URL");
    println!("cargo:rerun-if-env-changed=SHERPA_ONNX_ARCHIVE_DIR");
    // The release's publication time, for the updater (src/updater.rs).
    println!("cargo:rerun-if-env-changed=UNIAIKIT_RELEASE_DATE");
    println!("cargo:rerun-if-changed=build.rs");
    if let Err(error) = verify_vad_model().and_then(|()| stage_sherpa_dlls()) {
        // `panic!` is how a build script fails the build with a message.
        #[allow(clippy::panic)]
        {
            panic!("{error}");
        }
    }
    let manifest = tauri_build::AppManifest::new().commands(COMMANDS);
    if let Err(error) =
        tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest))
    {
        #[allow(clippy::panic)]
        {
            panic!("tauri-build failed: {error:#}");
        }
    }
}
