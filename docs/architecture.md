# Architecture

Audience: contributors and maintainers
Status: current
Last verified: 2026-12-14

UniAiKit Desktop is a thin client. The platform decides about content,
permissions and money; the app renders what the platform sends and does only
what must happen on the PC ([What lives where](#what-lives-where)).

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

## What lives where

Rule: **anything that decides about content, permissions or money belongs
on the server.** The app only does what must happen on the PC.

| On the PC (app)                                                                    | On the platform (server)                                                      |
| ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Sign-in flow; refresh token in Windows Credential Manager                          | Accounts, roles, which tools and chatbots a person sees                       |
| Main window, tray, toasts, hotkeys                                                 | Tool list, categories and forms as a schema with German and English labels    |
| Reading the files the person picks; writing result files as new files              | Text extraction, conversion to .docx and .pdf, file safety checks             |
| Local folders: grants, path checks, running the folder tools the platform asks for | The KI-Chat's loop, which tools it may call, what it must ask for (approvals) |
| Rendering Markdown results (sanitised)                                             | Runs, streaming, credits, rate limits, history, chats, custom chatbots        |
| Updating itself                                                                    | Feature switches, minimum client version                                      |
| Dictation: button, microphone, local recognition, paste (decision 0008)            | Whether dictation is offered, the model catalog, server recognition, cleanup  |

The app sends raw files and never parses a PDF or a .docx itself. It never
overwrites a file it did not mean to: a saved result whose name exists gets
a number (`Bericht – Zusammenfassung (2).md`), and a folder tool's write only
replaces the version the KI-Chat drafted on. The text editor saves back
only a file the person opened or picked in it, and only while the file is
unchanged on disk (decision 0012).

## The contract

`contract/openapi.yaml` is the API between app and platform. The platform
repo owns it (`rest_api/openapi/v1.yaml`, served at `GET /api/v1/openapi.yaml`);
`npm run contract:sync` copies the committed version here and regenerates the
TypeScript types, so a contract change shows up as compile errors wherever the
client must follow. CI fails when the generated file is stale
(`npm run contract:check`). The contract is v1, at `1.3.0`: every
operation has a server route, and within v1 it only grows additively (new
paths, optional fields, open-set members). Changes are proposed to the platform team as diffs against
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

| Layer         | Responsibility                                                                                                                                                      |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `api/`        | Generated types, `createHttp` (headers, 401 → single-flight refresh → retry), `ApiError`, `readRunEvents` (SSE with resume)                                         |
| `platform/`   | `PlatformBridge`: Tauri implementation and a browser implementation for dev and tests                                                                               |
| `app/`        | Composition: services context, query client, router, shell, theme (web app look, decision 0005), bundled fonts                                                      |
| `runs/`       | `runReducer` folds events into `RunState`; `useStreamedRun` follows any run (tool runs via `useToolRun`, chat turns)                                                |
| `components/` | Shared UI: `ToolForm` (schema-driven), `RunResultView`, `MarkdownView`, `PageHeader`, `Surface`, `ToolIcon`                                                         |
| `features/`   | One folder per view: start, chats, tools, history, inbox, apps, nib, learning, dictation, quickBar, settings; `assistants/` is shared by Nib and the Lernbegleitung |

Server state lives in TanStack Query (keys in `app/queryClient.ts`); local
UI state stays in components. Nothing is persisted in the web view.

Besides the main window there are four small pages with their own windows:
the dictation overlay (`overlay.html`), the Lernbegleitung's mini timer
(`mini-timer.html`, `features/learning/timer/MiniTimer.tsx`), which shows
the core's timer and may only pause, resume and stop it, and the quick bar
(`quick-bar.html`, `features/quickBar/`), and Nib on the desktop
(`nib-pet.html`, `features/nib/pet/`), a toy turned on in Nib's settings
that shows the mascot in a transparent window over other apps: its mood
follows how long the cursor has not moved, it cheers when a tool run
finishes (its bubble opens the result), holds an envelope while messages
are unread, sits still with a countdown during a Lerneinheit, listens along
while dictating, wears the equipped skin, walks a little now and then and
can be petted; a double click opens Nib's chat. It gets counts and flags
from the core (`nib-pet://status`), never content.
The quick bar is the main
window's tool page in small: a global shortcut (Einstellungen →
Schnellleiste) shows it over any app; the person types to find a tool, runs
it (`source: quick_bar`) and copies or saves the result. Esc hides it and a
run keeps going. Each time it is shown it asks the core for the clipboard's
text (`quick_bar_clipboard`, only while Einstellungen → Schnellleiste allows
it, never content a password manager marks secret); while there is some,
the list narrows to tools that take text and the picked tool's form starts
with it, sent only when the person runs it. It has the session and the
instance's HTTP scope, but of the commands only what a run needs and the
clipboard (capability `quick-bar`); it never signs in, and without a
session it points to the main window.

The contract 1.2.0 and 1.3.0 views, each hidden when its `ClientConfig.features`
switch is off:

- **Texteditor** (`features/editor/`, `/editor`, switch `editor`, 1.3.0):
  a scratch pad, local text files (`documents.rs`) and files in the
  person's folders on the platform, in tabs. Its „KI-Hilfe“ runs the
  platform's writing tool (`GET /writing-help/` names it; tasks and tones
  come from the tool's fields), shows the suggestion as text or as a word
  diff and inserts it as one undoable edit (decision 0012).

- **Nachrichten** (`features/inbox/`, `/inbox?m=<message>`): the inbox as on
  the web. Opening a message marks it read; every write answers the unread
  count, which goes to the core for tray and badge at once (a list answer
  only when no newer count was reported). A message's `target` opens in the
  app where it can (`targetRoute`), else its `link_url` in the browser.
- **Apps** (`features/apps/`): the App Builder's apps; a click opens an
  app's `web_url` in the browser, nothing of it runs here. The App Builder
  itself is linked only when the server sends `builder_url`.
- **Nib** (`features/nib/`, `/nib`, `?pane=settings`) and the
  **Lernbegleitung** (`features/learning/`, `/lernen`, `?pane=sessions` or
  `settings`): chats with an assistant. A turn is an `assistant_turn` run
  whose answer arrives whole (`assistants/useAssistantTurn.ts`); answers,
  proposal cards, activities and suggestions are read field by field as
  untrusted data (`assistants/answer.ts`). The Lernbegleitung's Lerneinheit
  timer runs in the native core (`timer.rs`), so it keeps going with the
  window closed.

Chats keep their state in the address (`/chats?c=<conversation>`, or
`?bot=<chatbot>` for a chat not stored yet). A new chat is created with its
first message; the conversation pane keeps its React key through the change
of address, so the answer keeps streaming. Leaving a chat aborts the stream,
not the turn: on return, a stored answer that is still being written is
polled until it is done. A chat turn cannot be stopped (contract:
`cancelRun`), so the composer offers no Stop.

An assistant message carries `status` (open set: `writing`, `done`,
`failed`, `cancelled`). `writing` shows „Die Antwort wird noch
geschrieben …“ and keeps the conversation polled; an empty answer in any
other status shows „keine Antwort“. A new chat is created before its first
message; if that message is refused (no credits, rate limit), the platform
leaves the empty conversation out of the lists and deletes it after a grace
period, and a retry in the open view reuses it.

## Native core (`src-tauri/`)

| Module          | Responsibility                                                                                                                                                                                                     |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `auth/`         | Browser sign-in (PKCE S256, loopback redirect on `127.0.0.1`), token exchange, refresh with rotation, revoke                                                                                                       |
| `auth/store.rs` | Refresh token in Windows Credential Manager (`keyring`), one entry per instance                                                                                                                                    |
| `commands.rs`   | The command surface the UI may call; thin, delegates to the modules below                                                                                                                                          |
| `config.rs`     | Address rules, optional build-time lock (`UNIAIKIT_PLATFORM_URL`)                                                                                                                                                  |
| `files.rs`      | Saving results: the save dialog hands out a one-time token; writes never overwrite                                                                                                                                 |
| `documents.rs`  | The text editor's local files: open dialog → opaque handle; saves back only through a handle, only while the file's stamp matches (decision 0012)                                                                  |
| `folders/`      | Local folders for the KI-Chat: grants, path checks, the folder tools, answering the platform                                                                                                                       |
| `http.rs`       | The core's own HTTP: one client recipe (no redirects), the client header, authorised requests with one retry                                                                                                       |
| `instance.rs`   | The chosen instance: address check, `instance.json`, session state                                                                                                                                                 |
| `tray.rs`       | Tray icon; closing the window hides to tray; the unread count, the balance and the running jobs in tooltip and menu; „Schnellleiste öffnen“                                                                        |
| `activity.rs`   | Poll targets for the tray: the balance (`/me`, while `credits` is on; one toast when the server reports it `low`), the running jobs (`/runs/`, toast when a tool run finishes), the quick bar's and Nib's switches |
| `quick_bar.rs`  | The quick bar: its global shortcut (`settings.quick_bar*`), its window (built once, then shown and hidden), the clipboard's text it offers                                                                         |
| `store.rs`      | Local app data per instance and account, wiped on sign-out and instance switch (decision 0007)                                                                                                                     |
| `notify.rs`     | Windows toasts from Rust only, with the core's or the platform's texts (honours „Benachrichtigungen“); a click opens the toast's in-app route                                                                      |
| `poller.rs`     | One background task while signed in: feature switches, then `GET /api/v1/inbox/summary/` at `poll_seconds`, `GET /api/v1/dictation/config/` for dictation and the targets in `activity.rs`                         |
| `learning.rs`   | The Lernbegleitung's planned session: the poller reads its state and overview every 5 minutes; one toast at the next session's start                                                                               |
| `timer.rs`      | The Lerneinheit timer (running, paused, done); keeps going with the window closed; its events go to the views                                                                                                      |
| `mini_timer.rs` | The optional always-on-top mini timer window while a timer runs or is paused (off by default)                                                                                                                      |
| `nib_pet.rs`    | Nib on the desktop: an optional transparent always-on-top window while Nib is on (off by default); its status (unread, Lerneinheit, finished runs, dictation, skin) and the cursor's idle time                     |
| `dictation/`    | Push-to-talk (decision 0008): button, microphone, sherpa-onnx engine, models, paste, overlay window                                                                                                                |

The main window's web view gets an HTTP permission scoped to the platform
URL at runtime (`lib.rs`), plus `core:default`, `window-state:default` and
the `allow-<command>` permission of every app command
(`capabilities/default.json`; `build.rs` lists the commands in the app
manifest, so Tauri checks them per window). The dictation overlay listens
to its events and may call only `dictation_overlay_stop` and
`dictation_overlay_cancel` (decision 0011). The Lernbegleitung's optional mini
timer window (`mini_timer.rs`, capability `learning-timer`) listens to the
timer's events and may call only `timer_state`, `timer_pause`,
`timer_resume` and `timer_stop`. Nib's desktop window (`nib_pet.rs`,
capability `nib-pet`) listens to its status, may drag itself and call only
`nib_pet_idle_seconds`, `nib_pet_status`, `nib_pet_open` (chat, inbox or
result; the core picks the route), `nib_pet_step` (the core moves only this
window, inside its work area) and `nib_pet_hide`. The core emits app events to the
main window only (the timer's events also to the mini timer window, the
pet's status only to Nib's desktop window). The CSP forbids remote scripts and frames.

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
  existing file is never overwritten; the new one gets a number. The one
  exception is the text editor: it replaces a file the person opened or
  picked there, through a handle, and only while the file is unchanged on
  disk (decision 0012).
- Dictation recordings stay in memory, and audio never reaches the web view
  or a log. Speech models come only from the platform's catalog: https, the
  sha256 is checked before unpacking, and the unpacker refuses path escapes
  and links (decision 0008).

## Testing

- Unit tests for pure logic (reducer, SSE parsing, HTTP layer, form rules).
- App tests (`src/app/App.test.tsx`) render the whole app against the MSW
  mock platform and drive it by roles and names, as a screen reader would.
- Rust unit tests cover PKCE, the loopback listener (over real TCP), URL
  validation and OAuth error handling.
