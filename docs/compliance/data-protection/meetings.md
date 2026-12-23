# Meeting Recorder

Audience: Operators and compliance officers
Status: Deep dive
Primary source files: `src-tauri/src/meetings/` (`recorder.rs`, `capture.rs`, `storage.rs`, `transcribe.rs`, `document.rs`), `src/features/meetings/`, `docs/architecture.md`
Last verified: 2026-12-21

Deep dive for [GDPR](../frameworks/gdpr.md).

The meeting recorder records the microphone and, if the person wants, the PC's
own sound, keeps the recording on the PC and, when the person starts it,
transcribes it on the platform or on the PC. Design:
[architecture: Meeting Recorder](../../architecture.md#meeting-recorder). It is
offered while the platform's switch `features.meeting_recorder` is on
(`desktop_meeting_recorder_enabled`, on by default); with it off, the saved
recordings stay listed for export. The platform's page for the shared
transcript is [Meetings](../../../../uniaikit-ai-tools/docs/compliance/data-protection/meetings.md).

## What Is Recorded and Kept

| Data                                                                                                                     | Where                                                                                   | Kept                                                                                                                                                                                                                                        |
| ------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The microphone and, if chosen, the PC's sound (WASAPI loopback), mixed to 16 kHz mono WAV, written to disk as it arrives | `%LOCALAPPDATA%\de.uniaikit.desktop\<instance key>\meetings\<account key>\<recording>\` | 30 days from the start of the recording (deleted by a sweep at app start and every 24 hours), or earlier by the person deleting the recording (deleted for good, not to the Recycle Bin: `storage::delete_recording`); it survives sign-out |
| The recording's title, state, sources and the transcription plan                                                         | `meeting.json` in the same folder                                                       | With the recording                                                                                                                                                                                                                          |
| The transcript, as parts and joined, and the saved analyses (minutes, action items, summaries)                           | Files in the same folder                                                                | With the recording                                                                                                                                                                                                                          |
| For a shared recording: the platform's id, the revision of the last sync and a hash of the content                       | `meeting.json`, `recording.meeting.json`                                                | With the recording                                                                                                                                                                                                                          |

The recorder runs at most 8 hours and stops before the disk is full. A recording
found unfinished at the next start comes back as interrupted. The account key
is a hash of the user id, so no name or e-mail becomes a folder name. The audio
never enters the web view.

## What Leaves the PC

| Action                                                   | What leaves                                                                                                     | To whom                                                                                                                                                                                                                                                      |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| „Auf der Plattform“ transcription, started by the person | The audio in parts, as ordinary runs (`source: meeting_recorder`), each a WAV built in memory                   | The instance and the speech provider it uses ([Desktop App Runs](../../../../uniaikit-ai-tools/docs/compliance/data-protection/api-runs.md), [Recipients](../../../../uniaikit-ai-tools/docs/compliance/data-protection/recipients.md)); credits are charged |
| „Auf diesem PC“ transcription                            | Nothing: each part is recognized with the installed dictation model                                             | None                                                                                                                                                                                                                                                         |
| An analysis (minutes, action items)                      | The transcript text, as a normal tool run                                                                       | The instance and its model provider                                                                                                                                                                                                                          |
| „Mit der Plattform teilen“                               | The title, the transcript (as turns) and the analyses (as notes) as a `.meeting.json` document; never the audio | The instance, into the person's folder „Meetings“                                                                                                                                                                                                            |

Sharing is off by default (`settings.meeting_share`) and is chosen per
recording; a shared recording is sent once it has a finished transcript.
Stopping sharing leaves the platform's copy; the person deletes it there. The
platform copy leads on a conflict, and the person picks which version stays. A
recording's platform copy follows the platform's retention
([Meetings](../../../../uniaikit-ai-tools/docs/compliance/data-protection/meetings.md#retention-and-deletion)).

## Notice to Participants

The recorder shows „Informiere alle Teilnehmenden, bevor du aufnimmst, und hol
ihr Einverständnis ein“ (`meetings.recorder.consent`) before a recording. The
app collects no consent and records no attendee list; telling and asking the
participants is the person's task, and whether the institution must provide
more is an operator decision
([Operator Decisions](../operator-privacy-notice/decisions.md#meeting-recorder)).
Where a transcription runs is stated in the view („Zum Verschriftlichen wird
das Audio in Teilen an die Plattform geschickt. Die Aufnahme selbst bleibt auf
diesem PC.“ and, locally, „Das Audio bleibt auf diesem PC“). The recorder and
each recording's page name the day from which the app deletes the audio.

## Gaps

### Open Items

- A recording's audio is deleted 30 days after the recording began; the
  transcript and analyses stay until the person deletes the recording, and the
  window is not a setting (`src-tauri/src/meetings/storage.rs`,
  [Retention](retention.md)).
- A deleted recording is removed with the file system's ordinary delete, not
  overwritten: the freed disk blocks can be recovered with forensic tools until
  they are reused (`src-tauri/src/meetings/storage.rs`).
- The audio is not encrypted by the app.
- The app collects no consent and records no attendee list.

### Operator Checks

- Operator decision needed: the institution's rule for informing participants
  and the legal basis for transcripts that name other people
  ([Operator Decisions](../operator-privacy-notice/decisions.md#meeting-recorder)).
- Protection of the recordings folder is the PC's (disk encryption, user
  profile).
