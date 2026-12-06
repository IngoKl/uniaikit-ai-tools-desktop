# Architecture

Audience: contributors and maintainers
Status: current for milestones 2 and 3 (in progress)
Last verified: 2026-12-06

UniAiKit Desktop is a thin client. The platform decides about content,
permissions and money; the app renders what the platform sends and does only
what must happen on the PC (spec: „What Lives Where“).

```text
┌────────────────────────── Windows PC ──────────────────────────┐
│  Web view (TypeScript UI, src/)                                │
│   features/*  ──►  runs/ (state machine)  ──►  api/ (client)   │
│                                         │                      │
│                              platform/ bridge (only place that │
│                              imports @tauri-apps/*)            │
│  ───────────────────────────────────────┼───────────────────── │
│  Rust core (src-tauri/)                 ▼                      │
│   auth/  PKCE + loopback sign-in, refresh token in Credential  │
│          Manager, single-flight refresh                        │
│   HTTP plugin (all platform requests), tray, window state      │
└────────────────────────────────┬───────────────────────────────┘
                                 │ HTTPS, contract/openapi.yaml
                      UniAiKit platform (Django, rest_api/)
```

## The contract

`contract/openapi.yaml` is the API between app and platform. The platform
repo owns it (`rest_api/openapi/v1.yaml`, served at `GET /api/v1/openapi.yaml`);
`npm run contract:sync` copies the committed version here and regenerates the
TypeScript types, so a contract change shows up as compile errors wherever the
client must follow. CI fails when the generated file is stale
(`npm run contract:check`). Operations marked `x-uniaikit-pending` have no
server route yet. Changes are proposed to the platform team as diffs against
their file.

Key rules from the contract:

- **Envelope.** Success bodies carry `success: true`; errors are
  `{success: false, error, detail, ...extra}`. `detail` is German, for the person.
- **Runs.** Starting work answers `202` with a run; progress is an SSE stream
  (`status`, `notice`, `reasoning`, `delta`, `activity`, `result`, `error`,
  `done`). Frames carry ids; the reader resumes with `Last-Event-ID` after a
  drop or after the server's ~120 s connection limit.
- **Open sets** everywhere the server may grow: event types, field types,
  run statuses, icon kinds, error codes.
- **Client identity.** Every request sends `X-UniAiKit-Client`; the server
  can refuse outdated clients with `426` (with `min_client_version` and an
  optional `download_url`).
- **Access.** The desktop app is off per instance until an operator turns it
  on (`ClientConfig.features.desktop_enabled`); `/me` answers `403
  desktop_not_allowed` or `account_deactivated` for accounts that may not use
  it. A refused `/me` (403, 426) shows its own screen instead of the app,
  offering a retry, a new version or another account (`auth/AccessRefusedView`).
- **Theme.** `ClientConfig.theme.primary` is the instance's colour, or null
  for the stock azure (`primaryFromConfig`).

## Instances

UniAiKit runs at many institutions. The app talks to one instance at a time,
chosen at first start or locked at build time (`UNIAIKIT_PLATFORM_URL`).
The native core checks an address with `GET /api/v1/client/config/` before
keeping it, stores the choice in the app's config folder, scopes the web
view's HTTP permission to it at startup and keeps the refresh token per
instance. Switching signs out and restarts the app. See decision 0006.

## UI layers (`src/`)

| Layer         | Responsibility                                                                                                              |
| ------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `api/`        | Generated types, `createHttp` (headers, 401 → single-flight refresh → retry), `ApiError`, `readRunEvents` (SSE with resume) |
| `platform/`   | `PlatformBridge`: Tauri implementation and a browser implementation for dev and tests                                       |
| `app/`        | Composition: services context, query client, router, shell, theme (web app look, decision 0005), bundled fonts              |
| `runs/`       | `runReducer` folds events into `RunState`; `useStreamedRun` follows any run (tool runs via `useToolRun`, chat turns)        |
| `components/` | Shared UI: `ToolForm` (schema-driven), `RunResultView`, `MarkdownView`, `PageHeader`, `Surface`, `ToolIcon`                 |
| `features/`   | One folder per view: start, chats, tools, history, folders, settings                                                        |

Server state lives in TanStack Query (keys in `app/queryClient.ts`); local
UI state stays in components. Nothing is persisted in the web view.

Chats keep their state in the address (`/chats?c=<conversation>`, or
`?bot=<chatbot>` for a chat not stored yet). A new chat is created with its
first message; the conversation pane keeps its React key through the change
of address, so the answer keeps streaming. Leaving a chat aborts the stream,
not the turn: on return, a stored answer that is still being written is
polled until it is done. A chat turn cannot be stopped (contract:
`cancelRun`), so the composer offers no Stop.

Known gaps in the contract; the platform accepted both fixes for its chats
milestone (2026-12-06):

- `Message` has no status yet. Until it gains `status` (`writing | done |
  failed | cancelled`, open set), an empty answer with a `run_id` counts as
  being written for ten minutes (`WRITING_TIMEOUT_MS`), then as „keine
  Antwort“.
- A new chat is created before its first message. If that message is
  refused (no credits, rate limit), an empty conversation stays; a retry
  reuses it. The platform will hide conversations without messages from
  the lists and sweep them after a grace period.

## Native core (`src-tauri/`)

| Module          | Responsibility                                                                                               |
| --------------- | ------------------------------------------------------------------------------------------------------------ |
| `auth/`         | Browser sign-in (PKCE S256, loopback redirect on `127.0.0.1`), token exchange, refresh with rotation, revoke |
| `auth/store.rs` | Refresh token in Windows Credential Manager (`keyring`), one entry per instance                              |
| `commands.rs`   | The command surface the UI may call                                                                          |
| `config.rs`     | Address rules, optional build-time lock (`UNIAIKIT_PLATFORM_URL`)                                            |
| `files.rs`      | Saving results: the save dialog hands out a one-time token; writes never overwrite                           |
| `instance.rs`   | The chosen instance: address check, `instance.json`, session state                                           |
| `tray.rs`       | Tray icon; closing the window hides to tray                                                                  |

The web view gets an HTTP permission scoped to the platform URL at runtime
(`lib.rs`), plus `core:default` and `window-state:default`. The CSP forbids
remote scripts and frames.

## Security notes

- The refresh token never enters the web view. Access tokens are short-lived
  and kept in memory only.
- Refresh is single-flight in both layers: the server keeps no grace period,
  so concurrent refreshes would count as token reuse and revoke the device.
- Model output is untrusted: rendered without raw HTML, no remote images,
  links opened only for http(s)/mailto through the native core.
- The app reads only files the person picks or drops; it never parses
  documents itself (the server extracts text).
- The app writes only where the person just pointed in the save dialog: the
  web view never names a path, it gets a one-time token from the core. An
  existing file is never overwritten; the new one gets a number.

## Testing

- Unit tests for pure logic (reducer, SSE parsing, HTTP layer, form rules).
- App tests (`src/app/App.test.tsx`) render the whole app against the MSW
  mock platform and drive it by roles and names, as a screen reader would.
- Rust unit tests cover PKCE, the loopback listener (over real TCP), URL
  validation and OAuth error handling.
