# Operator Privacy Notice for the Desktop App

Audience: Operators drafting a deployment's privacy notice
Status: Reference material, not legal advice
Primary source files: `docs/compliance/`, `src-tauri/src/`, `src/features/`
Last verified: 2026-12-21

What an operator who lets people use the Desktop App adds to the platform's
privacy notice, records of processing and measures. The platform's guide is the
main document and the app adds no notice of its own: the Datenschutzerklärung,
the VVT and the TOMs are the platform's
([Operator Privacy Notice](../../../../uniaikit-ai-tools/docs/compliance/operator-privacy-notice/README.md)).
The platform's [Art. 13 information](../../../../uniaikit-ai-tools/docs/compliance/operator-privacy-notice/information.md)
already names the Desktop App's devices, runs and chat messages; the pages below
cover what happens on the PC and what the platform's text does not say.

## Contents

| Page                               | Covers                                                                                                                           |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| [Operator Settings](settings.md)   | The platform switches that decide what the app offers and sends, with the default of each and what the notice must then disclose |
| [Operator Decisions](decisions.md) | Every point the app's compliance pages leave to the operator, with the facts and the setting                                     |

## What to Add to the Platform's Texts

| Topic         | Add                                                                                                                                    | Facts                                                        |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| Recipients    | That the app on the PC contacts GitHub for updates and, once, Microsoft when it installs WebView2; the hosts a dictation catalog names | [Recipients](../data-protection/recipients.md)               |
| Nibdive       | That screenshots of one monitor and the names of the controls in front go to the instance and its model provider while a task runs     | [Nibdive](../data-protection/nibdive.md)                     |
| Local data    | What stays on the PC, how long, and how a person deletes it                                                                            | [Retention](../data-protection/retention.md)                 |
| Recordings    | That recordings stay on the PC until deleted and that the audio goes to the platform only for a transcription the person starts        | [Meeting Recorder](../data-protection/meetings.md)           |
| Usage reports | The installation id and the opt-in                                                                                                     | [Usage Reports and Updates](../data-protection/telemetry.md) |
| Logs          | That the app keeps no log file and sends no crash report                                                                               | [Local Data](../data-protection/local-data.md#logs)          |

## What the App Does Not Provide

The app provides no privacy notice, imprint or consent record of its own; it
shows the first-use notice of Nibdive and the consent question of usage
reports and keeps both answers on the PC; neither is sent to the platform as a
consent record (a usage report that arrives is the only trace of the answer). The legal basis,
the controller's identity, the data subject's rights and the records of
processing stay with the platform's operator.
