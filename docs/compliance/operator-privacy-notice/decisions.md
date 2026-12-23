# Operator Decisions

Audience: Operators, compliance officers and legal teams
Status: Deep dive
Primary source files: `docs/compliance/`, `src-tauri/src/`, `src/features/`, `rest_api/models/desktop.py` (platform repository)
Last verified: 2026-12-23

Deep dive for [GDPR](../frameworks/gdpr.md) and [EU AI Act](../frameworks/eu-ai-act.md).

Every point the Desktop App's compliance pages leave to the operator: what to
decide, why it matters, where the facts are and which setting exists. The
platform's list is the model and holds the decisions that arise on the
platform, among them the controller, the legal-basis scheme, the processors and
transfers and the retention windows
([Operator Decisions](../../../../uniaikit-ai-tools/docs/compliance/operator-privacy-notice/decisions.md));
this page adds what the app brings with it. Each item is an open question unless it
states an **Initial assessment (project owner):**. The app decides none of
them.

## Roles and Notice

- **The Desktop App in the notice.** Decide where the Datenschutzerklärung and
  the records of processing mention what happens on the PC, and who tells the
  people who use it. Facts: [Operator Privacy Notice](README.md). Setting: the
  notice at _Seiten & Texte → Rechtliches_.
- **Which PCs.** Decide whether people may use the app on private devices, on
  institution-managed devices or on both, and who protects the Windows account,
  the disk and the user profile: the app keeps recordings, folder grants and
  Nib's transcript as plain files there
  ([Local Data](../data-protection/local-data.md)).
- **AI disclosure.** The app shows the chat line „Du chattest mit einer KI“ in
  chatbot chats, in Nib's chat and in the Lernbegleitung's chat; it does not
  travel with text the person copies or saves. Decide how people are told
  elsewhere, in the notice or on the platform
  ([EU AI Act](../frameworks/eu-ai-act.md#disclosure-in-the-app)).
- **Who may use it.** The role permission `use_desktop` and the switch
  `desktop_enabled` decide
  ([Operator Settings](settings.md)); decide which roles get it.

## Nibdive

- **Whether to switch it on** (`desktop_computer_use_enabled`, off by default).
  Why it matters: while a task runs, every screenshot reaches the instance and
  the model provider, and a screenshot shows whatever is on the screen. Facts:
  [Nibdive](../data-protection/nibdive.md),
  [Risk Assessment](../risk-assessment/README.md).
- **The legal basis for processing what a screenshot shows.** The platform's
  page leaves it open: the person's own decision to start a task, a basis for
  the tool use, or consent
  ([Legal Basis](../../../../uniaikit-ai-tools/docs/compliance/data-protection/desktop-agent.md#legal-basis)).
- **Third parties on the screen.** Decide whether the screen may show other
  people's data (colleagues' or students' messages, documents) and what staff
  are told: the sensitive-window list covers programs of a few kinds in front
  of the monitor, and everything else visible is in the frame
  ([Safeguards in the Core](../data-protection/nibdive.md#safeguards-in-the-core)).
- **The model provider for vision calls** (`desktop_computer_use_model` and the
  faster model for routine steps): which provider receives the frames, its data
  processing agreement, its location and its data-risk level
  ([platform recipients](../../../../uniaikit-ai-tools/docs/compliance/data-protection/recipients.md)).
- **How long the call contents are kept on the platform** (24 hours after a run
  ended) and whether the typed-text log fits the retention policy: the
  platform's item in the same page.
- **„Ohne Rückfrage“.** Every person the switch admits can run a task asking
  only before the big risks. Decide whether that is acceptable for the
  instance; there is no per-role setting.
- **Programs treated as editors or drawing apps.** The platform's lists
  (`UNIAIKIT_SCREEN_AGENT_EDITOR_APPS` and the drawing apps) relax the
  confirmation for typing there; decide which programs belong on them.
- **Staff co-determination and employer information.** Decide whether employee
  representation must take part and what employees are told before a screen
  agent runs on a work PC; the platform raises the same question for other
  features
  ([features you enable](../../../../uniaikit-ai-tools/docs/compliance/operator-privacy-notice/decisions.md#features-you-enable-profiling-automated-decisions-and-the-eu-ai-act)).
- **The EU AI Act role.** **Initial assessment (project owner):** Nibdive is
  `limited`; the platform declares no category for it. Operator decision needed:
  confirm it for the deployment and decide who oversees the use
  ([EU AI Act](../frameworks/eu-ai-act.md)).

## Dictation

- **Recognition on the platform and the cleanup run** (`desktop_dictation_server_enabled`,
  `desktop_dictation_cleanup_enabled`, both off by default). Why it matters:
  the recording or the text leaves the PC for a speech or model provider; decide
  the legal basis for voice recordings and the provider
  ([voice recordings](../../../../uniaikit-ai-tools/docs/compliance/operator-privacy-notice/decisions.md#legal-bases-per-feature)).
- **The model source** (`desktop_dictation_model_source`). The app accepts any
  public `https` host the platform's catalog names; decide the source, so the
  PC's IP address reaches only a host you accept
  ([Dictation](../data-protection/dictation.md#model-downloads)).

## Meeting Recorder

- **Whether to offer it** (`desktop_meeting_recorder_enabled`, on by default).
- **Telling participants.** The app shows a reminder to inform them and obtain
  consent and records nothing; decide the institution's rule and the legal
  basis for transcripts that name other people
  ([Meetings](../../../../uniaikit-ai-tools/docs/compliance/data-protection/meetings.md#legal-basis)).
- **How long recordings stay on the PC.** The app deletes a recording's audio
  after 30 days; the transcript and analyses stay until the person deletes the
  recording. Decide whether to require deletion of those too and who checks
  ([Retention](../data-protection/retention.md)).

## Local Folders

- **Whether to switch it on** (`desktop_local_folders_enabled`, off by default).
  Why it matters: a granted folder's file names and, on a request, whole files
  reach the instance and the model provider
  ([Local Folders](../data-protection/local-folders.md)).
- **Which folders people should grant.** The app refuses roots, profile and
  system folders and nothing else; decide what staff are told about folders with
  personal data of third parties (student records, HR files).

## Usage Reports

- **Whether to collect them** (`desktop_telemetry_enabled`, on by default; the
  person answers once). The app calls the report „pseudonym“ in its consent text and
  settings; decide whether the notice does the same: the installation id is
  random, but the instance can see the request's token and IP address in its own
  logs
  ([Usage Reports and Updates](../data-protection/telemetry.md#usage-reports)).

## Updates

- **GitHub and Microsoft as recipients.** The PC contacts GitHub for the update
  check and Microsoft once at install; decide whether the notice names them and
  whether they need a record of processing entry
  ([Recipients](../data-protection/recipients.md)).
- **Distributing the app yourself.** A build locked to your instance never
  updates from GitHub and you ship its updates
  ([Building](../../building.md)); decide whether to lock the build, which also
  removes the update check.

## Local Data

- **The store values** stay until sign-out, Nib's transcript messages at most
  30 days; decide whether a further retention rule is needed for the PC
  ([Local Data](../data-protection/local-data.md)).
- **Uninstall and handover.** Decide the process when a PC is returned or
  reassigned: sign-out wipes the store only, so recordings, grants and models
  need the steps in [Retention](../data-protection/retention.md#deleting-local-data).
  Uninstalling with „Lösche die Anwendungsdaten“ ticked removes them and the
  sign-in in one step.
- **Accessibility statement.** Decide whether the instance's statement covers the
  app ([Accessibility](../frameworks/accessibility.md)).

## Gaps

### Open Items

- The app decides none of the items above. The only initial assessment of the
  project owner is the EU AI Act category of Nibdive.
- `desktop_watched_folders_enabled` has no app feature behind it
  ([Operator Settings](settings.md#gaps)).

### Operator Checks

- Every section above is an operator decision; each reads „Decide“ and names the
  facts and the setting.
