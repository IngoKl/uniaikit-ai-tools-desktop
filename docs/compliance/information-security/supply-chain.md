# Updates and Supply Chain

Audience: Operators and compliance officers
Status: Deep dive
Primary source files: `src-tauri/src/updater.rs`, `src-tauri/tauri.conf.json`, `src-tauri/build.rs`, `.github/workflows/release.yml`, `docs/releasing.md`, `docs/architecture.md`
Last verified: 2026-12-21

Deep dive for [Cyber Resilience Act](../frameworks/cyber-resilience-act.md).

How the code that runs on a person's PC gets there, and what protects the
path. Design and the release procedure:
[architecture: Updates](../../architecture.md#updates) and
[Releasing](../../releasing.md).

## The Update Path

| Step                                                           | What protects it                                                                                                                                                                         |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The app reads `latest.json` from the project's GitHub releases | `https` to `github.com`; the file names the version, the installer URL and the installer's signature                                                                                     |
| The app downloads the installer                                | The signature is checked against the public key built into the app (`plugins.updater.pubkey`, `requireSignedVersion`) before anything runs; a mismatch fails before the installer starts |
| The installer runs                                             | NSIS, passive mode, per user (`installMode: currentUser`), so it needs no administrator rights                                                                                           |
| A locked build                                                 | Never takes the public installer, which would drop the institution's lock; the institution ships its own updates                                                                         |

The signing key is the one secret of the release path. It lives outside the
repository, in a `release` environment of the GitHub project (which the release
documentation says to protect, with `main` only and ideally a required reviewer), and its
loss means installed apps cannot be updated; its theft would let someone
push code to every installed app
([Releasing](../../releasing.md#the-secrets)). The release job runs only on
`main`, only after the CI gates passed on the same commit, keeps no token in the
checkout and pins third-party actions by commit.

## What Is Built In

- **The speech engine.** sherpa-onnx and ONNX Runtime ship as DLLs next to the
  executable; `build.rs` checks the DLLs, sherpa-onnx's archive and the bundled
  voice-activity model against pinned SHA-256 values (x64 only), and the DLLs
  sit next to the executable so that the older `onnxruntime.dll` in System32 is
  not loaded in their place.
- **The web view.** The installer downloads Microsoft's WebView2 bootstrapper
  when WebView2 is missing (`webviewInstallMode: downloadBootstrapper`).
- **Dictation models** are not part of the installer: the core downloads them
  from hosts the platform names, with a SHA-256 check
  ([Dictation](../data-protection/dictation.md#model-downloads)).
- **Fonts, grain and sketches** are bundled in the app (`src/assets/`).

## Gaps

### Open Items

- The repository gaps (no SBOM, no dependency audit, no `SECURITY.md`, no
  `LICENSE`, no Authenticode signature) are in
  [Cyber Resilience Act](../frameworks/cyber-resilience-act.md#gaps).
- The update check cannot be turned off in the app except by a locked build
  ([Usage Reports and Updates](../data-protection/telemetry.md#updates)).
- The release path has one signing key; its theft would let someone push code to
  every installed app ([Releasing](../../releasing.md#the-secrets)).

### Operator Checks

- Protect the `release` environment as [Releasing](../../releasing.md) says, or
  distribute a locked build and its updates yourself.
