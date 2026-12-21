# Data Protection Inventory

Audience: Operators and compliance officers
Status: Current implementation
Primary source files: `src-tauri/src/`, `src/features/`, `src/platform/bridge.ts`, `docs/architecture.md`
Last verified: 2026-12-21

The data inventory of the Desktop App: what each feature reads on the PC, what
leaves it, what stays on it, and for how long. What the platform does with
data once it has arrived is in the platform's
[data inventory](../../../../uniaikit-ai-tools/docs/compliance/data-protection/README.md),
which wins in a conflict. The app holds no data of its own on a server: every
arrow below ends on the PC or at the one platform instance.

## What the App Reads, Sends and Keeps

| Feature                       | Reads on the PC                                                                                   | Leaves the PC for the instance                                                                                                           | Stays on the PC                                                                                   | Page                                                                                                |
| ----------------------------- | ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Nibdive (screen agent)        | The screen of one monitor, the names of the controls in front, the foreground program's file name | While a task runs: the task text, earlier tasks of the pill session, a JPEG of the screen when it changed, control names, timing numbers | Nothing: frames, notes and typed text live in memory; two settings and a notice flag in the store | [Nibdive](nibdive.md)                                                                               |
| Nibdive voice                 | The microphone, only while the pill listens                                                       | Nothing before the task starts; then the recognized words as the task text                                                               | Nothing; audio and text are never logged or written                                               | [Nibdive](nibdive.md#voice)                                                                         |
| Dictation                     | The microphone while the button is held; the focused window                                       | Local mode: nothing. Platform mode: the recording; optional cleanup: the text                                                            | The model files; the settings                                                                     | [Dictation](dictation.md)                                                                           |
| Meeting recorder              | The microphone and, if chosen, the PC's sound                                                     | A recording's parts, only when the person starts a platform transcription; text only when shared                                         | The recording, transcript and analyses until the person deletes them                              | [Meetings](meetings.md)                                                                             |
| Local folders for the KI-Chat | Names, sizes and, on a request, the content of files in a granted folder                          | What a chat turn asks for: listings, excerpts, whole files                                                                               | The grant list; the previous content of a replaced file for 30 days                               | [Local Folders](local-folders.md)                                                                   |
| Files and drops               | Files the person picks or drops                                                                   | The file, as the run's input                                                                                                             | Nothing                                                                                           | [Local Folders](local-folders.md#files-the-person-picks-or-drops)                                   |
| Quick bar                     | The clipboard's text, only when the bar opens                                                     | Nothing until a tool runs with it                                                                                                        | Nothing                                                                                           | [Local Data](local-data.md#windows-and-the-clipboard)                                               |
| Courses                       | Nothing                                                                                           | Answers, picks, hiding from the list of other learners, a reset                                                                          | Nothing                                                                                           | [Courses on the platform](../../../../uniaikit-ai-tools/docs/compliance/data-protection/courses.md) |
| Sign-in                       | The computer's name                                                                               | Computer name, app version and Windows version, the tokens' requests                                                                     | The refresh token in Windows Credential Manager                                                   | [Accounts and Devices](accounts-and-devices.md)                                                     |
| Notifications, reminders, Nib | Nothing beyond what the platform answers                                                          | Polling requests (inbox count, balance, running jobs, appointments)                                                                      | Titles in memory and in Windows' notification history                                             | [Accounts and Devices](accounts-and-devices.md#background-polling-and-toasts)                       |
| Usage reports                 | A random installation id, the interface language                                                  | The id, language and whether the build is locked, once a day, only after the person agreed                                               | The id and the answer in the store                                                                | [Usage Reports and Updates](telemetry.md)                                                           |
| Updates                       | Nothing about the person                                                                          | An update check to GitHub                                                                                                                | The downloaded installer, until it runs                                                           | [Usage Reports and Updates](telemetry.md#updates)                                                   |

## Purposes

| Purpose                                                                      | Features                                                        |
| ---------------------------------------------------------------------------- | --------------------------------------------------------------- |
| Letting a person run the platform's tools and chats on the files of their PC | Tool runs, drops, local folders, the quick bar, the text editor |
| Doing a task on the screen for the person                                    | Nibdive                                                         |
| Entering and capturing speech                                                | Dictation, Nibdive voice, the meeting recorder                  |
| Keeping the person informed                                                  | Notifications, reminders, the tray                              |
| Keeping the app working                                                      | Sign-in, updates, usage reports                                 |

The purposes and legal bases of what the platform then does are the
platform's: [Operator Decisions](../operator-privacy-notice/decisions.md)
points to them.

## Pages

| Page                                            | Covers                                                                                        |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------- |
| [Nibdive](nibdive.md)                           | Screenshots, control names, voice, the sensitive-window list, the confirmation gate, stopping |
| [Dictation](dictation.md)                       | The microphone, the local model and its download, the platform mode, paste                    |
| [Meetings](meetings.md)                         | The recorder, the files on the PC, transcription, sharing                                     |
| [Local Folders](local-folders.md)               | Grants, the folder tools, what file content leaves the PC, drops and picks                    |
| [Accounts and Devices](accounts-and-devices.md) | Sign-in, the Credential Manager, the device name, polling and toasts                          |
| [Usage Reports and Updates](telemetry.md)       | The opt-in report, the update check                                                           |
| [Local Data](local-data.md)                     | Every folder and file the app writes, logs, the web view, deleting it                         |
| [Recipients](recipients.md)                     | Every network destination of the app                                                          |
| [Retention](retention.md)                       | How long each local item is kept and what deletes it                                          |

## Export and Erasure

The app keeps no data that the platform's export or erasure would need to
reach: an account's data on the platform is exported and erased there
([GDPR](../../../../uniaikit-ai-tools/docs/compliance/frameworks/gdpr.md)). What is
on the PC is the person's to delete; [Retention](retention.md#deleting-local-data)
says how, and that the app wipes its store on sign-out. A device the person
or an administrator signs out on the platform
([Desktop App Devices](../../../../uniaikit-ai-tools/docs/compliance/data-protection/devices.md))
ends the sign-in; the app then wipes its store as on any sign-out, but
recordings, folder grants and speech models stay on the PC.
