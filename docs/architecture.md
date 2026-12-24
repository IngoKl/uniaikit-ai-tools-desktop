# Architecture

How the app is built and the few rules that hold it together.

```text
┌────────────────────────── Windows PC ──────────────────────────┐
│  Web view (TypeScript UI, src/)                                │
│   features/*  ──►  runs/ (state machine)  ──►  api/ (client)   │
│                                         │                      │
│                              platform/ bridge (only place that │
│                              imports @tauri-apps/*)            │
│  ───────────────────────────────────────┼───────────────────── │
│  Rust core (src-tauri/)                 ▼                      │
│   sign-in and tokens, HTTP, files, folders, tray, toasts,      │
│   quick bar, timer, dictation, local store                     │
└────────────────────────────────┬───────────────────────────────┘
                                 │ HTTPS, contract/openapi.yaml
                      UniAiKit platform (Django, rest_api/)
```

## What Lives Where

Rule: **anything that decides about content, permissions or money belongs
on the server.** The app only does what must happen on the PC.

| On the PC (app)                                                            | On the platform (server)                                            |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Sign-in flow; refresh token in Windows Credential Manager                  | Accounts, roles, which tools and chatbots a person sees             |
| Windows, tray, toasts, hotkeys, quick bar                                  | Tool list and forms (as a schema), feature switches                 |
| Reading files the person picks; saving results as new files                | Text extraction, conversion to .docx/.pdf, file safety checks       |
| Tool folders: listing an input folder, writing results to an output folder | Which files a tool takes, the upload limits, the result files       |
| Local folders for the KI-Chat: grants, path checks, file tools             | The KI-Chat's loop, which tools it may call, approvals              |
| Rendering Markdown results (sanitized)                                     | Runs, streaming, credits, rate limits, history, chats               |
| Dictation: button, microphone, local recognition, paste                    | Whether dictation is offered, the model catalog, server recognition |

The app sends raw files and never parses a PDF or .docx itself. It never
overwrites a file by accident: a saved result whose name exists gets a
number (`Bericht – Zusammenfassung (2).md`), also in an output folder
([Tool Folders](#tool-folders)). The only exception is the
[text editor](#text-editor).

## The Contract

`contract/openapi.yaml` is the API between app and platform. The platform
owns it (`rest_api/openapi/v1.yaml`); `npm run contract:sync` copies the
committed version here and regenerates the TypeScript client, so a change
shows up as type errors wherever the app must follow. Its version and
how it may change are in [AGENTS.md](../AGENTS.md#rules).

- **Envelope.** Success bodies carry `success: true`; errors are
  `{success: false, error, detail}`, with `detail` in German for the person.
- **Runs.** Starting work answers `202` with a run; progress is an SSE
  stream (`status`, `delta`, `result`, `error`, `done`, …). The reader
  resumes with `Last-Event-ID` after a drop or the server's ~120 s limit.
- **Open sets.** Event types, field types, statuses and error codes may
  grow; the app ignores what it does not know.
- **Client identity.** Every request sends `X-UniAiKit-Client`, with
  `caps=` naming what this build can do (`local_folders`, `computer_use`;
  `CAPABILITIES` in `http.rs` and `services.tsx` stay in step); an outdated
  app gets `426` with `min_client_version` and a download link.
- **Access.** The desktop app is off per instance until an operator enables
  it (`features.desktop_enabled`). Every view is hidden while its feature
  switch is off. The platform also reports `features.watched_folders`
  („Überwachte Ordner“); the app has no such feature, so it reads the
  switch nowhere and an operator turning it on or off changes nothing here.
  Whoever builds the feature gates it on that switch like the others.
- **Tool catalog.** Tools are sorted by the web catalog's activities
  (`ToolPage.activities`, `Tool.activity`), named and ordered by the
  instance's operator; the app holds no list of them. A tool in none (a
  person's own tool) comes last under „Weitere Werkzeuge“. An older
  instance sends no activities; the app then sorts by the
  technical type (`categories`), so an older instance keeps its filters.

## Instances

UniAiKit runs at many institutions; the app talks to **one instance at a
time**. At first start the person enters an address; the core checks it
with `GET /api/v1/client/config/` (no redirects followed) and keeps it in
`instance.json`. `https://` is required except for `localhost`. Its
certificate may lead to a Mozilla root or to one in Windows' certificate
store, so an institution's own CA or TLS inspection works as in the browser.

- Switching signs out and **restarts the app**: the web view's HTTP
  permission is scoped to one instance at startup and cannot be narrowed
  later.
- The refresh token is stored per instance, so it only goes to the
  instance that issued it.
- A build with `UNIAIKIT_PLATFORM_URL` set is locked to that instance.
- The core reads an instance's answers with a cap, so a hostile address
  cannot stream into memory: 256 KiB for the configuration, 64 KiB for token
  answers.

## Local Data

Small values that survive a restart (settings, Nib's transcript, timer
state, answers not handed in yet) live in one store in the core (`store.rs`):
`%LOCALAPPDATA%\de.uniaikit.desktop\<instance>\store\<account>\<key>.json`.

- Keys are `namespace.name`. The web view may only use `settings.*`,
  `nib.*` and `ui.*`; the rest belongs to the core. Adding a namespace for
  the web view is reviewed like a new permission.
- Writes are atomic and capped (4 MiB per value, 32 MiB / 512 keys per
  account).
- Everything is **wiped on sign-out and on instance switch**, and so is the
  web view's own profile (cookies, storage, cache; `webview_profile.rs`).
- **Drafts** (`ui.drafts`, `app/drafts.tsx`) are what the person typed or
  picked and has not handed in: the answers to a course's essay and
  questions, the answer to a flashcard, the key points of a finished
  Lerneinheit. They stay when the person leaves the view or closes the app;
  handing in removes a draft.
- The uninstaller's „Lösche die Anwendungsdaten“ deletes the app's folders and
  ends the sign-in: it starts the app with `--forget-sign-in`
  (`installer/hooks.nsh`, `uninstall.rs`), because only the app knows its
  credential.
- Never stored here: tokens, file contents, anything the platform already
  keeps (messages, runs, chats).
- Exceptions outside the store: speech models (shared, public data),
  [meeting recordings](#meeting-recorder) (the audio 30 days, the rest until
  the person deletes them), the registry value that
  [starts the app with Windows](#start-with-windows) and the folders granted
  to the KI-Chat (`<instance>\grants\<account>.json`). Recordings and grants
  stay when the person signs out and are the account's own: the next account
  on this PC neither sees nor uses them.

## UI (`src/`)

| Folder        | What it does                                                                                 |
| ------------- | -------------------------------------------------------------------------------------------- |
| `api/`        | Generated client, HTTP layer (401 → one shared refresh → retry), errors, SSE reader          |
| `platform/`   | The bridge to the core; a browser stand-in for `dev:mock` and tests                          |
| `app/`        | Providers, router, shell, theme, query client (`queryClient.ts` holds all query keys)        |
| `runs/`       | `runReducer` folds run events into state; `useStreamedRun` follows any run                   |
| `components/` | Shared UI: `ToolForm` (schema-driven), `RunResultView`, `MarkdownView`, …                    |
| `features/`   | One folder per view (tools, chats, history, inbox, editor, meetings, flashcards, courses, …) |
| `mocks/`      | The mock platform (MSW) with contract-typed fixtures                                         |

Server state lives in TanStack Query; local UI state stays in components.
**Nothing is persisted in the web view.**

A flashcard's rating and a finished Lerneinheit count once. Each keeps its
`Idempotency-Key` until the platform has answered, so pressing again after a
lost answer repeats the request instead of sending a second one
(`api/idempotency.ts`). A Lerneinheit's key is made from its start
(`sessionLogKey`), so it is the same after leaving the view or reopening the
app. Key points changed after the platform kept the first version are not
saved, and the wrap-up says so.

Queries load again in the background (when the window comes to the front, after
a run). When that fails, the view keeps what it shows: it puts an error in the
place of its content only while there is no data (`data === undefined`, not
`isError`), so a dropped connection never takes a form or a result away. A load
the person asks for says when it fails: „Weitere laden“ below a list, the next
flashcards once those at hand are rated, „Erneut prüfen“ in the Lernbegleitung.

A tool page goes on while the person is in another view
(`app/keptViews.tsx`): it is mounted above the router, one page per tool, and
only shown in its place. The filled-in form, an upload, a run, a folder batch
and the result are as they were left, until the person signs out or quits. When
the platform changes the tool meanwhile, the form keeps what still has a place
in it (`fitDraft`).

A list keeps its search and filter the same way (`useKeptState`: tools, inbox);
Verlauf keeps its tool and page in the route.

A run belongs to the platform, not to the view that started it
(`runs/useStreamedRun.ts`). Leaving the view ends only the reading: a request
still on its way, with its files, is let through, and the run is in Verlauf.
While the platform cannot be reached the reader waits, and the view says so
(„Verbindung wird wiederhergestellt …“); only answers of the platform that
bring nothing new use its attempts up. A run the reader has to give up is not
called failed: the view says that it goes on and offers Verlauf. Stopp asks
the platform, also for a run whose request is still on its way, and the run is
over when its stream says so; a Stopp that did not get through says so and can
be pressed again.

Leaving any other view ends its state and the stream it reads. What only this
app can finish outlives the view in a provider in the shell, until sign-out:
the drafts and analysis runs of Meetings (`features/meetings/session.tsx`),
Nib's conversation with the answer on its way (`features/nib/session.tsx`; the
platform keeps no copy of it), and the folders of a KI-Chat with its running
turn (`features/chats/session.tsx`; the platform reaches them only through the
app).

Files are screened where they are picked or dropped (`screenFiles` in
`components/toolForm/dropRules.ts`), against the limits the server sent
(`Tool.accepts.files`, a chatbot's `accepts_files`, the config's `upload`):
a file that cannot be used is refused at once with its name and the reason
in an alert, never kept to fail at submit. Next to the zone and the
composer one line says which instance the files go to, by host name, and
that the model processes them there.

A tool may name its uploads (`Tool.accepts.files.slots`). It then takes files
only there, each as `files[<slot>]`; plain `files` is for a tool without
slots (`buildRunForm`). `fileZones` in `components/toolForm/model.ts` turns
the slots into the form: a single slot takes any number of files and looks
like the zone of every other tool; several slots are different documents (an
original and the version to compare) and get a named zone each, for one file.

A link the core refuses (not http, https or mailto) or cannot open says so in
a toast (`useOpenExternal`, `components/OpenLink.tsx`); a failure while the
app starts shows a message with a retry (`app/StartupError.tsx`) instead of a
blank window.

After a navigation the next view starts at its top (`app/viewFocus.ts`). When
the focused element went away with the old view, the title of the new one takes
the focus: a screen reader reads it, and Tab goes on from there. An element
that is still there keeps the focus (the rail's tab), and so does one the view
focuses itself.

Besides the main window there are small windows, each with its own HTML
entry and its own narrow capability: the quick bar (`quick-bar.html`), the
dictation overlay (`overlay.html`), the Lernbegleitung's mini timer
(`mini-timer.html`), Nib on the desktop (`nib-pet.html`) and the
Nibdive's pill (`agent-pill.html`) and ink (`agent-ink.html`).

### The Gate Around the App

`auth/AuthGate.tsx` decides whether the main window shows the app. The app
holds open texts, forms and runs, so it goes only when it must:

- `/me` and the config are asked for again while the app runs (on focus,
  after every run). An error page stands in for the app only while nothing was
  ever loaded; the gates of the quick bar and the pill keep the same rule.
- An expired sign-in (401) and a refusal of the account or this version (403,
  426) cover the app; it stays mounted out of sight. The same person signs in
  again and finds everything as they left it, and a refusal can be put aside
  to save open work first.
- When somebody else signs in, or on a sign-out, the app starts afresh: cached
  answers, open views and their texts are dropped before the next account sees
  anything.

Nothing waits for Windows to report a connection (`networkMode` in
`app/queryClient.ts`): signing out and local data work without one, and a call
to the platform fails and says so.

## Native Core (`src-tauri/`)

| Module                                       | What it does                                                                                   |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `auth/`                                      | Browser sign-in (PKCE, loopback on `127.0.0.1`), refresh, token in Credential Manager          |
| `uninstall.rs`                               | Ends the sign-in when the uninstaller deletes the [local data](#local-data)                    |
| `commands.rs`                                | Every command the UI may call; thin, delegates to the modules                                  |
| `http.rs`                                    | The core's own platform requests (client header, one retry after refresh)                      |
| `instance.rs`, `config.rs`                   | The chosen instance, address rules, build-time lock                                            |
| `files.rs`                                   | Saving results through a save dialog; never overwrites                                         |
| `documents.rs`                               | The text editor's local files                                                                  |
| `folders/`                                   | Local folders for the KI-Chat                                                                  |
| `tool_folders.rs`                            | [Tool folders](#tool-folders): picking, listing and reading an input folder, the output folder |
| `store.rs`                                   | [Local data](#local-data)                                                                      |
| `poller.rs`, `activity.rs`                   | Background polling: feature switches, unread count, balance, running jobs                      |
| `tray.rs`, `notify.rs`                       | Tray icon and menu (in the account's language); Windows toasts                                 |
| `autostart.rs`                               | [Start with Windows](#start-with-windows): the registry value and the hidden start             |
| `quit.rs`                                    | „Beenden“ in the tray: asks first while the [text editor](#text-editor) holds unsaved text     |
| `quick_bar.rs`                               | The quick bar's shortcut, window and clipboard offer                                           |
| `timer.rs`, `learning.rs`, `mini_timer.rs`   | The Lernbegleitung's timer and planned sessions                                                |
| `nib_pet.rs`, `nib_timer.rs`, `reminders.rs` | [Nib on the desktop](#nib-on-the-desktop): window, speech bubble, timer, reminders             |
| `screen_agent/`                              | [Nibdive](#nibdive): pill, ink, capture, input, guards                                         |
| `dictation/`                                 | [Dictation](#dictation)                                                                        |
| `meetings/`                                  | [Meeting recorder](#meeting-recorder)                                                          |

Each window may call only the commands its capability grants
(`capabilities/*.json`; `build.rs` lists every command). Events to the small
windows never carry anything sensitive, because Tauri does not fully isolate
events between windows.

## Feature Notes

### Tools and Chatbots the App Brings

The app shows what the platform offers its desktop surface (`GET /api/v1/tools/`,
`GET /api/v1/chatbots/`); the platform decides per type. The full inventory
with the reasons is in the platform's `docs/reference/api/desktop.md`
(„What the Desktop Does Not Bring“). What the app does with each:

| Type                                                                                                                          | Decision     | In the app                                                                                                                                                                                                                                                                                         |
| ----------------------------------------------------------------------------------------------------------------------------- | ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Image generation tools (Bildgenerator, color palette, icon set, sprites, textures)                                            | Brought      | An ordinary run. The result is `RunResult.kind` `image`: each picture is downloaded with the person's token, shown from memory and written only when the person presses „Als Datei speichern“ (the app's save flow: a new file, a number when the name exists). Credits are shown as for any run.  |
| Agentic tools (web search, literature finder, horizon scanner, topic briefing, time zone agent)                               | Brought      | An ordinary run: the research happens on the platform with read-only tools, so there is no approval to render; the result has the usual Copy and Save.                                                                                                                                             |
| Research with attached remote servers (`connected-services-research`)                                                         | Bring later  | The platform withholds it on the desktop surface until an operator decides on remote servers there; the app then needs nothing new.                                                                                                                                                                |
| Chatbots that start from material (tutor, oral exam, statistics advisor, interview trainer, conference Q&A, dialog simulator) | Brought      | `Chatbot.material` says what to ask for: the app shows a start form (a file per slot from its file picker, or pasted text, and the settings) and creates the chat with one multipart request. The first message follows in the open chat. The open chat lists its material by label and file name. |
| Chatbots that start from a web address (arXiv, chat with a codebase)                                                          | Bring later  | The platform fetches the address when the chat starts; the start form takes an address instead of a file. Needs a platform route first.                                                                                                                                                            |
| Chatbots with collections or folders (law and regulation sources, folder chat, job simulator)                                 | Bring later  | Need a collection picker or the web page's folder routing.                                                                                                                                                                                                                                         |
| Advisory board and group chats                                                                                                | Not now      | Several voices in one chat need a cast picker and a message view for personas.                                                                                                                                                                                                                     |
| Voice mode, rooms, inbound tools                                                                                              | Not sensible | The app has its own dictation; rooms are shared spaces; inbound tools are triggered from outside.                                                                                                                                                                                                  |

The local folders of the KI-Chat stay the KI-Chat's. A material chatbot reads
only the files the person picks in its start form (`features.local_folders` is
not involved), within the platform's upload limits (`config.upload`) and the
chatbot's own file types and size; the platform checks every file again.

### Risk Classifications

A tool page shows the classifications of the platform's web page before a run,
folder runs included: `Tool.risk` (EU AI Act, data protection, the AI
provider's data risk), one badge per entry under the header
(`src/features/tools/RiskNotice.tsx`), each level's meaning behind a button.
The platform rates and words them; the app only colors the levels it knows, so
an unknown kind or level still reads. A platform that sends none gets no
section.

### Tool Folders

For a tool that takes files, the tool page offers „Ordner wählen“ (an input
folder) beside adding single files, and „Ausgabeordner wählen“ (an output
folder). The app sends the input folder's files to the tool and writes the
result files (`RunResult.files`) into the output folder. It needs no
contract change: the types come from `Tool.accepts.files`, the limits from
`accepts.files.max_count` and `config.upload`. It works for any tool that
accepts files and returns result files; the platform's literature renamer is
the first. A tool that asks for several different documents has no folder
pickers (`folderZone`): a folder does not say which file is which. The
pickers wait in the disclosure „Ganze Ordner verarbeiten“, so the options and
„Ausführen“ stay close to the files; it opens by itself when a folder is in
use, also one remembered from last time, and when the folders keep a run from
starting.

- **Where it lives.** `src-tauri/src/tool_folders.rs` (picking, listing,
  reading, the folders' relation, remembering), `src/features/tools/folders/`
  (the panel, the summary, the batch runner), `ToolFoldersBridge` in
  `src/platform/bridge.ts` (stand-in: `fakeToolFolders.ts`).
- **The web view never names a path.** `tool_folder_pick` shows the folder
  dialog and answers an opaque token plus the path to display; every later
  call (`tool_folder_list`, `tool_folder_read`, `tool_folder_relation`,
  `tool_folder_target`, `tool_folder_open`) names the token. A file is read
  by the relative path of a listing; `resolve_file` accepts only plain names
  (no `..`, drive or root), resolves links and refuses a result outside the
  folder.
- **Listing.** The top level only, or with „Unterordner einbeziehen“ up to 8
  levels; at most 5000 files. Only the tool's extensions; other files, hidden
  and temporary files (`.x`, `~$x`, `Thumbs.db`, `desktop.ini`, the hidden
  and system attributes) are counted, not listed. A link or junction is
  never followed and is reported as skipped, as is a folder below the eighth
  level, which the page and the summary name as not searched. The folder is
  listed again each time the page is opened.
- **Limits and parts.** A file over `config.upload.max_file_bytes` is left
  out by name. The rest is split into runs of at most
  `min(accepts.files.max_count, upload.max_files_per_run)` files, which
  together (with the form's text) also stay 1 MiB below
  `upload.max_request_bytes` and within `accepts.files.max_total_bytes`, and
  run one after the other. Files picked by hand and chat attachments have the
  same total, checked before anything is uploaded (`src/lib/uploadLimits.ts`). The batch is run in parts rather than refused because a
  run is an independent job and the tools that return one file per input
  lose nothing by being split; the cost is one history entry and one charge
  per part, so the page says so before it starts and the button reads „In n
  Teilen ausführen“. Several parts need an output folder (the results of the
  earlier parts have nowhere else to go). A part that fails stops the batch:
  the next would most likely fail the same way and be charged again; what was
  written stays, and so do the texts of the finished runs on the page; the
  files not sent are named.
- **Stopping.** „Stopp“ ends the batch after the current step. While a part's
  files are read, nothing of that part is sent; while its run goes, the run
  is canceled.
- **Leaving the page.** The batch goes on, and its summary is there when the
  person comes back. Signing out or quitting ends it: a run already sent
  finishes on the platform, later parts are not sent.
- **Writing.** For each result file the core makes a place in the output
  folder (`tool_folder_target`): the server's file name reduced to its last
  part with `files::sanitize_file_name` (no directories, reserved characters
  or device names; the extension only letters and digits), then the bytes
  through the save path's `save_write`, which never overwrites: a name that
  exists gets „ (2)“. The bytes are the server's, unchanged. The originals
  are only read, never moved or deleted.
- **No programs.** A result of a type that runs something when opened
  (`files::RUNNABLE_TYPES`: programs, installers, scripts, shortcuts) is
  refused with `file_type_refused`, here and in the save dialog's path: the
  file is named as not saved, the others are written. The server chooses
  the names, and no tool returns such a file.
- **Folders must differ.** The same folder (resolved on disk) is refused; an
  output inside the input is allowed with a warning.
- **Remembered per tool.** The last input and output folder are kept in the
  core's store under `toolfolders.<tool id>` (not reachable by the web view),
  offered again when the page opens if they still exist, wiped with the rest
  of the store on sign-out.
- **Without an output folder** a folder's files are sent as usual (one run,
  at most one part) and the result is saved by hand: see
  [Saving a files result](#saving-a-files-result). With an output folder
  but no input folder, the results of the added files are written there.

### Saving a files result

A tool like the literature renamer returns the person's own files under new
names (`RunResult.kind` `files`, bytes unchanged) and a report as `markdown`.
`kind` is an open set; the app treats a result as files only when
`kind` is `files` and `files` is not empty (`isFilesResult`), everything else
is text as before.

- **Per file.** The result lists each file by name with its own „Speichern“
  (`FilesResult`), through the same path as a picture (`useSaveResultFile`:
  the file's bytes are downloaded with the person's token, the save dialog
  offers only that file's type, the write never overwrites).
- **„Alle speichern …“** asks for a folder (the tool folders' output-folder
  picker, so the folder is remembered as the tool's output folder), then for
  each file makes a target (`tool_folder_target`) and writes it through
  `files.write`: same safe names, same refused types, same „ (2)“
  numbering, no new core command (`useSaveAllFiles`). A file that fails is
  named; the others are still written. The button needs the tool's id
  (`RunResultView`'s `toolId`).
- **The report** stays shown and is saved with „Als Datei speichern“ as
  Markdown, or as the Word or PDF file the server lists for it in
  `RunResult.documents`. The run's `files` are not renderings of the text and
  are never offered there; a platform without `documents` leaves Markdown.
- **Tool folders** with an output folder write as before; their result view
  has no files left to save (`combinedState`), so it shows the report alone.

### Dictation

Push-to-talk: hold a button, speak, let go, and the text is pasted at the
cursor in any app.

- **Recognition** runs on the PC with sherpa-onnx and Parakeet models, or on
  the platform as a normal run. Mode `Automatisch` stays local when the PC
  is fast enough. An optional cleanup run tidies the text on the platform.
- **A taken button.** When Windows refuses the shortcut because another
  program holds it, the settings say so instead of „Bereit“, and the next
  settings refresh tries it again. Only choosing such a button, or turning
  dictation on with it, is refused; every other setting is saved meanwhile.
- **Models** come only from the platform's catalog, are downloaded by the
  core (https only, sha256 checked before unpacking, no path escapes) and
  are shared by all accounts in `speech-models\<sha256>\`.
- **Privacy.** Recordings stay in memory; audio never reaches the web view,
  a log or the disk.
- **Paste** puts the text on the clipboard (excluded from clipboard
  history), sends Ctrl+V and restores the previous text. Line breaks at the
  end of the text are dropped: one there is an Enter, which sends a chat
  message or runs a console line. If the focused window changed meanwhile, or
  UI Automation says the focused element is a password field, it does not
  paste: the text stays on the clipboard and a toast says why.
- **A failed dictation** raises a toast with its reason (credits, connection,
  microphone, missing model, locked clipboard), in the same words as the
  settings.
- **The DLLs.** sherpa-onnx and ONNX Runtime ship as DLLs next to the exe;
  Windows' own, older `onnxruntime.dll` would load otherwise. `build.rs`
  checks them against pinned SHA-256 hashes (x64 only).
- **Elevated windows.** Right before the keystrokes `elevation.rs` compares
  the integrity level of the foreground window's process with the app's own
  (token read with `PROCESS_QUERY_LIMITED_INFORMATION`/`TOKEN_QUERY`, via
  the safe `winsafe` crate; nothing written, stored or sent). A higher level
  means UIPI would swallow the input, so nothing is sent: the text stays on
  the clipboard and a toast says why (`elevated`). When the process cannot
  be opened the answer is unknown and the paste is tried as before.
- Known limits: when the elevation cannot be read, an elevated window is
  noticed only when Windows reports the refused input (UIPI), and the person
  is then told (`blocked`); a non-text
  clipboard is not restored; the password check is a best effort (UI
  Automation answers within 300 ms or the field counts as ordinary).

### Text Editor

A scratch pad, local text files and files in the person's platform folders.
Its „KI-Hilfe“ is the platform's writing tool, run like any tool, so tasks
and prompts follow the platform without an app release.

The editor is the **one place that replaces a file**: only a file the person
opened or picked there (the web view gets an opaque handle, never a path),
only while it is unchanged on disk (`file_changed` otherwise), and only text
(md, txt; at most 5 MiB). A file is open once: opened again it shows its tab
with the changes made there, and „Speichern unter“ onto the file of another
tab is refused (`already_open`).

The open documents live in memory (`features/editor/session.tsx`), above the
sign-in: they outlive another view, the closed window and an expired sign-in.
They belong to one account, so signing out forgets them, and so does another
account that signs in. **What would end them asks first**
(`UnsavedGuard.tsx`): before signing out, another instance, an update and
„Beenden“ in the tray, one dialog names what is unsaved, the Notizblock
included, and offers to save it, to leave it or to stay. Loading the web view
anew (F5) asks with the browser's words. A shutdown of Windows is the
exception: Tauri does not pass its notice on, so the app ends unasked.

The core knows only whether something is unsaved (`quit.rs`). A web view that
does not answer cannot hold the app: „Beenden“ once more ends it.

### Meeting Recorder

Records the microphone and optionally the PC's sound, written to disk as it
arrives. Recordings are kept per instance and account under
`<instance>\meetings\<account>\` and, unlike the store, **survive
sign-out**; only the person deletes them (for good, not to the Recycle Bin), except the
audio, which the core deletes 30 days after the recording began (a sweep at
startup and every 24 hours, `retention.rs`; the transcript and analyses stay
and the recording keeps its length). The recorder and each recording's page
say so with the day (`AUDIO_KEPT_DAYS` mirrors `storage::KEEP_AUDIO`); once
the audio is gone the page says that and offers no export. Nib's transcript likewise drops messages
older than 30 days: the core prunes the stored transcript on the same schedule,
whether or not the Nib view is open. Transcription runs on the platform
or, with a dictation model installed, on this PC; either way the core
handles the audio, so it never enters the web view.

- **Capture.** cpal on WASAPI: the microphone as an input stream, the PC's
  sound as a loopback stream on an output device. Both are mixed to 16 kHz
  mono 16-bit WAV, whose header is fixed up every few seconds, so a crash
  loses seconds, not the recording; a recording found unfinished at start
  comes back as `interrupted`. Low disk stops it before the drive is full;
  the longest recording is 8 hours. A stream is rebuilt only for an error
  that ends it: WASAPI also reports glitches through cpal's error callback
  (`Xrun` for every data discontinuity, which loopback sends right after
  start; `DeviceChanged`; `RealtimeDenied`), and treating those as fatal
  would leave a source silent. A stop or pause writes what the recorder's
  200 ms cushion still held back. When the app stops a recording itself (low
  disk, the longest length, sign-out or a rejected sign-in), a toast says so.
  While a recording runs, the tray's tooltip says so (also „pausiert“) and its
  menu ends it, so a closed window does not hide a recording. Time the PC slept counts like a pause
  (`mixer::MAX_TICK_GAP`), so waking does not write hours of silence.
- **Transcription in parts.** `getMeetingRecorder` names
  the transcription tool, its fields and the largest part (bytes, seconds).
  The core cuts the audio into such parts and sends each as a normal run;
  finished parts are kept, so a failed or canceled transcription
  **resumes** where it stopped. The joined transcript can be edited. A new
  run over an existing transcript replaces it only once every part is done;
  if it fails or is canceled, the old text and its corrections stay.
- **On this PC.** When dictation's platform settings are there and a model
  is installed, the view offers „Auf diesem PC“ (the default) beside „Auf
  der Plattform“. The request then carries `local: true`; the core runs
  each part through dictation's engine worker (`Dictation::meeting_model`,
  the same model dictation uses; VAD chunks), uploads nothing and spends no
  credits. A part goes to the worker in slices of at most 30 s, so a
  dictation meanwhile waits for one slice, and a cancel too. The platform's part limits are used when known, so a
  transcription can switch places without starting over.
- **A part is charged once.** Each part is sent with an `Idempotency-Key`,
  kept through lost answers and broken streams, so another try leads back to
  the run the platform already started. Only a run that itself ended with a
  passing error is followed by a new one, with a new key.
- **Analyses** are the platform's text tools that `getMeetingRecorder`
  lists (minutes with a „Vorlage“, action items, summaries), run on the
  transcript from the view like any tool; each result is kept with the
  recording, and carries the AI line wherever it is read.
- The view (`features/meetings/`) is in the rail while
  `features.meeting_recorder` is on; with it off, `/meetings` still lists
  the saved recordings for export. The recorder is a view of its own
  (`/meetings?view=new`, „Neue Aufnahme“); while a recording runs, the list
  says so and leads back to it.
- A recording's page splits the work after recording into two steps (tabs):
  „Bearbeiten“ (transcribe, correct the transcript, run analyses) and
  „Ansehen und exportieren“ (`MeetingResults`: the kept analyses, the
  transcript and the whole meeting as one Markdown document). It opens on
  the second when the recording has analyses and nothing is in hand on the
  first. Both panels stay mounted while the other step is shown.
- **What is in hand outlives the view.** Unsaved transcript corrections, the
  chosen analysis tool and the analysis runs live in a provider in the shell
  (`features/meetings/session.tsx`), per recording: leaving for another
  recording or view loses no typing, and a run that finishes meanwhile is
  still kept with its recording. A draft whose saved transcript changed
  underneath (the platform's version, further parts) says so before it can
  replace it. Signing out or quitting drops drafts and runs.

#### Shared Meetings

The contract's meeting routes (`listMeetings`, `createMeeting`, `getMeeting`,
`updateMeeting`). The platform keeps meetings as `.meeting.json` files
(format `uniaikit.meeting`, version 1: a header, speakers, the transcript
as turns, the notes as Markdown) in the person's reserved folder
„Meetings“, made on the web or shared from here. **The audio is never
shared**; it stays on this PC.

- **Per recording, with a default.** Each recording has „Mit der
  Plattform teilen“; the recorder's switch is kept as
  `settings.meeting_share` (off by default) and goes to `meeting_start` as
  `share`. A shared recording is sent once it has a finished transcript,
  also one recovered after a crash.
- **The document lives next to the recording.** The core writes
  `recording.meeting.json` (`meetings/document.rs`) from the title, the
  transcript (one turn per paragraph) and the analyses (as notes), and
  keeps the platform's id, the revision of the last sync and a hash of the
  content then (`meeting.json` → `share`). Turns, speakers and timings
  set on the web are kept as long as the transcript text is unchanged.
- **The platform copy leads.** `features/meetings/sync.ts` runs whenever the
  recordings or the platform's list change (a transcript saved by hand
  counts, even at the same length): not there and never synced →
  create; same revision and changed here → `updateMeeting` on that
  revision; newer there and unchanged here → take it
  (`meeting_apply_document` replaces title, transcript and analyses);
  changed on both sides (also a `409 meeting_conflict`) → the person picks
  „Fassung der Plattform übernehmen“ or „Meine Fassung behalten“. Before
  that, the core compares the platform's copy with the recording by
  `content_hash` (`meeting_settle`): the same content under a newer
  revision (a write whose answer got lost) only records the revision. A meeting
  synced before and missing from the list is asked for directly, because
  the list may be older than the last sync; only a 404 unlinks the
  recording, which then stays here, not shared.
- **Meetings only on the platform** (recorded on the web, or shared from
  another PC) are listed under „Auf der Plattform“ and shown read-only,
  with who spoke and the notes; editing and naming speakers happen on the
  web („Im Browser öffnen“).
- Stopping sharing or deleting the recording leaves the platform's copy; the
  person deletes it there, and the delete dialog says so.
- **Search** (`features/meetings/search.ts`). The box above the list
  filters both lists by the same rule: every word must occur, case and the
  spelling of umlauts ignored. The platform searches its meetings
  (`listMeetings?q=`: title, speakers, transcript, notes) and says where
  each matched (`match`). A recording on this PC is searched here, in its
  title (or date) and transcript; the transcripts load only once a search
  runs and share the recording page's cache. A shared recording also
  matches through its platform copy. Each hit shows where it matched and
  an excerpt; when the platform's search fails, this PC's recordings are
  still searched and a warning says so.

### Flashcards

„Lernkarten“ (`features/flashcards/`, route `/karteikarten`, switch
`flashcards`) studies the person's decks online; decks are made, imported
and edited on the web.

- **The platform owns the schedule.** A session (`getFlashcardSession`) is
  the next batch with each rating's next interval; the app sends the
  person's own rating (`rateFlashcard`, 1–4, with an `Idempotency-Key`) and
  asks for the next batch when this one is done. Nothing is queued or kept
  offline: a rating that fails stays on screen with the server's reason.
- **A card on screen is rated once.** An attempt at a card keeps its key
  until the platform has answered it, so pressing again after a lost answer
  counts once. While a rating is on its way, and while the next batch loads
  or failed to, the keys rate nothing. An answer typed to the card is a
  [draft](#local-data) until the card is rated.
- **Counts follow each rating.** The rating's answer carries the deck's
  counts (`FlashcardRated.counts`); they replace the session's counts and
  the deck's in the list at once, without refetching the batch (that would
  reshuffle the card on screen). „Heute lernen“ moves its sum by the
  deck's change against the deck list's last counts.
- **Card text is untrusted.** Sides and the model's help (`assistFlashcard`)
  render through `MarkdownView`. A card's images (`side.media`) and sounds
  (`side.audio`, played with `<audio>`) load through the platform client as
  object URLs (`getFlashcardMedia`; CSP `img-src` and `media-src` allow
  `blob:`), never from an address in the Markdown.
- **„Vorlesen“** shows while the session's `speech` is true: the app sends
  the item's key and the side (`speakFlashcard`), never text, and plays the
  answer once the person asked for it; a refusal stays on screen with the
  server's reason.
- **Help that gives the answer away waits for the back.** Before „Antwort
  zeigen“ only checking a typed answer is offered.
- **„Heute lernen“** (`?today=1`, `getFlashcardToday`) is the same session
  over every deck the person studies; each item names its deck
  (`deck_id`), and its rating, help and images go to that deck's
  operations.
- A deck's `exam_date` (set on the web) shows in the list and the session;
  the session's `deck.forecast` (items coming due over the next days)
  shows once the batch is done.
- Space shows the answer and 1–4 rate it, except while a text field has
  focus.

### Courses

„Kurse“ (`features/courses/`, routes `/kurse`, `/kurse/<id>` and
`/kurse/<id>/<step>`, switch `courses`) takes the courses that reach the
person; they are made and edited on the web.

- **The platform decides everything but the look.** Which courses and steps
  are shown (`available`, `on_path`), when the course is complete
  (`completion`), every grade and every refusal. The app renders them and
  sends answers (`answerCourseBlock`) and the picks of a choice
  (`advanceCourse`, `picks`); it holds no answer key and no grading rule.
- **A step is a visit.** Fetching one is recorded on the platform, so
  `useCourseStep` reads it once per opening (no refetch on focus, dropped
  on close). `409 course_step_pending` (with `pending`, `failed`, `waiting`)
  marks the blocks that held „Weiter“ back.
- **An answer is a draft until it is handed in** (`useBlockAnswer`,
  [Local Data](#local-data)): what is typed or picked in a quiz or an essay
  is still there when the person comes back to the step. The verdict is read
  from the step's data, so an answer handed in just before leaving shows as
  being graded, then graded, and is not offered a second time. A block that
  rests keeps no draft; a reset or a retake removes the course's.
- **Block `data` is typed per kind** (`CourseBlock` is a `oneOf` of text,
  image, video, callout, quiz, choice, essay and flashcards, plus the open
  `CourseOtherBlock`; a quiz's `data` one per subtype plus
  `CourseQuizOtherData`; `answer` is a `CourseAnswer`). The schemas carry no
  `discriminator` keyword, and the fallbacks share the discriminating
  field's type, so `courseBlocks.ts` narrows on `kind` (`isBlockKind`) and
  `subtype` itself and the views read the generated types without casts. A
  kind or subtype the contract does not describe, and every block with
  `supported: false` except a flashcards block, opens the step in the
  browser (`web_url`); that fallback stays, because a later platform adds
  kinds. Only the verdict's extras (`CourseVerdict`) are still read
  defensively.
- **Decks.** `CourseView.decks` names the course's flashcard decks, each
  with its `title` and the `id` that is a `deck_id` of the flashcards
  operations (`deck_ids` is the same list of ids). The course page offers
  them and opens the deck in the flashcards view; a `flashcards` block with a
  `deck_key` does the same. The app never looks a title up in the person's
  own decks: a course deck need not be among them. Without a key (the person
  may not open the deck) or with the `flashcards` switch off, the step opens
  in the browser.
- **Versions.** The course page shows the run's `version`. While `switch` is
  set (a run in progress on an older version) it offers „Zu Version N
  wechseln“ with what carries over (`steps_kept`, `answers_kept`,
  `answers_open`, counted by the platform in advance) and calls
  `switchCourseVersion`; `409 course_nothing_to_switch` (the run changed
  elsewhere) reads the course again and says there is nothing to switch.
  With `newer_version` but no `switch` (a completed run) the page only names
  the newer version: „Erneut absolvieren“ (`retake`) starts on it.
- **Views.** `CourseView` says which views the person has: `learners_available`
  („Lernende“: the other learners' names and initials, nothing else, with
  `hidden` to leave the list; `getCourseLearners`,
  `setCourseLearnersVisibility`) and `learning_path_available` („Mein
  Lernweg“: the person's own steps and assessments, `getCourseLearningPath`).
  They show as tabs beside „Kurs“ only while open (`?ansicht=lernende|lernweg`
  in the route); a platform that predates the flags is read as having none.
  While `learners_notice_due` the course page tells the person once that
  others see their name (`answerCourseLearnersNotice`: „Verstanden“ or „Mich
  ausblenden“); opening the list ends it as well.
- **Reading a finished course again.** `reviewing` (course and step) marks a
  completed run read again: `resume_step` is the first step of the person's
  own way, the steps open, answers stay locked as stored (`picked` for a
  choice, `state` for the rest) and „Weiter“ walks on without recording
  anything.
- **Von vorn beginnen.** `may_reset` offers „Fortschritt zurücksetzen …“: the
  platform counts what goes and what stays (`getCourseReset`, including what
  happens to the final exam's attempts, which the author decides) and the app
  asks once more before `resetCourseProgress`. „Erneut absolvieren“ sits in
  the same place.
- **Partly right.** A quiz verdict with points but not `correct` reads
  „Teilweise richtig.“; for multiple choice `option_marks` say which picked
  options were right.
- **Untrusted text.** Prompts, feedback and explanations render through
  `MarkdownView`; a cloze text outside its gaps and an ordering's entries
  are plain text. A block that lets the model read shows its `notice` lines
  above the field, before anything is sent.
- **Files** (`media_url`, `cover_url`) load through the platform client as
  object URLs (`getCourseMedia`, the id taken off the URL); a video loads
  when the person asks, because the whole file comes through the client. A
  video from another site opens in the browser. A video's `caption_tracks`
  (WebVTT) load the same way and become `<track kind="captions">`; a track
  with no language is labelled `de`, as the web player does.
- **Keyboard and screen reader.** The step's title takes the focus when a
  step opens; a verdict lands in a live region; an ordering moves with
  arrow buttons that keep the focus on the moved entry.
- The course's results (`getCourseResults`) show on request while
  `results_page` is true; the certificate and badge open in the browser.

### Nib on the Desktop

An optional transparent window with Nib (`nib_pet.rs`, `nib-pet.html`),
off by default (`settings.nib_pet`), shown while the platform offers Nib.
A toy: it decides nothing and reaches the platform not at all.

- **Menu.** A click (or Enter) opens Nib's menu: the chat and Nib's timer.
  A double click still opens the chat.
- **By keyboard.** The window has no taskbar entry, so while it is open the
  tray menu (Win+B) has „Zu Nib wechseln“: it focuses the window, with the
  keyboard on Nib. Enter opens the menu with the timer, Escape closes a
  speech bubble. No other window gets Nib's commands for this.
- **Speech bubble.** The core decides what Nib says (`nib_pet::say`): a
  kind (`timer_done`, `timer_running`, `reminder`, an open set), an
  optional short text and an optional action. The event
  `nib-pet://bubble` carries only `{id, kind}`; the window reads the
  bubble with `nib_pet_bubble`, because events are not isolated between
  windows and a reminder's title is personal. The action's route stays in
  the core (`nib_pet_bubble_act`), as with `nib_pet_open`. A bubble that
  waits for the person (`sticky`: a timer's end, an appointment at its
  start) is not replaced: what comes meanwhile is a toast (a passing
  remark about a started timer is dropped). With the app's notifications
  off, a newer one that waits takes its place instead. Passing ones go
  after 8 seconds. While a bubble or the menu shows, the core grows the window
  (`nib_pet_expand`) inside the work area and keeps Nib on its spot. The
  window never takes the focus by itself.
- **Nib's timer** (`nib_timer.rs`): 1–240 minutes, local to this PC, apart
  from the Lerneinheit timer but anchored the same way (monotonic and
  wall clock). Kept as `timer.nib` (a core namespace), so it survives a
  restart; an end that passed while the app was closed is announced at
  the next start. At 0 Nib says „Die Zeit ist um!“ until the person closes
  the bubble; with the window closed, a toast says it instead.
- **Appointment reminders** (`reminders.rs`) use the same bubble. The
  poller's `CalendarTarget` reads `GET /api/v1/calendar/upcoming/?hours=6`
  every 5 minutes, only while `features.calendar_reminders` is on and the
  person turned on `settings.nib_pet_reminders` (one switch for this and
  the two reminders below, offered in Einstellungen, with or without Nib, while any of
  `calendar_reminders`, `flashcards` or `courses` is on; the lead time only
  with `calendar_reminders`). A `pending` answer is asked again once with `refresh_calendar=true`, and not again until an answer is
  complete; `403` and the switch going off drop the schedule. Each
  appointment gets two bubbles: at the lead time
  (`settings.nib_pet_reminder_minutes`: 5, 10, 15 or 30, default 10) and
  at its start (sticky). A moment that passed more than a minute ago is
  skipped (the app was closed), except the start while the appointment
  runs. **All-day appointments are skipped.** Each id and moment fires
  once: the fired set is kept as `reminders.fired` (a core namespace),
  pruned after the appointment's end, wiped with the store on sign-out.
  With Nib's window closed, a toast says it; of reminders due at the same
  moment Nib says one (a start first) and the others are toasts. Titles reach the window only
  through `nib_pet_bubble`. The app has no calendar page, so a reminder has
  no action. The scheduler reads the wall clock at least every minute, so a
  PC that wakes from sleep catches up within a minute; the next read of
  the appointments follows the poller's interval (there is no resume hook).
- **Flashcard reminder** (`flashcard_reminder.rs`): the poller's
  `FlashcardTarget` reads `GET /api/v1/flashcards/today/` every 30 minutes,
  only while `features.flashcards` is on and `settings.nib_pet_reminders`
  is on. When `counts.due` is above 0 and the last reminder is at least 20
  hours old, a toast says „N Karten fällig. Jetzt lernen.“ and a click opens
  „Heute lernen“ (`/karteikarten?today=1`); the time is kept as
  `reminders.flashcards_last` (a core namespace). The calendar's flashcard
  and course sources are all-day records `calendar/upcoming` leaves out,
  so the reminders read their own routes.
- **Course-deadline reminder** (`course_deadline_reminder.rs`): the poller's
  `CourseDeadlineTarget` reads `GET /api/v1/courses/deadlines/?days=1`
  (`listCourseDeadlines`: the person's own deadlines, with `days_left`
  counted by the platform in its local days) every 30 minutes, only while
  `features.courses` is on and `settings.nib_pet_reminders` is on, so it
  shares the reminders switch. A deadline that is tomorrow and one that
  is today each toast once („Kursfrist morgen: Statistik I“, at most three
  per poll); a click opens `/kurse/<id>`. What was told is kept as
  `reminders.course_deadlines` (`<course>|<date>|<days_left>`, core
  namespace, pruned to what the platform still lists).

### Nibdive

Nibdive is the screen agent (code: `screen_agent/`, `desktopAgent`); it is
not Nib, the assistant on the desktop ([Nib on the Desktop](#nib-on-the-desktop),
store namespace `nib`), and copy keeps the two apart. The name is a product
name without an article („Nibdive arbeitet …“).
Whether it finishes real tasks, and how fast, is measured by hand with
the [Nibdive benchmark](nibdive-benchmark.md).

A floating pill (`agent-pill.html`, `screen_agent/pill.rs`) lets a vision
model operate the PC through screenshots, mouse and keyboard, or only point
at things („Zeigen“). Off by default: the platform's switch
`features.computer_use` and the person's `settings.desktop_agent` must both
be on; the pill's shortcut is then registered. The **loop runs on the
platform** (`startDesktopAgentTurn`, run kind `desktop_agent_turn`); the PC
executes each `screen_act` batch and answers with a frame only when the
screen changed (`useDesktopAgentTurn`, `screen_execute`).

- **Frames never reach the web view.** The core captures, downsizes,
  encodes and posts the frame itself and tells the UI `{ok, code}` only.
  Frames live in memory and in the provider request; nothing is stored.
- **Administrator windows.** Windows drops input from this app into a
  window with a higher integrity level (UIPI) without an error. Before a
  click, drag or wheel step the core reads that level for the window under
  the target pixel, before typing or keys for the foreground window
  (`screen_agent/input.rs`, via the shared `elevation.rs` that dictation
  uses). A higher level ends the step with `elevated_window` and sends
  nothing; an unreadable level never blocks.
- **Under the pill.** The pill is excluded from capture, so the model may
  aim at what it covers. When a click, move, drag or wheel step points at
  the pill (or within the aiming radius of it), the core makes the pill
  click-through for that step only, so the input reaches the window beneath
  and Stopp stays in place for the person (`pill::reaching_under`). When
  the pill cannot be made click-through, the step sends nothing.
- **Aimed clicks.** On a high-resolution monitor the model sees the screen
  scaled down (a 4K monitor at a third), so a small target such as a
  taskbar button is a few frame pixels wide. A click carries its `label`
  (the target's name, contract `screen_act`); `screen_agent/aim.rs` asks
  UI Automation for the elements within 24 frame pixels and clicks the
  middle of the one whose name carries the label, only when exactly one
  does and it is in the same top-level window as the point. Otherwise the
  point stays. Names are compared in memory and never logged or sent.
- **Named controls.** With every new frame the core reads the named
  controls of the window in front and of the taskbar through UI
  Automation (`screen_agent/controls.rs`: buttons, menu and list items,
  tabs, fields, links …; name, kind and rectangle only, never a field's
  value, nothing of a password field) and sends them along as the
  result's `elements` in frame pixels, at most 80. The platform gives them
  to the model, which then clicks a control's middle instead of estimating
  it. They leave the PC only with the frame that shows them, never while a
  sensitive window is in front. The lookup runs on its own thread and is
  given up after 400 ms (a huge web page sends no list); on this PC it took
  about 0.15 to 0.5 s with VS Code in front, more the first time a Chromium
  app is asked.
- **Timing.** Every `screen_act` result carries `timing`
  (`capture_ms`, `act_ms`, `settle_ms`): how long the call took on the PC,
  no content. The platform adds it up into one `timing` run event at the
  end of a turn (numbers only: total time, waiting for the person, steps,
  fast-model steps, per-step model, PC and transfer). The pill words and
  lays them out in its Details (`TurnDetails.tsx`): the outcome, a „Dauer“
  table and the numbered step log, where a line repeated in a row is one
  row with its count („Klickt auf „Neue Folie“ (7×)“, `stepLog.ts`).
- **Optimized dev builds.** `src-tauri/Cargo.toml` optimizes dev builds
  (the app crate at opt-level 1, dependencies at 2). Unoptimized, capture,
  change fingerprint and JPEG encoding took about 3.8 s of PC time per step
  on a 4K screen, which hid the real cost (about 0.25 s, as in release) and
  made `npm run app:dev` look far slower than the installed app.
- **Long tasks.** A turn may run for well over a hundred steps and about
  half an hour (the platform's limits, e.g. building a slide deck in
  PowerPoint or browsing a site). The client sets no step maximum and no
  turn timeout: the pill shows „Schritt 37“, the stream reader resumes the
  server's ~120 s connections, and what the pill keeps is bounded (the last
  five `say` texts, ten history entries, at most `MAX_ACTIVITY` activity
  lines in `runState.ts`). Each `screen_act` result also names the
  foreground program after the batch settled (`app`, the executable's
  lower-case file name such as `powerpnt.exe`, matching
  `^[a-z0-9._+-]{1,64}$`; left out when unknown), so the platform knows
  where a long task is; never a path or a window title.
- **The pill is not focusable while the agent works** (only the task field
  and the finished states are), so a click on its buttons never takes the
  focus from the app being operated, and it is excluded from capture
  (`content_protected`), so the model does not see it. A confirmation can
  therefore be answered from the keyboard through two shortcuts that exist
  only while it is pending: Ctrl+Alt+Y (Ja) and Ctrl+Alt+N (Nein); they are
  shown on the buttons and announced assertively. The core records the
  pressed answer; its event `agent-pill:confirm-key` carries nothing, and
  the pill pulls the answer with `agent_pill_confirm_key` (only the pill
  may), so a window that emits the event approves nothing. Answering is
  no takeover: a confirmed batch starts only once no key or button is
  down and the cursor has rested for 300 ms (at most 4 s, else
  `user_took_over`; `guard::HandsRest`). When the turn
  ends, the pill takes the focus and moves it to the outcome's first
  control, so Details, Neue Aufgabe, Schließen and the step log are
  reachable by keyboard. The window's width and least height follow the
  state; its height grows to the content the pill measures and reports
  with `agent_pill_set_state` (at most 360 px, 480 px for a confirmation;
  the details keep their size and scroll). A confirmation shows the whole
  question, since the yes covers every action it names: a longer one scrolls
  (by wheel; the pill takes no focus) above its buttons.
- **The focus goes back.** The task field takes the keyboard focus, and
  becoming not focusable does not give it away. The core remembers the window
  the person was in before they started (it keeps looking while the pill
  waits for a task) and puts it in front again
  when a task starts while the pill still holds it, so the first screenshot,
  the named controls and the first keys belong to the person's app.
- **Speaking the task** (`screen_agent/voice.rs`). The pill's microphone
  button listens; opening the pill does too when the person switched on
  „Nach dem Öffnen zuhören“ (`settings.desktop_agent_voice`, **off** by
  default, so the microphone never opens unasked). It listens with
  dictation's microphone (Settings → Dictation, else the Windows default),
  and the listening row names it (`agent_pill_microphone`, the device's
  name only). Speech is measured against the room, not a fixed loudness
  (microphones differ by 20 dB and more): 9 dB above the quietest level so
  far, which rises slowly in a louder room. Speech followed by
  1.2 s of quiet ends it, no speech in 8 s gives up, 30 s at most. The
  audio is recognized **on this PC** with the dictation model
  (`Dictation::meeting_model`); without one the pill says how to get one
  and the person types. Nothing leaves the PC before the task starts; the
  words reach only the pill, as the answer of `agent_pill_listen` (the
  meter comes as `agent-pill:voice-level`, a number). While it listens a
  row with a meter and an „Abbrechen“ button says so (and the live
  region); Esc, typing or hiding the pill cancels it too. The task row has
  a close button (Esc does the same). Audio and text never reach a log or the disk.
- **Starting.** The shortcut, or „Nibdive starten“ in the Nib view
  (`agent_pill_open`, main window only, shown while the platform offers
  the agent; it opens the pill whether or not the shortcut is switched on).
- **Ink** (`agent-ink.html`): the agent's points, frames, arrows and notes
  are drawn in a full-monitor window that is transparent, click-through,
  not focusable, excluded from capture and `aria-hidden`. The core keeps
  the marks and emits payload-less events; the ink window **pulls** them
  (`agent_ink_get`, the only command its capability grants), because Tauri
  events are not isolated between windows. Every text is model output and
  is drawn as plain text; screen readers get it through the pill's live
  region (`agent_pill_messages`). While a confirmation is pending the pill
  asks the core to mark where the call would act (`agent_ink_preview`:
  numbered red crosshairs), so the person sees the real targets, not only
  the model's `confirm_label`.
- **Guards in the core** (`screen_agent/guard.rs`, `actions.rs`): a deny
  list of windows (password managers and the like: nothing is captured), a
  takeover check (the person moves the mouse or types: the turn stops; a
  key or button that reads as down right after the agent's own action
  counts only if it stays down for `RELEASE_GRACE`, 250 ms, since Windows
  applies injected input asynchronously),
  strict argument limits, no typed line breaks or control characters, and in
  `show` mode only ink, `say` and `wait` run (the server enforces it too).
  A chat never runs a `screen_act`: the chat view answers one `unknown_tool`.
- **Stopping:** Stopp in the pill, while Nibdive works and while it asks
  (`screen_stop` and `cancelRun`; Nein declines only that step), Esc twice
  anywhere, and a takeover. The core listens for Escape for as long as a
  task runs (while the model thinks, while a question is open and while it
  acts); two presses stop the agent and tell the pill (`agent-pill:stop`, no
  payload), which ends the turn; hiding the pill ends it the same way. A stop
  holds until the next task starts and
  ends a wait step at once. Each way releases held keys and removes the ink.
  A successful outcome fades after about 8 s unless the
  pointer is on it or it has the focus, then the ink goes and the pill
  hides; a failed one stays until it is closed.
- **First use:** a notice (AI Act and privacy: a language model drives it,
  it sees the screen while it works, the images go to the language model the
  institution approved, through the instance's host, and are not stored; it
  names that model and its provider from `getMe`'s `computer_use_model`, and
  the host alone when the platform sends none) shows once
  (`ui.desktop_agent_notice_seen`); the
  settings keep a line that a language model drives Nibdive. The pill has
  no store access: it reads and sets only this flag
  (`agent_pill_notice_seen`, `agent_pill_mark_notice_seen`).

### Start with Windows

„Mit Windows starten“ (Einstellungen → Autostart, `src-tauri/src/autostart.rs`)
is off until the person turns it on. Then reminders, the quick bar's shortcut
and dictation are there without opening the app.

- **Windows keeps the setting,** not the store: it is one value under the
  current user's `Run` key, so it belongs to the Windows account and a
  sign-out leaves it. What the person switches off in Windows' own settings
  shows as off in the app, and turning it on in the app undoes that.
- **The start is hidden.** Windows starts the app with `--hidden`. The main
  window is created hidden (`visible: false`), and `lib.rs` shows it at every
  other start, also at the restart after an update or a new instance.
- **The uninstaller removes the value.** Tauri's NSIS template deletes the one
  named like the product; a test keeps the two names the same.

### Updates

The app updates itself from the GitHub releases of this repository with
`tauri-plugin-updater` (`src-tauri/src/updater.rs`, Einstellungen →
Updates). The rules, and why:

- **The core does it all.** It reads `latest.json`
  (`plugins.updater.endpoints`), checks the installer's minisign signature
  against `plugins.updater.pubkey` and runs the NSIS installer in passive
  mode, which restarts the app. The web view only calls `update_check`,
  `update_download` and `update_install` and gets no `updater:*`
  permission, as with every other plugin.
- **Signed or refused.** Only an installer signed with the release key
  installs; the key lives outside the repository (docs/releasing.md).
  Losing it means installed apps can no longer be updated.
- **Locked builds never update from here.** The public installer is not
  locked, so it would drop an institution's `UNIAIKIT_PLATFORM_URL`.
  `updater::enabled()` is off in a locked build; the settings say the
  institution distributes it.
- **Independent of instance and sign-in.** The check runs 30 s after start
  and every 12 hours, not as a `PollTarget` (the poller stops while nobody
  is signed in). Each new version raises one toast that leads to the
  settings. Events (`update://available`, `update://progress`) carry only
  a version number or byte counts.
- **Newer by version, then by date.** A release is newer when its version
  is higher, or when it has the same version and a later `pub_date` than
  the running build's own release, so a version published again
  (`release:publish --replace`) still reaches the apps on it.
  `scripts/release.mjs` bakes the instant it writes as `pub_date` into the
  build (`UNIAIKIT_RELEASE_DATE`), so a build never takes its own release
  for newer. A build without it (development) only takes higher versions.
- **A clean exit.** The installer ends the app, so it runs only after the
  download and the question about [unsaved text](#text-editor), which
  covers what was typed in the meantime; until then the verified installer
  waits in memory. On Windows the updater ends the process with `exit(0)`,
  past `RunEvent::Exit`; `on_before_exit` closes a running meeting
  recording first, as „Beenden“ does.
- The release notes are plain text in the app, never Markdown.

### Usage Reports

Pseudonymous usage reports are opt-in (`src/features/telemetry/`). The app
asks once after sign-in, and only while the platform collects them
(`ClientConfig.features.telemetry`); nothing is sent before the person
agrees, and „Einstellungen → Nutzungsdaten“ changes the answer.

- Agreeing draws a random installation id (`crypto.randomUUID`), kept in
  the local store (`settings.telemetry_id`) beside the answer
  (`settings.telemetry`). The store is wiped on sign-out and instance
  switch, so the next sign-in asks again with a new id: reports cannot be
  linked across sign-ins, and an id never crosses instances.
- While agreed, the app sends `reportTelemetry` on start and then once a
  day (`settings.telemetry_last_sent`, checked hourly): the id, the
  interface language and whether the build is locked. The platform takes
  the version and Windows version from `X-UniAiKit-Client`; nothing else
  is sent, never the person, files or content.
- Withdrawing stores the answer first, then asks the platform to delete
  the report (`deleteTelemetry`, best effort) and forgets the id.
- Every answer is also kept as a consent record (`settings.telemetry_consent`:
  agreed, declined or withdrawn, the time and `CONSENT_TEXT_VERSION`, the
  version of the consent text; a test ties the version to the text), shown
  under „Einstellungen → Nutzungsdaten“ and wiped with the store.
- The platform counts what it receives under „Desktop-App → Nutzung“.

### Look and Feel

The rules (what the app should look like and how it should behave) are the
family's, in the meta repo's `design/` (`experience/`, `visual-design/`,
`language-design/`; `implementations.md` maps them onto this app). This
section is how the app implements them.

The app should feel like the web app but behave like Windows: Fluent UI v9
controls (keyboard, focus, Narrator) dressed in the web app's colors, fonts
and shapes (`app/theme.ts`, copied by hand from the platform's
`tokens.css`). `npm run tokens:sync` takes the platform's committed
`tokens.css` into `contract/tokens.css`, and `app/tokens.test.ts` fails when
the theme's surfaces, text, edges, shadows or text selection no longer match
it; the copy is never loaded by the app. Windows picks one of three themes (`useThemeMode`): light,
dark, or high contrast under a Windows contrast theme, which is the
platform's black, white and yellow with square corners and no shadows. The
primary color is the instance's (`ClientConfig.theme.primary`); the app
adjusts its shade where it misses contrast, and high contrast ignores it.
The light theme is warm paper: a parchment page under cream cards. Shadows
are two warm layers, a contact shadow and a faint ambient one.

- **One accent per view** (`appearance="primary"`): the view's main action.
  What stands on every card or row is secondary: a deck's „Lernen“, a
  course's „Fortsetzen“, a step's answers beside „Weiter“. In the
  Lernbegleitung the accent goes to what comes first: the end of a
  Lerneinheit, a due check-in, the first message, then „Jetzt dran“.
- **Atmosphere** (`app/atmosphere.ts`): a fine paper grain on the page and
  on every surface, a dot grid and a soft glow in the primary, none in high
  contrast. The theme root sets the grain per mode as two custom
  properties; a surface reads `SURFACE_GRAIN`.
- **Motion** (`app/motion.ts`): the platform's motion tokens and shared
  classes (enter, fade, press, lift, draw, a stagger of at most six). A
  view arrives with `enter` when the top-level route changes. Components
  compose these classes instead of writing keyframes; under reduced motion
  a movement keeps its fade and loses its travel.
- **Size and zoom.** The window itself never scrolls, only the rail's groups
  and the view do: „Einstellungen“ stays in view down to the smallest window
  (640 × 480), and so does a chat's send row as long as the messages above it
  keep their minimum height. Below 900 px the rail shows icons only and names
  them in tooltips. The main window and the quick bar zoom with Ctrl and plus,
  minus or the mouse wheel, so a view has to work at 320 × 240 px (the
  smallest window at 200 %). The other small windows do not zoom: the core
  computes their size.
- **Marked rows** (`components/rowMark.ts`): the picked tool in the quick bar
  and the open recording have a bar at their start. Windows' contrast themes
  drop backgrounds and shadows, so there the row gets an outline.
- **Empty states** (`components/EmptyState.tsx`): a sketch that draws
  itself once, a title in the italic display serif and one sentence.
  The sketches (`components/Sketch.tsx`) are read from their SVG files at
  build time; no markup is injected.

The fonts, the grain, the dot grid and the sketches are byte-identical
copies of the meta repo's `assets/` (`fonts/`, `graphics/grain/`,
`graphics/dot-grid.svg`, `graphics/sketches/`), bundled under
`src/assets/`, so nothing loads from the network.

## Security Notes

- The refresh token never enters the web view. Access tokens are short-lived
  and kept in memory only.
- Refresh is single-flight in both layers: the server has no grace period,
  so two refreshes with one token would revoke the device.
- All platform HTTP goes through the core's HTTP permission, scoped to the
  one instance, redirects included (`plugins.http.scopeRedirects`). The CSP
  forbids remote scripts and frames.
- Every program on the PC can reach the sign-in's loopback port. Only a
  redirect with this sign-in's `state` ends the wait; anything else gets a
  404 or is dropped, and none of it holds up the redirect.
- Model output is untrusted: rendered without raw HTML or remote images;
  links open only for http(s)/mailto, through the core. A link shows where it
  leads before it is opened, because opening it sends the whole address,
  which the model wrote, and the web view has no status bar: the host follows
  a text that is not the address itself, the tooltip shows all of it.
- The app reads only files the person picks or drops, and writes only where
  the person pointed in a save dialog (a one-time token, never a path from
  the web view). The text editor is the one exception, described above.
  [Tool folders](#tool-folders) widen this to the files of one folder the
  person picked and to writing into one folder the person picked, still by
  token only; a result's file name from the server is reduced to a plain
  name before it is joined onto that folder, and a type that runs something
  when opened is never saved.
- Local folders: the core checks every `folder_execute` request itself
  (plain run and call ids, a known tool, the contract's argument shapes,
  every path inside the grant) before anything runs. No name is created with
  a bidi override or isolate, which would show one file type as another;
  files already named so stay reachable. A delete or a write
  onto an existing file always waits for the person's yes in a dialog the
  core shows, in every folder mode, also `Automatisch` (owner decision on
  BUG-0351): the web view could be wrong or misled, and it cannot answer
  that dialog. So do something new that would run by itself and a new
  program (the next points). Without a yes the call is answered `not_confirmed`. A yes covers
  only what it was asked about: a write refuses to replace a file that
  appeared after the check.
- What would run by itself once it is in place (`folders/tools/autorun.rs`):
  everything in `.git` (hooks, and a `config` that can name programs),
  `tasks.json` in `.vscode`, a profile or a module in a PowerShell folder,
  `.Rprofile` and MATLAB's `startup.m`, and the types whose ending Explorer never shows (shortcuts such as `.lnk`
  and `.url`, `.pif` programs), which read as the document they are named
  after. The names of the place decide, resolved on disk, so a folder that
  takes such a name counts too, whatever it holds. A script anywhere else is
  written without a question: it runs only when somebody starts it.
- A new program (`.exe`, `.msi`, `.dll` and the like, `PROGRAM_ENDINGS` in the
  same file) waits for the same yes, because nobody can read what it does.
  Moving or copying a file that is a program already does not ask.
- A folder counts in the chat it was chosen for and nowhere else: a new chat
  starts without folders and in „Nachfragen“, and a turn's call on any other
  granted folder is answered `grant_missing` before it reaches the core
  (`features/chats/chats.ts`). The core itself knows the grants, not which
  chat uses them. The choice stays with the chat in memory, and its turn goes
  on when the person opens another view; signing out ends both.
  „Zugriff entziehen“ in the folder menu takes the grant itself back, for
  every chat: the core forgets it and refuses later calls.
- A grants file that cannot be parsed is never overwritten: it is moved to
  `<account>.json.damaged` (then `.damaged-2`, …) and the folders are empty.
  The core remembers it, and the KI-Chat tells the person once, through
  `folder_grants_reset`, that folders must be granted again.
- Nibdive „Ohne Rückfrage“: the pill's switch (applies to „Machen“, off
  again when the pill closes) sends `confirmations: "risky"` with the turn;
  the platform then asks only before the big risks it keeps
  (`policy.BIG_RISKS`). The app chooses, never decides what counts as a big
  risk. The core's backstop is unchanged: a batch with a risky key combo
  still needs `confirmed: true`, and the takeover, Esc Esc and
  sensitive-window stops apply as in every turn.
- Nibdive (`screen_act`): the platform's confirmation gate is
  authoritative. The core trusts the pill's `confirmed` only as far as it
  must: a batch with a risky key combo (`keys::risky`, mirroring the
  platform's list: Delete, Ctrl/Alt+F4, Ctrl+W/Q/D, Ctrl+Esc, Enter with
  Ctrl or Alt, Alt with anything but Tab and the arrows) runs only with
  `confirmed: true`, else `not_confirmed`; letters and digits need Ctrl or
  Alt (text goes through `type`). Otherwise this check only guards against
  a buggy pill, not a compromised one. Longer term the core should fetch
  the pending call's arguments and confirmation from the platform instead
  of taking them from the web view. A confirmed batch also runs only while
  the window that was in front at the last answer still is (handle and
  process): the person may have switched windows before saying yes. Else,
  or when it is unknown, nothing runs and the answer is `app_changed`. The
  sensitive-window check runs before
  the batch, between actions and on the settled frame before it is encoded.
  When the platform relaxes its confirmation inside a document editor, it
  names that program in the call (`expect_app`); the core checks the
  foreground program at the batch's start and before every `key` and
  `type` up to the first click and before every `drag` (in a drawing app the
  platform lets a drag pass after a click, which must not land in a program
  that click brought to the front), and on a mismatch (or an unknown
  foreground) runs nothing more and answers `app_changed` (the turn goes
  on: the platform looks again). A web pane inside the program (a task-pane
  add-in, the Copilot pane) is told apart from the document through UI
  Automation (`screen_agent/pane.rs`, crate `uiautomation`, Windows only):
  the focused element's parents up to the top-level window are read, and
  when web content (a Chromium or WebView2 render widget, `Internet
  Explorer_Server`) sits inside a window that is not itself web, the
  foreground program counts as `web-pane` for `expect_app` and for the
  result's `app`, like any non-editor program. A browser or an Electron
  editor is its own program, not a pane. The lookup is a best effort on its
  own thread with a 300 ms limit; when it fails, times out or is too deep,
  the plain foreground program is used, so the old behavior is the
  fallback. Residual risk: a pane the lookup cannot see (UI Automation
  refused, a program that exposes nothing, a lookup that timed out) still
  counts as the editor, and a dialog of the editor's own process is not
  told apart from the document. Reading the focus makes Chromium switch on
  its accessibility tree in that pane.
- Dictation and meeting audio never reach the web view or a log.
- Updates install only when signed with the release key; locked builds
  never take the public installer ([Updates](#updates)).
