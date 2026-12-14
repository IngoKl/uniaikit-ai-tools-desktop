# 0008 · Dictation with a local speech engine

Status: Accepted (2026-12-14). Free-space check and platform runs: superseded by [0009](0009-dictation-through-the-platform.md).

## Context

Push-to-talk dictation, like Wispr Flow: the person holds a button they
chose, speaks, and lets go. The text then appears at the cursor in whatever
app has focus. It has to work in German and English and on ordinary school
and office laptops. Audio should stay on the PC unless the person picks
otherwise. The platform (contract 1.2.0, `GET /api/v1/dictation/config/`)
decides whether dictation is offered, which models may be downloaded (URL,
sha256, size, licence) and whether server recognition and cleanup are
available. The app decides nothing beyond that.

A spike compared engines on German and English test sets (int8, 4 threads,
on a mid-range laptop CPU):

| Engine / model                         | WER de | WER en | 10 s audio | Load   | RAM         |
| -------------------------------------- | ------ | ------ | ---------- | ------ | ----------- |
| sherpa-onnx, Parakeet TDT 0.6B (Ultra) | 3.2 %  | 2.8 %  | ~0.6 s     | ~2.1 s | ~0.9–1.4 GB |
| whisper.cpp small / medium             | higher | higher | slower     |        | rejected    |

## Decision

- **Engine:** sherpa-onnx (`sherpa-onnx` 2.0.4, `shared` feature) with NeMo
  Parakeet TDT transducer models. Linking it statically failed. So the app
  ships `sherpa-onnx-c-api.dll`, `onnxruntime.dll` and
  `onnxruntime_providers_shared.dll` next to the exe
  (`tauri.windows.conf.json`). `build.rs` also copies them into
  `target/<profile>/deps` and `src-tauri/resources/sherpa/`, which git
  ignores. Windows loads its own `System32\onnxruntime.dll` (ORT 1.17,
  too old: "API version 28 is not available") before anything on `PATH`.
  The DLLs therefore have to sit beside every exe, test binaries included.
  `SHERPA_ONNX_ARCHIVE_DIR` points the build at a downloaded prebuilt
  archive when the build cannot reach the internet.
- **Pinned build inputs.** `sherpa-onnx-sys` downloads its archive without
  checking it, so `build.rs` verifies what it unpacked against pinned
  SHA-256 hashes and fails the build on a mismatch (it also re-checks every
  staged copy instead of comparing sizes). Only x64 is pinned; another
  architecture fails the build until its hashes are added.

  | File                                                                                                         | SHA-256                                                            |
  | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------ |
  | `sherpa-onnx-v2.0.4-win-x64-shared-MT-Release-lib.tar.bz2` (github.com/k2-fsa/sherpa-onnx, release `v2.0.4`) | `895a0160132486804490370626028fc97eac9c2fa3fcf6284b838ebbe4d15050` |
  | `sherpa-onnx-c-api.dll` (from that archive)                                                                  | `31e8f5556639c8688dee865499f7684f40751bf4b7ffbc506bfdd5d1181991e4` |
  | `onnxruntime.dll` (from that archive)                                                                        | `7f66f939a881baf4f46a2216496798edf4a1429878b646d12674aa62f27d8a25` |
  | `onnxruntime_providers_shared.dll` (from that archive)                                                       | `551d0e1fe4c227d8542314ba718d52f4379e0c7bfe729a37c59833a884e27b4d` |
  | `resources/silero_vad.onnx` (github.com/k2-fsa/sherpa-onnx, release `asr-models`, `silero_vad.onnx`)         | `9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6` |

  A new sherpa-onnx version means new hashes in `build.rs` and here.
- **Long recordings** are cut with Silero VAD (bundled,
  `resources/silero_vad.onnx`). Chunks are at most 20 s, cut in pauses and
  normalised in volume, then decoded one by one. If VAD cannot load, an
  energy detector takes over. On a 55 s test, one long decode dropped
  sentences (WER 14.9 %); chunked decoding got all six right. The engine
  loads on first use on a worker thread and unloads after 5 minutes idle.
- **Models are content-addressed and shared:**
  `%LOCALAPPDATA%\de.uniaikit.desktop\speech-models\<sha256>\`. This is an
  exception to decision 0007's per-account storage. A model is public,
  read-only data with no personal content, and at about 600 MB a copy per
  account or instance would waste space. Settings stay per instance and
  account in the store (`dictation.settings`, `dictation.benchmark`).
- **The catalog comes from the platform, through the core.** The core
  fetches `GET /api/v1/dictation/config/` itself, with the person's token
  on its authorised path (single-flight refresh, client header): the
  poller's `DictationTarget` while `features.dictation` is on (again every
  5 minutes; the switch going off or a `403` clears it), and
  `dictation_refresh_config` when the settings view opens. The web view
  never hands over a catalog; it names models by id and sees the result as
  `dictation:state`. A catalog fetched for an account that signed out
  meanwhile is dropped (the store's epoch, decision 0007).
- **Which models are taken.** Besides a known engine and packaging and a
  well-formed sha256, a model is offered only when its size is at most
  3 GiB and its URL is `https` on a public name. The platform decides the
  hosts (an operator may point every model at a mirror, as the contract
  allows), since the catalog only ever comes from the platform through
  the core and every download is checked against its sha256. IP literals,
  `localhost`, `.local`/`.internal` and single-label names, credentials in
  the URL and ports other than the default (or the instance's own, on its
  host) are refused.
- **Downloader** (`dictation/download.rs`): a client of its own, not the
  platform client, because the files sit on GitHub, Hugging Face or a
  mirror.
  - It allows https only.
  - It sends no cookies or tokens and only a generic user agent.
  - It follows at most 5 redirects. Each hop is checked against the one
    before it: the same host and port, github.com to
    `objects.githubusercontent.com` / `release-assets.githubusercontent.com`,
    or huggingface.co to `cdn-lfs*.huggingface.co` / `*.hf.co`. A CDN host
    never redirects on to another host.
  - It resumes with `Range`. Partial downloads that no current catalog
    lists, or that are older than 14 days, are deleted (at startup and
    when a catalog arrives).
  - It caps the size at the catalog's size.
  - There is no free-space check before a download: no crate already in
    the tree reads free space without `unsafe`. A full disk ends the
    download with `model_download_failed`; the partial file stays for
    resuming.
  - It verifies sha256 before unpacking.
  - The unpacker refuses `..`, absolute paths, links and every name
    Windows would read differently: names with `:` (a drive such as
    `C:evil.dll` or a stream) or `\`, reserved device names (`CON`,
    `nul.txt`, `COM1`, `LPT9.log`, any case), names ending in a dot or a
    space, and empty names. After joining, the target must still lie
    inside the model folder. It stops after 4 GiB or 10 000 entries. The
    finished model is renamed into place in one step.
- **Button:**
  - Combos go through `tauri-plugin-global-shortcut` (press and release).
  - A lone Right Ctrl, a lone Right Alt and the mouse side buttons X1/X2
    are polled every 15 ms with `device_query`. The app installs no hook,
    so these keys keep their normal function. Pressing another key at the
    same time cancels.
  - Rules: lone keys only F13–F24, Pause and ScrollLock. Letters need two
    modifiers. Win+letter, Alt+F4, Alt+Space and Ctrl+F4 stay Windows'
    own. Capture happens in the web view because `device_query` lacks
    F21–F24 and Pause.
  - Some Copilot keys send only a short tap of Shift+Win+F23. A tap
    shorter than 300 ms then latches toggle mode instead of being
    dropped.
- **Paste:**
  - The text is cleaned first: line ends become `\n`, control characters
    (except `\n` and `\t`) and bidi overrides are removed, and it is cut at
    20 000 characters. This happens before the platform's cleanup too.
  - The text goes to the clipboard, excluded from Windows' clipboard
    history and cloud clipboard, then Ctrl+V is sent (`enigo`), after the
    person's modifiers are released. If the foreground window changed
    since the button went down (checked again right before the keystrokes
    and before typing as a fallback), the app does not paste; the text
    stays on the clipboard and the outcome says so.
  - The previous text clipboard is restored.
- **Overlay** (replaced by [0011](0011-overlay-controls-and-microphone-test.md)): a small window that cannot take focus or clicks
  (`dictation-overlay`, a capability of its own that may only listen to
  events). It is a live region showing „Hört zu“, the level and
  „Wird erkannt“. App commands are checked against capabilities (the app
  manifest in `build.rs`), and only `main`'s grants any, so the overlay
  can call none. The core emits `dictation:overlay` to the overlay alone
  and every app event (`app://navigate`, `inbox://unread`, `timer://*`,
  `dictation:*`) to `main` alone. Tauri still delivers a targeted event to
  a listener registered for any target, so the overlay's listen
  permission could in principle see `main`'s events too; none of them
  carries a token, a transcript or audio.
- **Modes:** `local`, `server` and `auto`. Auto runs a one-off benchmark
  and stays local when the real-time factor is ≤ 0.3. Server recognition
  and cleanup go through the platform's runs. Until that wiring exists
  they answer `server_not_available` / `cleanup_not_available`.
- **Privacy:** recordings stay in memory and are never written to disk.
  Audio and transcripts never enter logs, and audio never enters the web
  view.
- **Sign-out** clears the platform's settings and the person's in the
  core, and push-to-talk is armed only while the store is bound to a
  signed-in account, so nothing can re-arm the button before the next
  sign-in brings new settings.

## Consequences

- The installer grows by the three DLLs (~23 MB). Models are downloaded on
  demand from the platform's catalog.
- Known limits:
  - Pasting into an elevated window fails without a signal (UIPI). The
    text stays on the clipboard.
  - A non-text clipboard (an image) is not restored.
  - Password fields are not detected.
  - Whether a given Copilot key sends a hold or only a tap differs by
    device and is untested here.
- New crates: `sherpa-onnx`, `tauri-plugin-global-shortcut`, `device_query`,
  `cpal`, `arboard`, `enigo`, `active-win-pos-rs`, `bzip2` (pure Rust
  backend), `tar`.
- Licences are listed under Einstellungen › Über. They include Parakeet
  (CC-BY-4.0, attribution to NVIDIA), sherpa-onnx (Apache-2.0), ONNX Runtime
  (MIT) and Silero VAD (MIT).
