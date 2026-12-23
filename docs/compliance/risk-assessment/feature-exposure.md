# Feature Exposure

Audience: Operators and compliance officers
Status: Deep dive
Primary source files: `docs/compliance/data-protection/`, `src-tauri/src/`, `src/features/`
Last verified: 2026-12-23

Deep dive for [EU AI Act](../frameworks/eu-ai-act.md) and [GDPR](../frameworks/gdpr.md).

The platform rates every tool with an EU AI Act risk category, a data-protection
risk category and the provider's data risk
([Risk Assessment](../../../../uniaikit-ai-tools/docs/compliance/risk-assessment/README.md)).
Those ratings apply when the app runs a tool; the app adds no rating of its own
and Nibdive, dictation and the recorder are not utilities with a rating. This
page does not rate them: it lists what each feature exposes and where the
safeguards stop, as input to the operator's assessment
([Operator Decisions](../operator-privacy-notice/decisions.md)). It states no
verdict.

## What Each Feature Exposes

| Feature                     | What is exposed                                                                                                    | Whose data                                                                                 | Safeguards                                                                                                                                                              | Where they stop                                                                                                                                                                                                                     |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Nibdive                     | Everything visible on one monitor while a task runs, as images to the provider; the names of the controls in front | The person's, and anyone whose data is on the screen: colleagues, students, correspondents | Off by default; notice at first use; deny list for password managers and credential prompts; confirmation gate; stop paths; pill and ink not captured; frames in memory | The deny list covers the foreground program only; the confirmation relies on the labels the model gives; the notice names the model and its provider only when the platform sends them; what the screen shows can mislead the model |
| Nibdive actions             | Mouse and keyboard on the PC, including typing into any program                                                    | The person's                                                                               | Confirmation before risky steps; takeover and Esc Esc; „Zeigen“ mode; a key backstop in the core                                                                        | A step the model labels harmless runs without asking; „Ohne Rückfrage“ asks only before the big risks                                                                                                                               |
| Local folders               | File names, excerpts and whole files of a granted folder; writes and deletes in it                                 | The person's and any third party in the files                                              | Off by default; grants only for folders the person picks, never roots, profile or system folders; a dialog for deletes and overwrites; 30-day file versions             | A granted folder's content reaches the provider in full; the app does not remove personal data from it                                                                                                                              |
| Files and drops             | The file the person picks                                                                                          | The person's and third parties'                                                            | One line names the instance; limits screened at the drop                                                                                                                | The file reaches the provider in full                                                                                                                                                                                               |
| Dictation, Server mode      | The recording of what the person says, possibly in earshot of others                                               | The person's and bystanders'                                                               | Local by default; off on the platform until the operator allows it                                                                                                      | Audio leaves the PC; the password-field check is best effort and only stops the paste: the recording is already uploaded and the text stays on the clipboard                                                                        |
| Meeting recorder            | The microphone and the PC's sound: the voices of participants                                                      | Participants'                                                                              | Reminder to inform and obtain consent; audio stays on the PC; transcription only when the person starts it; „Auf diesem PC“ available                                   | No consent record; the audio goes after 30 days, transcripts stay; recordings are plain files; platform transcription sends the audio in parts                                                                                      |
| Quick bar                   | The clipboard's text when the bar opens                                                                            | The person's                                                                               | Switchable; not read when a password manager marked it; sent only when a tool runs                                                                                      | The clipboard may hold anyone's data                                                                                                                                                                                                |
| Notifications and reminders | Subject lines, sender names, appointment and course titles in Windows                                              | The person's and correspondents'                                                           | Switches for toasts; titles reach Nib's window by pull                                                                                                                  | Windows keeps toast text                                                                                                                                                                                                            |
| Usage reports               | A random id, the language, the locked flag                                                                         | The installation                                                                           | Opt-in, withdrawable, wiped on sign-out                                                                                                                                 | The instance sees the request's token and IP in its own logs                                                                                                                                                                        |
| Updates                     | An update check to GitHub                                                                                          | The PC's address                                                                           | Signature check; install on the person's click                                                                                                                          | The check cannot be turned off in an unlocked build                                                                                                                                                                                 |

## Where the Assessment Continues

- A data protection impact assessment is the operator's: the platform's
  [DPIA triggers](../../../../uniaikit-ai-tools/docs/compliance/operator-privacy-notice/measures.md)
  list systematic monitoring and innovative technology as examples.
- The platform's page for Nibdive's server side carries its own limits
  ([Controls](../../../../uniaikit-ai-tools/docs/compliance/data-protection/desktop-agent.md#controls)).
- Prompt injection from the screen: the platform's
  [ISO/IEC 27090](../../../../uniaikit-ai-tools/docs/compliance/frameworks/iso-27090.md)
  page covers it; the app's side is in [Isolation](../information-security/isolation.md).

## Gaps

### Open Items

- The app rates no feature: Nibdive, dictation and the recorder are not
  utilities with a platform rating, so no category is recorded in code.
- Each row's safeguards are described in the page linked from
  [Inventory](../data-protection/inventory.md); the column „Where they stop“ lists
  what the safeguards do not cover.

### Operator Checks

- Operator decision needed: the assessment itself and whether a data
  protection impact assessment is required
  ([Operator Decisions](../operator-privacy-notice/decisions.md)).
