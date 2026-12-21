# GDPR

Audience: Operators and compliance officers
Status: Current implementation
Primary source files: `src-tauri/src/store.rs`, `src-tauri/src/screen_agent/`, `src-tauri/src/auth/`, `src/features/telemetry/`, `docs/compliance/`
Last verified: 2026-12-21

The General Data Protection Regulation, Regulation (EU) 2016/679, binds the
institution that operates the instance; the app is software that institution
lets its people run. The platform's
[GDPR](../../../../uniaikit-ai-tools/docs/compliance/frameworks/gdpr.md) page is
the main document and covers the data subject rights, the retention windows and
the operator's duties; this page adds what is specific to the app. What the app
reads, sends and keeps is in the [data inventory](../data-protection/README.md).

## What the App Provides

- **Little leaves the PC unasked (Art. 5(1)(c), 25).** Nibdive, local folders,
  platform dictation and the cleanup run are off until the operator and the
  person switch them on; usage reports ask first; the recorder keeps audio on
  the PC unless the person starts a platform transcription
  ([Operator Settings](../operator-privacy-notice/settings.md)).
- **Memory only for the most sensitive data.** Screenshots, control names,
  dictation audio, typed text and Nibdive's task history are never written to
  disk or a log ([Local Data](../data-protection/local-data.md)).
- **Transparency (Art. 12 to 14) at the point of use.** The first-use notice of
  Nibdive, the line beside a file drop naming the instance and the recorder's
  reminder to inform participants appear in the app; the privacy notice itself
  is the operator's ([Operator Privacy Notice](../operator-privacy-notice/README.md)).
- **Consent where the app asks for it (Art. 7).** Usage reports are opt-in
  and withdrawable; withdrawing asks the platform to delete the report
  ([Usage Reports and Updates](../data-protection/telemetry.md)).
- **Access and erasure (Art. 15 and 17) on the platform.** The platform exports
  and erases what it holds, including the device rows and the runs the app made
  ([Desktop App Devices](../../../../uniaikit-ai-tools/docs/compliance/data-protection/devices.md),
  [Desktop App Runs](../../../../uniaikit-ai-tools/docs/compliance/data-protection/api-runs.md)).
  On the PC the person deletes what the app keeps
  ([Retention](../data-protection/retention.md#deleting-local-data)).
- **Security of processing (Art. 32).** The refresh token is in Windows
  Credential Manager, requests go to the one instance over `https` (`http` only
  for `localhost`), updates are signature-checked, and each window may call only
  the commands its capability grants
  ([Information Security](../information-security/README.md)).

## What Stays with the Operator

- The legal basis for each purpose the app adds, above all for what a screenshot
  shows and for meeting recordings
  ([Operator Decisions](../operator-privacy-notice/decisions.md)).
- The privacy notice, the records of processing and any data protection impact
  assessment. The platform's
  [DPIA triggers](../../../../uniaikit-ai-tools/docs/compliance/operator-privacy-notice/measures.md)
  list systematic monitoring and innovative technologies; whether Nibdive or
  the recorder meets one is the operator's judgment.
- Agreements with every provider behind the instance, and what staff and
  students are told about the app.
- The PC: disk encryption, the Windows account, who may read the profile.

## Known Gaps

| Gap                                                            | What it means                                                                                                                      | What an operator can do                                                                                       |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Account deletion on the platform does not reach the PC         | Recordings, grants, models and the web view's profile stay on the PC after the account is deleted                                  | Include the steps in [Retention](../data-protection/retention.md#deleting-local-data) in the leaving process  |
| The age limits are fixed                                       | A recording's audio goes after 30 days and Nib's messages after 30 days; transcripts and analyses of recordings stay until deleted | Set a rule for the transcripts on staff PCs; there is no setting for the 30 days                              |
| The Nibdive notice names the instance's host, not the provider | The person is told that the images go to the host and the model chosen there, not who runs that model                              | Name the provider in the privacy notice                                                                       |
| A frame shows everything visible                               | The sensitive-window list covers the foreground window only                                                                        | Tell staff to close or move sensitive windows before a task ([Nibdive](../data-protection/nibdive.md#limits)) |
| Toasts reach Windows' notification history                     | Subject lines, sender names and appointment titles can stay there                                                                  | Set the PCs' notification policy, or have people turn toasts off                                              |
