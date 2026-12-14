# 0012 — The text editor saves the files it opened

**Status:** Accepted (2026-12-14). Narrows the rule „an existing file is
never overwritten“ in the architecture's security notes, for the text editor
only. Adds the text editor to the scope of [0010](0010-version-1-scope.md),
which asks that a new feature start as a new decision.

## Context

People asked for the web app's writing help (the „KI-Hilfe“ of the folder
editor) in the app: on local files, on a scratch pad, and on their folders
on the platform. An editor that cannot save over the file it opened is no
editor, but the app so far wrote only new files (`files.rs`, numbered
names) and the KI-Chat's drafts.

The writing help itself must not be rebuilt in the app: when the platform
changes its tasks, prompts or model, the app should follow without a
release.

## Decision

- **The writing help is the platform's tool.** `GET /api/v1/writing-help/`
  (contract 1.3.0) names the tool and its limits; the app runs it like any
  tool (`POST /runs/`, `source: "editor"`) and reads its tasks and tones
  from the tool's own form fields (`aktion`, `tonfall`, `anweisung`). Only
  editor mechanics live in the app: selection, context slices, insert,
  replace, the word diff. `features.editor` hides the view.
- **Local files: save back only what the person opened.** `documents.rs`
  hands the web view an opaque handle for a file chosen in the open dialog
  (or a save dialog); the web view never names a path. `document_save`
  writes only through such a handle, and only when the file's stamp (size
  and modification time) still matches what was read; otherwise
  `file_changed`, and the person chooses: overwrite, or save as a new file.
  Writes go to a temporary file in the same folder, then replace the
  original; read-only files are refused. Line endings and a BOM are kept.
- **Only text.** md, markdown and txt in the dialog; files with NUL bytes or
  invalid UTF-8 are refused (`not_text`); at most 5 MiB.
- **Platform folders** go through `GET/PUT /api/v1/folders/{id}/files/`
  with `expected_updated_at` (`file_changed`) and `create_only`
  (`file_exists`). The server decides who may read, write and use the help.
- **The scratch pad** lives in memory only; it is lost when the app quits
  unless the person saves it.

## Consequences

- The rule „never overwrites“ still holds for results (`files.rs`) and
  everything else; the editor is the one place that replaces a file, and
  only one the person opened or picked there.
- A change on disk by another program is never silently overwritten.
- Tasks, tones and the help text follow the platform without an app update.
