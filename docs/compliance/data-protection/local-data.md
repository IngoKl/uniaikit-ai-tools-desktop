# Local Data

Audience: Operators and compliance officers
Status: Deep dive
Primary source files: `src-tauri/src/store.rs`, `src-tauri/src/retention.rs`, `src-tauri/src/folders/mod.rs`, `src-tauri/src/meetings/storage.rs`, `src-tauri/src/dictation/models.rs`, `src-tauri/src/instance.rs`, `src-tauri/src/auth/store.rs`, `src-tauri/src/lib.rs`, `src-tauri/src/webview_profile.rs`, `src-tauri/tauri.conf.json`, `docs/architecture.md`
Last verified: 2026-12-23

Deep dive for [GDPR](../frameworks/gdpr.md).

Everything the app writes on the PC, where, and what deletes it. Design:
[architecture: Local Data](../../architecture.md#local-data). The web view
persists nothing itself; every file below is written by the Rust core. Folder
names use `<instance key>` (the first 8 bytes of a SHA-256 of the instance
address, in hex) and `<account key>` (a hash of the user id), so no name,
address or e-mail becomes a folder name.

## Where It Lives

| Place                                                                              | Holds                                                                                                                                                                                                                                                                                                                                             | Personal data                                                                  | Wiped on sign-out               |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ------------------------------- |
| `%APPDATA%\de.uniaikit.desktop\instance.json`                                      | The chosen instance address                                                                                                                                                                                                                                                                                                                       | No                                                                             | No; replaced on instance switch |
| `%LOCALAPPDATA%\de.uniaikit.desktop\<instance key>\store\<account key>\<key>.json` | The store: settings, Nib's transcript, timer state, reminders already given (appointments, flashcards, course deadlines with course ids and dates), the last seen inbox message id, dictation settings, the usage-report answer, id and consent record, the Nibdive notice flag, the last input and output folder path per tool (`toolfolders.*`) | Yes: Nib's transcript holds what the person wrote to Nib and what Nib answered | Yes                             |
| `...\<instance key>\grants\<account key>.json`                                     | The folders this account granted to the KI-Chat, with their paths                                                                                                                                                                                                                                                                                 | Paths can name the person                                                      | No                              |
| `...\<instance key>\versions\`                                                     | The previous content of files a chat replaced in a granted folder                                                                                                                                                                                                                                                                                 | Yes: file content                                                              | No; swept after 30 days         |
| `...\<instance key>\meetings\<account key>\`                                       | Meeting recordings, transcripts and analyses; the audio is deleted after 30 days, the rest stays until the person deletes the recording                                                                                                                                                                                                           | Yes: voices, what was said                                                     | No                              |
| `...\speech-models\<sha256>\`                                                      | Downloaded dictation models, shared by all accounts and instances                                                                                                                                                                                                                                                                                 | No                                                                             | No                              |
| Windows Credential Manager, „UniAiKit Desktop“                                     | The refresh token, one entry per instance                                                                                                                                                                                                                                                                                                         | A credential                                                                   | Yes (deleted)                   |
| The window state                                                                   | Size and position of the main window (`tauri-plugin-window-state`)                                                                                                                                                                                                                                                                                | No                                                                             | No                              |
| `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`, value `UniAiKit`             | The app's path, so that Windows starts it; there only while „Mit Windows starten“ is on (`src-tauri/src/autostart.rs`)                                                                                                                                                                                                                            | The path can name the person                                                   | No                              |

The store's keys are `namespace.name`; the web view may use only `settings.*`,
`nib.*` and `ui.*`, the rest belongs to the core. Writes are atomic and capped
(4 MiB per value, 32 MiB and 512 keys per account). Tokens, file contents from
local folders and anything the platform already keeps (messages, runs, chats)
are never stored here. Nib's transcript is the one store value that holds
conversation text; its messages are dropped after 30 days (the core prunes the stored
transcript every 24 hours, and the app prunes it when the Nib view opens and
with every change; `src-tauri/src/retention.rs`, `src/features/nib/nib.ts`) and
the size cap applies as well. An answer that arrives while another view is open
is kept too (`src/features/nib/session.tsx`).

The store also keeps what the person typed or picked and has not handed in yet
(`ui.drafts`, `src/app/drafts.tsx`): the answers to a course's essay and
questions, the answer to a flashcard, the key points of a finished Lerneinheit.
Handing in removes such a draft from the PC, and so does discarding the
Lerneinheit or starting the course again. The others stay until sign-out; they
have no age limit.

## What Is Only in Memory

Frames and the control names Nibdive sends, dictation and Nibdive-voice audio,
the text Nibdive types, the access token, Nibdive's task history and the
clipboard's previous text during a paste. Nib's desktop window also reads how
long the cursor has been still, in memory, to animate Nib; it is not sent or
kept. None of it is written to disk or to a log.

The text editor's open documents live in memory only, until the person saves
them as files. Signing out and ending the app forget them. When the platform
ends the sign-in, they stay for the account they belong to, so nothing typed
is lost; another account that signs in never sees them
(`src/features/editor/session.tsx`).

## Logs

The core uses the `log` crate for operator-facing diagnostics, but no logging
backend is installed: there is no log plugin, file appender or console writer,
so those lines go nowhere in an installed app. The app writes no log file and
no crash dump of its own, and sends none. Output in a developer build
(`npm run app:dev`) is the exception. The code's rule is that audio, text,
frames, paths, item names and URLs are not logged; error messages carry an error
kind rather than a path.

Windows keeps its own records of the app: the Windows event log and, on a
crash, Windows Error Reporting if the PC has it switched on. The app has no
control over them.

## The Web View

Tauri runs the UI in WebView2, which keeps its own profile (cache, cookies,
local storage) in a folder under the app's local data folder. The app's code
stores nothing in it on purpose: all platform requests go through the core, and
the UI keeps no data in `localStorage`. Sign-out and an instance switch clear
the profile (cookies, local and session storage, IndexedDB, service workers and
the HTTP cache) through WebView2's own call
(`src-tauri/src/webview_profile.rs`, `ICoreWebView2Profile2::ClearBrowsingDataAll`),
next to the store's wipe. The call is asynchronous and best effort: a WebView2
runtime too old to offer it logs a warning and the sign-out goes on. What the
web view caches (static assets, images loaded through the `img-src` allowance,
see [Isolation](../information-security/isolation.md)) is WebView2's until
then. **Unverified:** what that profile contains in practice.

## Windows and the Clipboard

- **Quick bar.** It reads the clipboard's text only when the bar opens, only
  while „Text aus der Zwischenablage anbieten“ is on (`settings.quick_bar_clipboard`, on by
  default), and never when a password manager marked it secret
  (`ExcludeClipboardContentFromMonitorProcessing`, `Clipboard Viewer Ignore`).
  The text stays in the bar until the person runs a tool with it; nothing is
  sent on its own.
- **Dictation paste.** The text goes on the clipboard with flags that keep it
  out of the clipboard history and the cloud clipboard and the previous text
  is restored ([Dictation](dictation.md)).
- **Toasts** hand text to Windows ([Accounts and Devices](accounts-and-devices.md#background-polling-and-toasts)).

## Deleting It

[Retention](retention.md#deleting-local-data) lists, per item, how the person
deletes it and what happens on uninstall.

## Gaps

### Open Items

- The app does not encrypt the local files: the store, grants, versions and
  recordings are plain files in the Windows profile
  (`src-tauri/src/store.rs`, `src-tauri/src/meetings/storage.rs`).
- The app writes no log file and no crash dump, so what it did on a PC cannot
  be reconstructed from the PC; the platform's records are the trail.
- The web view's profile is cleared on sign-out through an asynchronous,
  best-effort WebView2 call (`src-tauri/src/webview_profile.rs`); an old
  WebView2 runtime that lacks it leaves the profile in place.
  **Unverified:** what the profile contains in practice.

### Operator Checks

- Require disk encryption and a protected Windows account on every PC that runs
  the app, and decide which PCs may be used
  ([Operator Decisions](../operator-privacy-notice/decisions.md#roles-and-notice)).
