# UniAiKit Desktop

The Windows app for UniAiKit: platform tools and chats on local files, with a
main window, a quick bar and a tray. Everything that needs rules, AI or money
stays on the platform behind one versioned API.

- API contract: [contract/openapi.yaml](contract/openapi.yaml), synced from the platform repo
- Documentation: [docs/](docs/README.md): [architecture](docs/architecture.md), [development guide](docs/development.md)

**Status:** sign-in, instance choice, the main window, Werkzeuge
(server-driven forms, streaming results), Verlauf, Als Datei speichern,
Chats (platform and custom chatbots, streaming answers, attachments), the
KI-Chat with local folders (the KI-Chat runs on the platform and asks the app
to list, read, search, write, move and copy files in folders the person
granted; changes are confirmed on an approval card, or run unasked in
„Automatisch“), Nachrichten (inbox with unread count in tray and badge),
Nib (with an optional desktop window: Nib as a pet over other apps), the
Lernbegleitung (with the Lerneinheit timer and an optional mini
timer window), Apps (the App Builder's apps, opened in the browser), the
Texteditor (a scratch pad, local text files and files in the person's
folders on the platform, with the platform's writing help as „KI-Hilfe“),
dictation (push-to-talk; recognition on the PC or on the platform, and an
optional text cleanup on the platform), Meetings (records the microphone
and the PC's sound, keeps recordings on the PC, transcribes them in
resumable parts on the platform and analyses the transcript with its
tools), the quick bar (a global shortcut
opens tools over any app and offers the clipboard's text), the tray (unread
count, credit balance, running jobs, a toast when a job finishes or the
balance runs low) and Windows toasts are built, against the
platform's `rest_api/` and a mock. Version 1.0 closes the scope; watched
folders are not part of it. The app updates itself from this repository's
GitHub releases (Einstellungen → Updates; not in a locked build). Open for
the release: code signing. The contract is v1, at `1.4.0`.

## Stack

| Part         | Choice                                                                                      |
| ------------ | ------------------------------------------------------------------------------------------- |
| Shell        | Tauri 2 (Rust core, WebView2)                                                               |
| UI           | React 19, TypeScript (strict), Fluent UI v9 themed after the web app (light/dark, Narrator) |
| Server state | TanStack Query; routing with TanStack Router                                                |
| API client   | Generated from the OpenAPI contract (`openapi-typescript` + `openapi-fetch`)                |
| i18n         | i18next; German („Du“) default, English                                                     |
| Tests        | Vitest + Testing Library + MSW; `cargo test`                                                |
| Lint/format  | Biome (TS), rustfmt + clippy (pedantic)                                                     |

## Prerequisites

- **Node.js 24 LTS** (see `.nvmrc`). Node 23 is end-of-life and its bundled
  npm 11 crashes on this dependency tree.
- **Rust** via rustup; `rust-toolchain.toml` pins the version, `clippy`,
  `rustfmt` and the Windows target, and rustup installs them on first use.
- **Visual Studio Build Tools** (C++ workload) and **WebView2** (preinstalled on Windows 11).

## Getting started

```bash
npm ci                 # install exactly what package-lock.json pins
npm run dev:mock       # UI in the browser against the mock platform: http://localhost:1430
npm run app:dev        # the real Tauri app (talks to UNIAIKIT_PLATFORM_URL, default http://127.0.0.1:8000)
```

In mock mode the „Im Browser anmelden“ button signs in at once and the mock
platform answers every call (see `src/mocks/`).

## Scripts

| Command                                        | What it does                                                                                                                     |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `npm run check`                                | **The gate before every commit:** contract lint + freshness, Biome, typecheck, tests, rustfmt, clippy, cargo test                |
| `npm run test` / `test:watch`                  | Vitest                                                                                                                           |
| `npm run lint` / `lint:fix`                    | Biome                                                                                                                            |
| `npm run typecheck`                            | `tsc -b`                                                                                                                         |
| `npm run contract:lint`                        | Redocly lint of `contract/openapi.yaml`                                                                                          |
| `npm run contract:sync`                        | Copy the contract as committed in the platform repo (`../uniaikit-ai-tools`) and regenerate the client                           |
| `npm run contract:gen`                         | Regenerate `src/api/generated/schema.ts` from the contract                                                                       |
| `npm run contract:check`                       | Fail if the generated client is out of date                                                                                      |
| `npm run rust:fmt` / `rust:lint` / `rust:test` | Rust checks                                                                                                                      |
| `npm run app:build`                            | Installer (NSIS) for this machine; set `UNIAIKIT_PLATFORM_URL` first. Code signing is not set up yet                             |
| `npm run app:build:windows`                    | The Windows installer from Windows or Linux, or in Docker (`-- --docker`); see [Building the installer](#building-the-installer) |
| `npm run release:build` / `release:publish`    | A signed installer with `latest.json`, published as a GitHub release for the updater; see [Releases](docs/releasing.md)          |

## Project layout

```text
contract/openapi.yaml   API contract, synced from the platform repo (rest_api/openapi/v1.yaml)
docs/                   Architecture and development guide
src/                    The UI (TypeScript)
  api/                  Generated client, HTTP layer, error model, SSE reader
  app/                  Providers, router, shell, theme, services
  auth/                 Session hooks, sign-in screen, gate
  components/           Shared UI: tool form, result view, Markdown, icons
  features/<view>/      One folder per main-window view
  i18n/                 de/en strings (type-checked keys)
  mocks/                Mock platform (MSW) and contract-typed fixtures
  platform/             The bridge to Tauri (or the browser in dev/tests)
  runs/                 Run state machine and the tool-run hook
src-tauri/              The Rust core: sign-in, tokens, tray, window
```

## Building the installer

One command builds the Windows installer (NSIS) on Windows and on Linux. It
checks the prerequisites first and says how to install what is missing.
Arguments after `--` go to `tauri build`:

```bash
npm run app:build:windows                 # release build
npm run app:build:windows -- --debug      # debug build: faster to make, larger
npm run app:build:windows -- --check      # only check the prerequisites
npm run app:build:windows -- --docker     # build inside Docker (any host)
```

| Host                 | How                                                        | Needs                                                                                                                                                                                                 |
| -------------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Windows              | Native build with MSVC; Tauri fetches NSIS itself          | The [prerequisites](#prerequisites)                                                                                                                                                                   |
| Linux                | Cross build for `x86_64-pc-windows-msvc` with `cargo-xwin` | Node 24, rustup, `cargo install --locked cargo-xwin`, `sudo apt install nsis lld llvm clang pkg-config libayatana-appindicator3-dev` (Debian 13 / Ubuntu 24.04 or newer; Debian 12's NSIS is too old) |
| Any, with `--docker` | The Linux cross build in `build/windows-cross.Dockerfile`  | Docker with BuildKit (the default); nothing else                                                                                                                                                      |

The installer lands in
`src-tauri/target/x86_64-pc-windows-msvc/{release,debug}/bundle/nsis/`, or in
`src-tauri/target/windows-cross/` for a Docker build; the command prints its
path. The first Linux build downloads the MSVC CRT and Windows SDK (xwin);
Docker keeps them, the cargo registry and the Rust build in cache mounts, so
later builds are quick. `UNIAIKIT_PLATFORM_URL` locks any of these builds to
one instance (see [Configuration](#configuration)).

Notes:

- The cross build makes only the NSIS installer (MSI needs WiX on
  Windows), which is the only target this app ships. Tauri calls cross
  builds less tested than native ones, so prefer a Windows build for releases.
- Installers are not code-signed yet, so SmartScreen warns on first start.
  Signing a cross-built installer needs an external signing tool.
- Dictation ([architecture](docs/architecture.md#dictation))
  uses sherpa-onnx as DLLs. The first build downloads its prebuilt archive
  (`sherpa-onnx-v2.0.4-win-x64-shared-MT-Release-lib.tar.bz2` from
  `https://github.com/k2-fsa/sherpa-onnx/releases/download/v2.0.4/`). To
  build offline or from a copy you checked yourself, download that file,
  check its SHA-256 (`895a0160132486804490370626028fc97eac9c2fa3fcf6284b838ebbe4d15050`,
  e.g. `Get-FileHash -Algorithm SHA256`) and set `SHERPA_ONNX_ARCHIVE_DIR`
  to the folder that holds it. `build.rs` verifies the archive (when it is
  in the cache), `sherpa-onnx-c-api.dll`, `onnxruntime.dll`,
  `onnxruntime_providers_shared.dll` and `silero_vad.onnx` against pinned
  SHA-256 hashes and fails the build on any mismatch (hashes in
  `build.rs`); delete
  `src-tauri/target/sherpa-onnx-prebuilt/` to fetch a clean copy. It then
  copies the DLLs next to the exe, the test binaries and into
  `src-tauri/resources/sherpa/` (git ignores it), and the installer puts
  them next to the exe. They must sit there: Windows would otherwise load
  its own, older `System32\onnxruntime.dll`. Only x64 hashes are pinned;
  another architecture fails the build until its hashes are added. The
  Silero VAD model (`src-tauri/resources/silero_vad.onnx`) is bundled;
  speech models are downloaded in the app.
- A smoke test with a real model is ignored by default. In `src-tauri/`:
  set `UNIAIKIT_DICTATION_MODEL` (an unpacked Parakeet folder),
  `UNIAIKIT_DICTATION_WAV` (a 16-bit WAV) and optionally
  `UNIAIKIT_DICTATION_VAD` (`silero_vad.onnx`), then run
  `cargo test real_model -- --ignored --nocapture`.

## Configuration

UniAiKit runs at many institutions. At first start the app asks which
instance to use (for example `demo.uniaikit.de`), checks that the address
answers like a UniAiKit instance that allows the desktop app, and keeps the
choice. Settings and the sign-in screen offer „Instanz wechseln“; switching
signs out and restarts the app. For local development, enter
`http://127.0.0.1:8000`.

An institution can hand out a build locked to its own instance:

```bash
UNIAIKIT_PLATFORM_URL=https://kit.example.org npm run app:build
```

A locked build never asks, offers no switching and does not update itself
from the public releases. `https://` is required
except for this computer. The web view's HTTP permission covers only the
current instance; see [Instances](docs/architecture.md#instances).
