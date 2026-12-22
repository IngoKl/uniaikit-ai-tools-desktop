# Isolation Between the Web View and the Core

Audience: Operators and compliance officers
Status: Deep dive
Primary source files: `src-tauri/capabilities/*.json`, `src-tauri/build.rs`, `src-tauri/src/lib.rs`, `src-tauri/src/webview_profile.rs`, `src-tauri/src/commands.rs`, `src-tauri/src/instance.rs`, `src-tauri/src/config.rs`, `src-tauri/tauri.conf.json`, `docs/architecture.md`
Last verified: 2026-12-21

Deep dive for [Cyber Resilience Act](../frameworks/cyber-resilience-act.md).

The app's security rests on a split: the web view renders and the Rust core does
everything that touches the PC, a token or the network. This page lists the
controls of that split. The rules and their reasons are in
[architecture: Security Notes](../../architecture.md#security-notes).

## Controls

| Control                                    | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Capabilities per window                    | Each window may call only the commands its capability grants (`capabilities/*.json`); `build.rs` lists every command, so a command no capability names is unreachable. Windows: the main window (`default`), `quick-bar`, `agent-pill`, `agent-ink` (one command: pull the marks), `dictation-overlay` (stop and cancel), `learning-timer`, `nib-pet` (no HTTP, no store)                                                                                                 |
| HTTP scoped to one instance                | The main window, the quick bar and the agent pill get an HTTP permission for `<instance>/*` only, added at startup; switching instance restarts the app because the scope cannot be narrowed later. No `window.fetch` for platform requests                                                                                                                                                                                                                               |
| A strict content security policy           | `default-src 'self'`; scripts and frames from nowhere else; `connect-src` the app and the IPC channel; `object-src 'none'`; `form-action 'none'`; `img-src` allows `https:` and local addresses (tool icons the platform names and images loaded through the platform client as `blob:`)                                                                                                                                                                                  |
| `freezePrototype`                          | Tauri freezes the JavaScript prototypes of the web view                                                                                                                                                                                                                                                                                                                                                                                                                   |
| The core checks what the web view hands it | Run and call ids are plain tokens; a folder call's tool, arguments and paths are validated against the grant; a Nibdive batch is validated against limits and a key whitelist; a save goes through a one-time token, never a path from the web view; a tool folder is an opaque token, a file in it is read by a relative path checked against the folder, and a result file's name from the server is reduced to a plain name before it is joined onto the output folder |
| Secrets stay in the core                   | The refresh token lives in Credential Manager and is single-flight refreshed; the web view sees access tokens only, in memory                                                                                                                                                                                                                                                                                                                                             |
| Events carry nothing sensitive             | Tauri does not fully isolate events between windows, so events carry ids, counts or nothing; text such as an appointment's title, a task's words or the marks of the ink is pulled by the window that needs it, through a command only its capability grants                                                                                                                                                                                                              |
| The instance address is checked            | `https://` is required except for loopback addresses (`127.0.0.1`, `localhost`, `[::1]`; `src-tauri/src/config.rs`); the core probes the address with `GET /api/v1/client/config/` without following redirects and caps the answer at 256 KiB (64 KiB for token answers)                                                                                                                                                                                                  |
| Store namespaces                           | The web view may read and write only `settings.*`, `nib.*` and `ui.*`; a new namespace for it is reviewed like a new permission                                                                                                                                                                                                                                                                                                                                           |
| Untrusted output                           | Model text renders only through `MarkdownView`: no raw HTML, no remote images, links only `http`, `https` and `mailto`, opened through the core                                                                                                                                                                                                                                                                                                                           |
| No `unsafe`                                | The app's Rust crate forbids `unsafe_code`; the capture, input and Windows access go through safe wrapper crates                                                                                                                                                                                                                                                                                                                                                          |
| The loopback sign-in                       | PKCE; the listener binds `127.0.0.1` only                                                                                                                                                                                                                                                                                                                                                                                                                                 |

## Gaps

### Open Items

- The core trusts the pill's `confirmed` for Nibdive: the platform's
  confirmation gate is the authority; the core re-checks only risky key
  combinations (`src-tauri/src/screen_agent/keys.rs`) and otherwise takes
  `confirmed` from the pill window. A compromised pill could pass a
  confirmation it was not given
  ([architecture: Security Notes](../../architecture.md#security-notes)).
- A web pane inside an editor that the UI Automation lookup cannot see counts as
  the editor, so the platform may relax its confirmation for typing there
  (`src-tauri/src/screen_agent/pane.rs`).
- `img-src` allows any `https` host (`src-tauri/tauri.conf.json`): a tool icon
  of kind „image“ is requested by the web view directly, so the host the
  platform names sees the PC's IP address.
- The web view's profile is cleared on sign-out through an asynchronous call
  that a WebView2 runtime too old to offer it skips
  ([Local Data](../data-protection/local-data.md#the-web-view)).
- Reading the focused element for the pane check makes a Chromium pane build its
  accessibility tree ([architecture: Security Notes](../../architecture.md#security-notes)).
- Pasting into an elevated window is noticed ahead of the paste from that
  process's token; where the process cannot be opened, only when Windows reports
  the refused input (UIPI;
  [Dictation](../data-protection/dictation.md#gaps)).
- No app-specific page exists for ISO/IEC 27090 although Nibdive reads screen
  content: instruction-like text on the screen is data to the platform, and the
  model can still be misled ([Risk Assessment](../risk-assessment/feature-exposure.md)).
