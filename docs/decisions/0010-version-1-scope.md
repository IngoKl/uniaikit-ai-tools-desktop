# 0010 — Version 1.0: the scope is closed

**Status:** Accepted (2026-12-14)

## Context

The app grew in milestones. Milestone 4 was to bring watched folders (the
app runs a tool on every file dropped into a folder), the quick bar, and
credits and running jobs in the tray. Decision 0003 names watched folders as
background work that would use the core's tokens. Until now the main window
had an „Ordner“ entry that only said the view would follow in a later
milestone.

## Decision

Version 1.0 is the app as it is now, plus:

- **The quick bar** (`src-tauri/src/quick_bar.rs`, `features/quickBar/`): a
  global shortcut brings up a small always-on-top window to find a tool,
  run it and take the result. Offered while `features.quick_bar` is on;
  the person can turn the shortcut off or pick another combo in
  Einstellungen. Runs carry `source: quick_bar`.
- **Credits and running jobs in the tray** (`src-tauri/src/activity.rs`):
  the balance while `features.credits` is on, the number of running jobs
  (a click opens Verlauf), and a toast when a tool run finishes while no
  app window has the focus.

**Watched folders are not part of version 1.0** and there is no further
milestone. The „Ordner“ entry and its placeholder view are gone. Folders on
the PC remain what the KI-Chat works on, granted per chat.

## Consequences

- Nothing in the app is announced as „coming later“. A new feature starts
  as a new decision, not as a placeholder.
- The contract keeps `features.watched_folders` and the `watched_folder`
  run source (v1 only grows); the app ignores both. The platform may stop
  offering the switch; that is its call.
- Decision 0003's remark on watched folders no longer describes planned
  work. The decision itself (tokens and HTTP in the native core) stands;
  the poller and the quick bar follow it.
- Open for the release, not features: code signing and a self-updater. A
  platform that needs a newer app answers `426` with a download link.
