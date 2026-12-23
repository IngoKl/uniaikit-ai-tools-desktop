# Operator Settings

Audience: Operators and compliance officers
Status: Deep dive
Primary source files: `rest_api/models/desktop.py` (platform repository), `src/platform/bridge.ts`, `src-tauri/src/quick_bar.rs`, `src-tauri/src/dictation/settings.rs`, `docs/architecture.md`
Last verified: 2026-12-23

Deep dive for [GDPR](../frameworks/gdpr.md).

The switches that decide what the Desktop App offers and sends, and what the
notice has to say when each is on. The operator sets the first table on the
platform at _Desktop-App → Einstellungen_ (`/admin-panel/desktop-settings/`,
`DesktopSettings`); the app reads the result as `features.*` in its client
configuration and hides every view whose switch is off. The platform's own table
of switches is
[Settings That Change the Notice](../../../../uniaikit-ai-tools/docs/compliance/operator-privacy-notice/settings.md);
it does not list the Desktop App's switches, so this page does.

## Platform Switches

| Switch (`DesktopSettings`)                                                                                                                                                                                                                            | Default                    | What it changes                                                                     | What the notice adds                                                                                                                                        |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- | ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `desktop_enabled`                                                                                                                                                                                                                                     | Off                        | Whether the app can sign in at all; a role also needs `use_desktop`                 | The Desktop App's devices, runs and chat messages ([platform notice](../../../../uniaikit-ai-tools/docs/compliance/operator-privacy-notice/information.md)) |
| `desktop_computer_use_enabled`, `desktop_computer_use_model`, `desktop_computer_use_fast_model`                                                                                                                                                       | Off, no model              | Nibdive: screenshots of one monitor go to the instance and the chosen vision models | Screenshots and control names to the model provider while a task runs ([Nibdive](../data-protection/nibdive.md)); the provider as recipient                 |
| `desktop_local_folders_enabled`                                                                                                                                                                                                                       | Off                        | The KI-Chat may work with folders the person grants                                 | File listings, excerpts and whole files from the PC reach the instance and the model provider ([Local Folders](../data-protection/local-folders.md))        |
| `desktop_dictation_enabled`                                                                                                                                                                                                                           | On                         | Dictation with a model on the PC                                                    | Nothing leaves the PC; the model download from the catalog's host ([Dictation](../data-protection/dictation.md))                                            |
| `desktop_dictation_server_enabled`                                                                                                                                                                                                                    | Off                        | Recognition on the platform                                                         | The recording leaves the PC and reaches the speech provider                                                                                                 |
| `desktop_dictation_cleanup_enabled`                                                                                                                                                                                                                   | Off                        | The platform tidies the dictated text                                               | The text reaches the model provider                                                                                                                         |
| `desktop_dictation_model_source`                                                                                                                                                                                                                      | Empty (the default source) | Where the app downloads models from                                                 | The host of the models                                                                                                                                      |
| `desktop_meeting_recorder_enabled`                                                                                                                                                                                                                    | On                         | The meeting recorder                                                                | Recordings stay on the PC; platform transcription sends audio parts ([Meeting Recorder](../data-protection/meetings.md))                                    |
| `desktop_calendar_reminders_enabled`                                                                                                                                                                                                                  | On                         | Appointment titles, times and places reach the PC for Nib's reminders               | What the platform sends ([Desktop App Devices](../../../../uniaikit-ai-tools/docs/compliance/data-protection/devices.md#appointments-sent-to-the-app))      |
| `desktop_telemetry_enabled`                                                                                                                                                                                                                           | On                         | The app asks once whether it may send a usage report                                | The installation id and the opt-in ([Usage Reports and Updates](../data-protection/telemetry.md))                                                           |
| `desktop_chats_enabled`, `desktop_inbox_enabled`, `desktop_nib_enabled`, `desktop_learning_assistant_enabled`, `desktop_apps_enabled`, `desktop_editor_enabled`, `desktop_flashcards_enabled`, `desktop_courses_enabled`, `desktop_quick_bar_enabled` | On                         | Which views the app shows                                                           | What the platform's own notice says about the same feature on the web                                                                                       |
| `desktop_min_client_version`, `desktop_latest_client_version`, `desktop_download_url`                                                                                                                                                                 | Per instance               | Which versions may connect (older ones get `426`), what the app offers to download  | Nothing                                                                                                                                                     |

`desktop_watched_folders_enabled` („Überwachte Ordner“) is reported to the app as
`features.watched_folders`; nothing in `src/` or `src-tauri/src/` reads it, so
the switch changes nothing in the app and no folder is watched
([Gaps](#gaps)).

A person's role also decides who may use the app at all (`use_desktop`); room
guests and LMS-only accounts without a password cannot sign in
([Desktop App Devices](../../../../uniaikit-ai-tools/docs/compliance/data-protection/devices.md)).
Platform environment values change Nibdive's behavior (the step and time limits,
the capture size and quality, the lists of editor and drawing programs); they
are in
[Desktop App: Nibdive](../../../../uniaikit-ai-tools/docs/compliance/data-protection/desktop-agent.md).

## The Person's Own Switches

The person can switch each of these on the PC; none is stored on the platform.

| Switch                                 | Default                               | Key                                                  |
| -------------------------------------- | ------------------------------------- | ---------------------------------------------------- |
| Nibdive (the shortcut and the pill)    | Off                                   | `settings.desktop_agent`                             |
| Nibdive listens when it opens          | Off                                   | `settings.desktop_agent_voice`                       |
| Start with Windows, hidden in the tray | Off                                   | Kept by Windows (`src-tauri/src/autostart.rs`)       |
| Quick bar and its clipboard offer      | On, On                                | `settings.quick_bar`, `settings.quick_bar_clipboard` |
| Dictation                              | Off until turned on; engine Lokal     | `dictation.settings`                                 |
| Share new recordings with the platform | Off                                   | `settings.meeting_share`                             |
| Usage reports                          | Asked once; nothing before the answer | `settings.telemetry`                                 |
| Nib on the desktop, Nib's reminders    | Off                                   | `settings.nib_pet`, `settings.nib_pet_reminders`     |
| Windows notifications, inbox toasts    | On                                    | `settings.notifications`, `settings.inbox_toasts`    |

Nib's reminders are one switch („Anstehendes ankündigen“) for appointments, due
flashcards and course deadlines. It sits in Nib's settings and shows while
Nib is offered and the person has Nib switched on, and while
`desktop_calendar_reminders_enabled`, `desktop_flashcards_enabled` or
`desktop_courses_enabled` is on; each kind is read only while its own platform
switch is on. Turning Nib off hides the switch but does not end reminders that
are already on; the toast switch stops their toasts. A course reminder hands
the course's title to Windows
([Accounts and Devices](../data-protection/accounts-and-devices.md#background-polling-and-toasts)).

Whether the operator wants any of these off for everyone has no setting in the
app: a locked build fixes only the instance. An instance-wide switch is the
platform's.

## Gaps

### Open Items

- The platform switch `desktop_watched_folders_enabled` has no app feature
  behind it: `features.watched_folders` appears only in the mock fixtures
  (`src/mocks/fixtures.ts`) and the generated client.
- No central control of the person's own switches: a locked build fixes only the
  instance (`src/platform/bridge.ts`).

### Operator Checks

- Switch each feature of the first table on or off for the instance; the defaults
  are in the table. An instance-wide switch is the platform's.
- Operator decision needed: which of these switches to turn on
  ([Operator Decisions](decisions.md)).
