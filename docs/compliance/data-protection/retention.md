# Retention and Deletion

Audience: Operators and compliance officers
Status: Deep dive
Primary source files: `src-tauri/src/store.rs`, `src-tauri/src/retention.rs`, `src-tauri/src/auth/mod.rs`, `src-tauri/src/folders/mod.rs`, `src-tauri/src/folders/tools/write.rs`, `src-tauri/src/meetings/`, `src-tauri/src/dictation/models.rs`, `src-tauri/tauri.conf.json`
Last verified: 2026-12-23

Deep dive for [GDPR](../frameworks/gdpr.md).

How long the app keeps each local item and what deletes it. The app's own
age limits are three: 30 days for the earlier versions of replaced files, 30
days for a recording's audio and 30 days for the messages in Nib's transcript;
every other item stays until the person or a sign-out removes it. Answers the
person typed and has not handed in yet are in the store, too, and leave it when
they are handed in ([Local Data](local-data.md#where-it-lives)). The platform's
windows for what was sent are in
[Retention and Deletion](../../../../uniaikit-ai-tools/docs/compliance/data-protection/retention.md)
and [Retention Windows](../../../../uniaikit-ai-tools/docs/compliance/data-protection/retention-windows.md),
which the operator configures.

## Local Retention

| Item                                                                                                                                                                                                             | Kept                                                                                                                                               | Deleted by                                                                                                                           |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Frames, control names, the text Nibdive types, audio, its task history                                                                                                                                           | Until the call or task ends; memory only                                                                                                           | The process: nothing is written                                                                                                      |
| The access token                                                                                                                                                                                                 | Until it expires or the app closes                                                                                                                 | The process                                                                                                                          |
| The refresh token                                                                                                                                                                                                | Until sign-out, an uninstall that deletes the application data, or the platform rejects it                                                         | Sign-out; the uninstaller („Lösche die Anwendungsdaten“); the platform's revocation; „Einstellungen → Geräte“ on the platform        |
| The store: settings, Nib's transcript, timers, reminders already given (appointments, flashcards, course deadlines), dictation settings, the usage-report id, answer and consent record, the Nibdive notice flag | Until sign-out or an instance switch; the store has a size cap. Nib's transcript keeps its messages for 30 days, pruned by the core every 24 hours | Sign-out, instance switch, a platform rejection of the sign-in (all call the wipe)                                                   |
| Meeting recordings: the audio (WAV)                                                                                                                                                                              | 30 days from the start of the recording                                                                                                            | The sweep at startup and then every 24 hours (`storage::sweep_audio`, `src-tauri/src/retention.rs`); the person, in the app, earlier |
| Meeting transcripts, analyses and titles                                                                                                                                                                         | Until the person deletes the recording                                                                                                             | The person, in the app (deleted for good); survives sign-out                                                                         |
| Folder grants (`grants\<account key>.json`)                                                                                                                                                                      | Until the person deletes the file by hand                                                                                                          | The person, in Explorer; survives sign-out, for that account only                                                                    |
| Earlier versions of files a chat replaced (`versions\`)                                                                                                                                                          | 30 days                                                                                                                                            | A sweep a minute after start and then every 24 hours (`src-tauri/src/retention.rs`); the age counts from when the version was kept   |
| Speech models                                                                                                                                                                                                    | Until the person deletes the model                                                                                                                 | The person, in the settings; they survive sign-out                                                                                   |
| The instance address (`instance.json`)                                                                                                                                                                           | Until the person switches instance                                                                                                                 | An instance switch                                                                                                                   |
| Toast text in Windows' notification history                                                                                                                                                                      | Windows decides                                                                                                                                    | The person, in Windows                                                                                                               |
| The registry value that starts the app with Windows (`src-tauri/src/autostart.rs`)                                                                                                                               | Until the person turns „Mit Windows starten“ off                                                                                                   | The person, in the settings; the uninstaller; it survives sign-out                                                                   |

## Deleting Local Data

| What the person does           | What it removes                                                                                                                                                                                                                                          |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Signs out in the app           | The refresh token in Credential Manager, the whole store of the instance's accounts, the poller and the usage-report id, the web view's cookies, storage and cache; asks the platform to revoke the device. Recordings, grants, versions and models stay |
| Switches instance              | The same as sign-out, and the instance address; the app restarts                                                                                                                                                                                         |
| Deletes a recording            | The recording's folder with its audio parts, transcript, analyses and meeting document, for good (not to the Recycle Bin)                                                                                                                                |
| Takes a folder out of a chat   | Nothing: the grant stays, and so do the files in the folder                                                                                                                                                                                              |
| Deletes a speech model         | The model's folder                                                                                                                                                                                                                                       |
| Uninstalls the app             | The program files. With „Lösche die Anwendungsdaten“ ticked in the uninstaller also the sign-in and both folders of the next row: the app closes, its credential is deleted and the platform asked to revoke the device. Without the tick both stay      |
| Deletes the folders by hand    | `%LOCALAPPDATA%\de.uniaikit.desktop\` (store, recordings, grants, versions, models, the web view's profile) and `%APPDATA%\de.uniaikit.desktop\` (the instance address, the window state)                                                                |
| Removes the credential by hand | „UniAiKit Desktop“ in Windows Credential Manager, if a sign-out or the uninstaller could not delete it                                                                                                                                                   |

A person who leaves the institution needs the platform's account deletion
([GDPR](../../../../uniaikit-ai-tools/docs/compliance/frameworks/gdpr.md)) and, on a shared or returned PC,
the steps above: account deletion on the platform does not reach files on the PC.

## Gaps

### Open Items

- Recordings and grants outlive a sign-out. The files
  are plain files under the Windows user's profile: anyone who uses that
  Windows account can read them, whatever the account key in the folder name.
- The 30 days are constants in the app (`src-tauri/src/meetings/storage.rs`,
  `src-tauri/src/folders/mod.rs`, `src/features/nib/transcript.ts`), not
  settings. A recording's audio is deleted, its transcript and analyses stay.
- The version sweep, the audio sweep and the transcript pruning run a minute
  after start and then every 24 hours while the app runs
  (`src-tauri/src/retention.rs`), not on the 30th day: versions, audio and
  transcript messages can outlive the window by up to a day, and a PC that is
  off or a signed-out store waits for the next run. The audio of a recording
  that is being transcribed is left for the next sweep.
- The uninstaller deletes the data folders and the sign-in only when the person
  ticks „Lösche die Anwendungsdaten“, and only for their own Windows account.

### Operator Checks

- Operator decision needed: whether a retention rule is needed for the PC
  ([Operator Decisions](../operator-privacy-notice/decisions.md#local-data)).
