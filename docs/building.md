# Building the Installer

How to build the Windows installer (NSIS), lock a build to one instance and
build the dictation libraries offline. Publishing a release for the updater
is in [releasing.md](releasing.md).

## One Command

`npm run app:build:windows` builds the installer on Windows and on Linux. It
checks the prerequisites first and says how to install what is missing.
Arguments after `--` go to `tauri build`:

```bash
npm run app:build:windows                 # release build
npm run app:build:windows -- --debug      # debug build: faster to make, larger
npm run app:build:windows -- --check      # only check the prerequisites
npm run app:build:windows -- --docker     # build inside Docker (any host)
```

`npm run app:build` builds for this machine with plain `tauri build`.

| Host                 | How                                                        | Needs                                                                                                                                                                                                 |
| -------------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Windows              | Native build with MSVC; Tauri fetches NSIS itself          | The [prerequisites](development.md#prerequisites)                                                                                                                                                     |
| Linux                | Cross build for `x86_64-pc-windows-msvc` with `cargo-xwin` | Node 24, rustup, `cargo install --locked cargo-xwin`, `sudo apt install nsis lld llvm clang pkg-config libayatana-appindicator3-dev` (Debian 13 / Ubuntu 24.04 or newer; Debian 12's NSIS is too old) |
| Any, with `--docker` | The Linux cross build in `build/windows-cross.Dockerfile`  | Docker with BuildKit (the default); nothing else                                                                                                                                                      |

The installer lands in
`src-tauri/target/x86_64-pc-windows-msvc/{release,debug}/bundle/nsis/`, or in
`src-tauri/target/windows-cross/` for a Docker build; the command prints its
path. The first Linux build downloads the MSVC CRT and Windows SDK (xwin);
Docker keeps them, the cargo registry and the Rust build in cache mounts.

- The cross build makes only the NSIS installer (MSI needs WiX on Windows),
  the only target this app ships. Tauri calls cross builds less tested than
  native ones, so prefer a Windows build for releases.
- Installers are not code-signed yet, so SmartScreen warns on first start.
  Signing a cross-built installer needs an external signing tool.

## Locked Builds

At first start the app asks which instance to use
([architecture: Instances](architecture.md#instances)). An institution can
instead hand out a build locked to its own instance:

```bash
UNIAIKIT_PLATFORM_URL=https://kit.example.org npm run app:build
```

A locked build never asks and offers no switching; it takes no public
updates ([architecture: Updates](architecture.md#updates)). `https://` is
required except for this computer.

## Dictation Libraries

Dictation ([architecture](architecture.md#dictation)) uses sherpa-onnx as
DLLs. The first build downloads its prebuilt archive
(`sherpa-onnx-v2.0.4-win-x64-shared-MT-Release-lib.tar.bz2` from
`https://github.com/k2-fsa/sherpa-onnx/releases/download/v2.0.4/`). To build
offline or from a copy you checked yourself, download that file, check its
SHA-256 (`895a0160132486804490370626028fc97eac9c2fa3fcf6284b838ebbe4d15050`,
e.g. `Get-FileHash -Algorithm SHA256`) and set `SHERPA_ONNX_ARCHIVE_DIR` to
the folder that holds it.

`build.rs` verifies the archive (when it is in the cache),
`sherpa-onnx-c-api.dll`, `onnxruntime.dll`, `onnxruntime_providers_shared.dll`
and `silero_vad.onnx` against pinned SHA-256 hashes and fails the build on
any mismatch; delete `src-tauri/target/sherpa-onnx-prebuilt/` to fetch a
clean copy. It copies the DLLs next to the exe, the test binaries and into
`src-tauri/resources/sherpa/` (git ignores it), and the installer puts them
next to the exe. Only x64 hashes are pinned; another architecture fails the
build until its hashes are added. The Silero VAD model
(`src-tauri/resources/silero_vad.onnx`) is bundled; speech models are
downloaded in the app.

If the DLLs are missing there (a CI cache tool pruned the folder) while the archive
is available (in that folder or in `SHERPA_ONNX_ARCHIVE_DIR`), `build.rs` checks the archive's
hash and extracts it again; it never downloads anything itself.

CI (`ci.yml`, `release.yml`) keeps the pinned archive outside `target/`: an
`actions/cache` entry keyed on its SHA-256 holds it, a step downloads and
checks it on a miss, and `SHERPA_ONNX_ARCHIVE_DIR` points to it. Reason:
`Swatinem/rust-cache` deletes the files in `target/sherpa-onnx-prebuilt/`
before saving, while `sherpa-onnx-sys`'s fingerprint stays fresh, so a
restored cache has no DLLs and no download runs. A new sherpa-onnx version
changes the hash in `build.rs`, docs/architecture.md and both workflows.

A smoke test with a real model is ignored by default. In `src-tauri/`, set
`UNIAIKIT_DICTATION_MODEL` (an unpacked Parakeet folder),
`UNIAIKIT_DICTATION_WAV` (a 16-bit WAV) and optionally
`UNIAIKIT_DICTATION_VAD` (`silero_vad.onnx`), then run
`cargo test real_model -- --ignored --nocapture`.
