# Local Folders and Files

Audience: Operators and compliance officers
Status: Deep dive
Primary source files: `src-tauri/src/tool_folders.rs`, `src-tauri/src/folders/` (`grants.rs`, `resolve.rs`, `execute.rs`, `confirm.rs`, `upload.rs`, `tools/`), `src-tauri/src/files.rs`, `src-tauri/src/documents.rs`, `src/components/toolForm/dropRules.ts`, `docs/architecture.md`
Last verified: 2026-12-21

Deep dive for [GDPR](../frameworks/gdpr.md).

Two ways a file's content leaves the PC for the instance: a person picks or
drops a file into a tool or a chat, or a chat turn asks the person's PC for
files in a folder the person granted. Both go to the one chosen instance
through the Rust core or the web view's instance-scoped HTTP permission. What
the platform stores of them is in
[Desktop App Runs](../../../../uniaikit-ai-tools/docs/compliance/data-protection/api-runs.md)
and [Folders](../../../../uniaikit-ai-tools/docs/compliance/data-protection/folders.md).

## Files the Person Picks or Drops

The person picks a file or drops it on a tool's zone or a chat's composer. The
web view reads it and sends the raw bytes as the run's input; the app never
parses a PDF or Word file itself. Files are screened where they are picked,
against the limits the server sent: one that cannot be used is refused at once
with its name and the reason, never kept to fail later. Next to the zone and
the composer, one line names the instance's host and says the model processes
the files there. Nothing is kept on the PC. Saving a result opens a save
dialog; the app writes only where the person pointed and never overwrites a
file (a name that exists gets a number). The text editor is the one exception
([Text Editor](#text-editor)).

## Tool Folders

On a tool page the person can pick an input folder and an output folder
(„Ordner wählen“, „Ausgabeordner wählen“). The core shows the folder dialog;
the web view gets an opaque token and the path to display, never a path it
could send back. The core lists the input folder (names and sizes, files of
the tool's types only, links not followed) and, when the person runs the
tool, reads the listed files and the web view sends them as the run's input
to the one chosen instance. Paths, the listing and the other files in the
folder do not leave the PC; the page says so next to the picker. The result
files of a run are downloaded from the instance with the person's token and
written, unchanged, into the output folder under the file name the server
gave, reduced to a plain name; a name that exists gets a number and nothing
is overwritten. A program, a script or a shortcut is never written; the page
names it as not saved. The originals are only read. The last input and output
folder per tool are kept as paths in the local store (`toolfolders.*`, not
readable by the web view) and wiped with it on sign-out. Source:
`src-tauri/src/tool_folders.rs`, `src/features/tools/folders/`.

## Local Folders for the KI-Chat

The operator switches this on (`desktop_local_folders_enabled`, off by
default). The person then grants folders and, per message, names up to eight of
them and a mode: „ask“ (every change waits for a yes) or „auto“. The server
never reaches the PC: it hands each folder call to the app, which runs it
after checking it and posts the answer back.

| Tool                                                     | What it does on the PC                                                                                                                                                                                 | What leaves                                                                                                                |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| `list_files`                                             | Lists up to 2,000 entries below the granted folder                                                                                                                                                     | Relative paths, whether each is a folder, file sizes and a version token                                                   |
| `search_files`                                           | Looks at up to 20,000 entries and reads text files of up to 1 MB (known text extensions; UTF-8, UTF-16 or Windows-1252); an online-only file (Files On-Demand) is matched by name and never downloaded | At most 50 matches with excerpts of at most 200 characters                                                                 |
| `read_file`                                              | Reads one file of up to 20 MiB                                                                                                                                                                         | The raw bytes; the platform extracts the text                                                                              |
| `write_file`, `move_files`, `copy_files`, `make_folders` | Writes or arranges files inside a writable grant                                                                                                                                                       | Nothing, except the platform's result of the call; a write may first download its content from the instance (up to 50 MiB) |
| `delete_files`                                           | Moves files to the Recycle Bin                                                                                                                                                                         | Nothing                                                                                                                    |

What the platform keeps of a call (the path, the arguments, a read file's text,
the result) and for how long is in
[Desktop App Runs](../../../../uniaikit-ai-tools/docs/compliance/data-protection/api-runs.md#what-is-stored)
(`LocalToolCall`).

### Grants

- A grant is a folder the person picks. The web view and the platform know it
  by an id and a label only; the path stays in the core
  (`%LOCALAPPDATA%\de.uniaikit.desktop\<instance key>\grants\<account key>.json`).
- Never grantable: a drive root, the profile folder or anything above it, and
  anything under Windows, the program folders, `ProgramData` or `AppData` (which
  holds this app's own data). A grant is read-only or writable.
- A chat works only with the folders the person chose for it: a new chat starts
  with none and in „ask“ mode, and the web view answers a call on any other
  granted folder with `grant_missing` (`src/features/chats/chats.ts`). The
  choice is kept in memory until sign-out or the end of the app, and a turn
  goes on in its folders while the person has another view open
  (`src/features/chats/session.tsx`).
- At most 64 grants. A grants file that cannot be parsed is moved to
  `<account key>.json.damaged` and the folders are empty until granted again.
- Grants are per instance and account. They survive sign-out for the person who
  gave them; another account that signs in on the same PC neither sees nor uses
  them. A call on a grant that is gone is answered `grant_missing`.

### Checks in the Core

- Every request is checked by the core, not the web view: plain run and call
  ids, a known tool, the contract's argument shapes and every path inside the
  grant. Links (symbolic links and junctions) are never followed while
  listing, searching or copying.
- A delete, a write onto an existing file, something new that would run by
  itself and a new program (`.exe`, `.msi`, `.dll` and the like) always wait for the person's yes in a dialog the core shows, also in
  „auto“ mode; the web view cannot answer it. Without a yes the call is
  answered `not_confirmed`.
- What would run by itself: anything in `.git`, `tasks.json` in `.vscode`, a
  profile or a module in a PowerShell folder, `.Rprofile` and MATLAB's
  `startup.m`, and a file whose ending Explorer
  never shows (shortcuts such as `.lnk` and `.url`, `.pif` programs). A script
  anywhere else is written without a question
  (`src-tauri/src/folders/tools/autorun.rs`).
- A replaced file's previous content is first copied to
  `<instance key>\versions\` and swept after 30 days.
- A write that expects no file creates a new one only, and one that names a
  version replaces only that version; a move or copy onto a taken name fails.
- Item names in the dialog are shown as plain text and never logged.

### What the Person Is Told

The grant and the mode are the person's; a chat's folder choice shows in the
chat. Which files a model may read and what an instance's model provider
receives of them is an operator decision
([Operator Decisions](../operator-privacy-notice/decisions.md#local-folders)).

## Text Editor

A scratch pad, local text files and files in the person's platform folders. The
editor is the one place that replaces a file: only one the person opened or
picked there (the web view gets an opaque handle, never a path), only while it
is unchanged on disk, and only text (`md`, `txt`, at most 5 MiB). „KI-Hilfe“ is
a normal platform tool run on the text the person sends.

## Gaps

### Open Items

- A file the person grants or drops reaches the model provider of the run in
  full; the app does not remove personal data from it. The platform offers PII
  masking for tool inputs
  ([GDPR](../../../../uniaikit-ai-tools/docs/compliance/frameworks/gdpr.md)).
- The app has no control that takes a grant back: the X in the folder bar takes
  the folder out of the chat, and the grant stays until the person deletes the
  grants file by hand ([Retention](retention.md#deleting-local-data)).
- The previous content in `versions\` is not encrypted
  (`src-tauri/src/folders/tools/write.rs`); the person's own folder permissions
  protect it.

### Operator Checks

- Operator decision needed: which files a model may read and what the model
  provider receives of them
  ([Operator Decisions](../operator-privacy-notice/decisions.md#local-folders)).
