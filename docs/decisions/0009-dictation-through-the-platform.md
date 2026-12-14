# 0009 · Dictation through the platform, and a free-space check

Status: Accepted (2026-12-14). Supersedes two points of decision 0008: „no
free-space check before a download“ and „server recognition and cleanup
answer `server_not_available` / `cleanup_not_available` until wired“.

## Context

Decision 0008 left two gaps. The platform (contract 1.2.0,
`GET /api/v1/dictation/config/`) offers its speech recognition
(`server.tool_id`, `transcription-v1`, switch `dictation_server`) and a
cleanup (`cleanup.tool_id`, `dictation-cleanup-v1`, switch
`dictation_cleanup`) as ordinary runs, but the core did not start them. And
a model download (~0.7 GB, unpacked next to its archive) could fill the
disk without warning, because no crate in the tree read the free space
without `unsafe`.

## Decision

- **The core starts both runs itself** (`dictation/runs.rs`), never the web
  view: `createRun` as a hand-built multipart body through
  `http::Authorized`, then the run's event stream until `done`, resumed with
  `?after=<last id>` after the server's ~120 s close, `429` waited out
  (at most 10 s per wait). The answer is `result.markdown`.
  - Recognition: the recording as `diktat.wav` (16-bit PCM, 16 kHz, built in
    memory and dropped after the upload; never on disk, never logged),
    `fields: {"processing_level": "light"}`, `source: dictation`. Budget
    5 minutes; a run that outlives it is cancelled.
  - Cleanup: the transcript as `text`; only text leaves the PC. Budget
    45 s. On any failure (error, timeout, empty answer) the raw transcript
    is pasted.
  - The language setting is not sent: `transcription-v1` takes none.
- **Modes:** Lokal never sends audio. Server needs `server.available`.
  Automatisch stays local when a model is installed and the one-off speed
  check shows a real-time factor ≤ 0.3; otherwise it uses the platform when
  offered, else stays local. The settings say in a warning when the
  recording may leave the PC; the status line and the overlay say
  „Wird von UniAiKit erkannt“ while it does.
- **„Diktieren + glätten“:** an optional second button (same capture field)
  that always tidies, watched only while the cleanup is offered. It must
  differ from the dictation button. While one button records, the other is
  ignored.
- **Free space:** before a download the core asks the models' volume
  (`fs4::available_space`, `GetDiskFreeSpaceExW` behind a safe function) and
  refuses with `not_enough_disk_space` when it has less than the rest of the
  archive plus 1.25× its size (the unpacked copy) plus 256 MiB. When the
  volume cannot be asked, the download goes ahead as before.
- **New error codes:** `server_failed`, `insufficient_credits`,
  `not_enough_disk_space`. `cleanup_not_available` is gone (a cleanup
  failure never surfaces; the raw text is pasted).

## Consequences

- New crate: `fs4` 1.1.1 (pinned, no default features; MIT/Apache-2.0). Its
  only Windows dependency, `windows-sys` 0.101, was already in the tree. Our
  crate stays `unsafe_code = forbid`.
- Both runs cost credits and show up in the person's Verlauf on the web like
  any run.
- The mock platform models both runs (`src/mocks/dictation.ts`).
