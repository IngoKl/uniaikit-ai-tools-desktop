# GDPR

Audience: Operators and compliance officers
Status: Core document
Primary source files: `src-tauri/src/store.rs`, `src-tauri/src/screen_agent/`, `src-tauri/src/auth/`, `src-tauri/src/config.rs`, `src/features/telemetry/`, `src/i18n/locales/de.json`
Last verified: 2026-12-23

The General Data Protection Regulation, Regulation (EU) 2016/679, binds the
institution that operates the platform instance; the Desktop App is software
that institution lets its people run. The platform's
[GDPR](../../../../uniaikit-ai-tools/docs/compliance/frameworks/gdpr.md) page
covers the data subject rights, the retention windows and the operator's duties
for data that has reached the instance; this page covers the data the app
reads, keeps and sends from the PC.

## What the App Provides

- **Data minimization and protection by default (Art. 5(1)(c), Art. 25).**
  Nibdive, local folders, platform dictation and the dictation cleanup are off
  until the operator and the person switch them on; usage reports ask first;
  the recorder keeps audio on the PC unless the person starts a platform
  transcription. Source: [Operator Settings](../operator-privacy-notice/settings.md),
  `src-tauri/src/screen_agent/`, `src/features/telemetry/telemetry.ts`.
- **Memory only for the most sensitive data.** Screenshots, control names,
  dictation audio, the text Nibdive types and its task history are not written to
  disk or a log. Source: [Local Data](../data-protection/local-data.md),
  `src-tauri/src/screen_agent/capture.rs`.
- **Information at the point of use (Art. 12 to 14).** Nibdive's first-use
  notice, which names the approved model and its provider
  (`desktopAgent.noticeModel`; a platform that sends no model gets
  `desktopAgent.notice`, which names the host alone), the line beside a file
  drop that names the instance's host (`dataLine`) and the recorder's reminder to inform
  participants (`meetings.recorder.consent`) appear in the app
  (`src/i18n/locales/de.json`). The privacy notice itself is the operator's
  ([Operator Privacy Notice](../operator-privacy-notice/README.md)).
- **Consent where the app asks for it (Art. 7).** Usage reports are opt-in and
  withdrawable; withdrawing asks the platform to delete the report. Source:
  `src/features/telemetry/telemetry.ts`,
  [Usage Reports and Updates](../data-protection/telemetry.md).
- **Access and erasure (Art. 15 and 17) on the platform.** The platform exports
  and erases what it holds, including the device rows and the runs the app made
  ([Desktop App Devices](../../../../uniaikit-ai-tools/docs/compliance/data-protection/devices.md),
  [Desktop App Runs](../../../../uniaikit-ai-tools/docs/compliance/data-protection/api-runs.md)).
  On the PC the person deletes what the app keeps
  ([Retention](../data-protection/retention.md#deleting-local-data)).
- **Security of processing (Art. 32).** The refresh token is kept in Windows
  Credential Manager (`src-tauri/src/auth/store.rs`); instance addresses must
  be `https`, except for loopback addresses (`src-tauri/src/config.rs`);
  updates are signature-checked (`src-tauri/tauri.conf.json`); each window may
  call only the commands its capability grants (`src-tauri/capabilities/`).
  Details: [Information Security](../information-security/README.md).

## Gaps

### Open Items

- Account deletion on the platform does not reach the PC: recordings, folder
  grants and speech models stay
  (`src-tauri/src/auth/mod.rs` wipes the store only;
  [Retention](../data-protection/retention.md#deleting-local-data)).
- The age limits are constants, not settings: 30 days for a recording's audio,
  for Nib's transcript messages and for earlier file versions
  (`src-tauri/src/meetings/storage.rs`, `src/features/nib/transcript.ts`,
  `src-tauri/src/folders/mod.rs`). Transcripts and analyses of recordings stay
  until the person deletes the recording.
- A Nibdive frame shows everything visible; the sensitive-window list covers
  the foreground window only (`src-tauri/src/screen_agent/guard.rs`,
  [Nibdive](../data-protection/nibdive.md#gaps)).
- Toast text (subject lines, sender names, appointment and course titles)
  reaches Windows' notification history (`src-tauri/src/notify.rs`,
  [Accounts and Devices](../data-protection/accounts-and-devices.md#gaps)).
- The app has no feature that uses the platform's `desktop_watched_folders_enabled`
  switch; the switch is reported to the app and nothing in `src/` or
  `src-tauri/src/` reads `features.watched_folders`.

### Operator Checks

- Operator decision needed: the legal basis for each purpose the app adds,
  above all for what a screenshot shows and for meeting recordings
  ([Operator Decisions](../operator-privacy-notice/decisions.md)).
- Operator decision needed: whether Nibdive or the recorder meets a trigger for
  a data protection impact assessment; the platform's
  [DPIA triggers](../../../../uniaikit-ai-tools/docs/compliance/operator-privacy-notice/measures.md)
  list the examples.
- The privacy notice, the records of processing, the agreements with every
  provider behind the instance and what staff and students are told about the
  app are the operator's.
- Name the model provider in the privacy notice too, and tell staff to close or
  move sensitive windows before a Nibdive task.
- Set a rule for transcripts and analyses of recordings on staff PCs; there is
  no setting for the 30 days.
- Include the steps of [Retention](../data-protection/retention.md#deleting-local-data)
  in the leaving process.
- Set the PCs' notification policy, or have people turn toasts off.
- Disk encryption, the Windows account and who may read the user profile are
  the PC's.

## Deep Dives

- [Data Protection Inventory](../data-protection/inventory.md): what the app reads, sends and keeps, per feature
- [Nibdive](../data-protection/nibdive.md): screenshots, control names, voice, safeguards
- [Dictation](../data-protection/dictation.md): microphone, local model, platform mode
- [Meeting Recorder](../data-protection/meetings.md): recordings, transcription, sharing
- [Local Folders](../data-protection/local-folders.md): grants, folder tools, drops
- [Accounts and Devices](../data-protection/accounts-and-devices.md): sign-in, polling, toasts
- [Usage Reports and Updates](../data-protection/telemetry.md): opt-in report, update check
- [Local Data](../data-protection/local-data.md): every file the app writes
- [Recipients](../data-protection/recipients.md): every network destination
- [Retention](../data-protection/retention.md): local windows and deletion
- [Operator Privacy Notice](../operator-privacy-notice/README.md): what to add to the platform's texts, with [Operator Settings](../operator-privacy-notice/settings.md) and [Operator Decisions](../operator-privacy-notice/decisions.md)
- [Risk Assessment](../risk-assessment/README.md): what each feature exposes

## Related Docs

- [Architecture](../../architecture.md)
