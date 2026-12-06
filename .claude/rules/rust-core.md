---
paths:
  - "src-tauri/**"
---

# The native core (`src-tauri/`)

Does only what must happen on the PC: sign-in and tokens, the chosen
instance, window and tray, (later) hotkeys, files and the folder watcher.

```bash
npm run rust:fmt     # cargo fmt --check
npm run rust:lint    # clippy --all-targets -D warnings (pedantic on)
npm run rust:test
```

`tauri::generate_context!` embeds the built UI; run `npm run build` once
before clippy on a fresh checkout.

## Shape

| Module        | Holds                                                                                                                 |
| ------------- | --------------------------------------------------------------------------------------------------------------------- |
| `lib.rs`      | Plugins, setup (instance → HTTP capability → `AuthManager`), close-to-tray, command list                              |
| `commands.rs` | Every command the web view may call; names mirror `src/platform/tauri.ts` `COMMANDS`                                  |
| `error.rs`    | `AppError` → `{code, message}`; `code` is stable and the UI branches on it                                            |
| `config.rs`   | Address rules (`parse_platform_url`), `endpoint()`, optional build lock `UNIAIKIT_PLATFORM_URL`                       |
| `instance.rs` | `Session` state, `instance.json`, the address check (`probe`, `read_config`)                                          |
| `auth/`       | PKCE + loopback sign-in, token exchange, single-flight refresh, revoke; `store.rs` keys the refresh token by instance |
| `files.rs`    | „Als Datei speichern“: save dialog → one-time token → write; never overwrites (`create_new`, numbered names)          |
| `tray.rs`     | Tray menu; closing the main window hides it                                                                           |

## Rules

- No `unwrap()`/`expect()` outside `run()`'s final start; return `AppResult`.
- A new error variant gets a snake_case `code` in `AppError::code` and a
  wording in `src/lib/errorMessage.ts`. Messages are English and for logs,
  except `client_outdated`, which carries the platform's `detail`.
- Build URLs under the instance with `config::endpoint(base, "path")`, never
  `Url::join("/path")` (it drops a base path like `/kit`).
- HTTP to the platform from the web view is allowed by a capability added at
  startup for exactly the current instance. A new instance means a restart
  (`instance_select`), never a widened scope.
- Refresh is single-flight (`refresh_gate`); the rotated refresh token is
  saved before the access token is handed out.
- Never log tokens, codes or URLs with queries (`reqwest::Error::without_url`).
- The web view never names a path. Files are written only to a place the
  person just picked in a dialog the core showed (`save_choose` returns a
  token, `save_write` consumes it once; the bytes come as a raw IPC body,
  the token in the `x-save-token` header). Dialog and opener run from Rust,
  so the web view gets no `dialog:*` or `opener:*` permission.
- A new command: add it to `generate_handler!`, to `COMMANDS` in
  `src/platform/tauri.ts`, to the `PlatformBridge` interface and to the
  browser stand-in.
