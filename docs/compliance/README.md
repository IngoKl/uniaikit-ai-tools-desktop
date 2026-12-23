# Compliance

Audience: Operators, compliance officers and legal teams
Status: Index
Primary source files: `src-tauri/src/`, `src-tauri/tauri.conf.json`, `src-tauri/capabilities/`, `docs/architecture.md`
Last verified: 2026-12-21

What the Desktop App does with personal data on the person's PC and on the way
to the platform. The platform's compliance section is the main document: it
holds the approach, the concepts and the pages for every law and standard, and
it decides what happens to data once it has arrived. These pages state only
what is specific to the app and link to the platform's page for the rest. Read
the platform's [Compliance overview](../../../uniaikit-ai-tools/docs/compliance/README.md)
first.

These pages follow the project's
[Compliance Docs](https://github.com/IngoKl/uniaikit-ai-tools-meta/blob/main/design/language-design/compliance-docs.md)
standard: core documents under `frameworks/`, deep dives in topic folders, a
`## Gaps` section on every page.

## How These Pages Work

- **They describe what the code does.** Every claim names its source; where a
  page and the code disagree, the code is right and the page is wrong.
- **They do not give legal advice.** A legal choice is named „Operator decision
  needed“ and listed in [Operator Decisions](operator-privacy-notice/decisions.md).
- **They link instead of copying.** What the platform already says about the
  data that reaches it is linked, not restated; a limit that lives in code is
  linked, not repeated.

## Who Is Responsible for What

| Party                                                            | Role                                                                                                                                                         | What that means here                                                                                                                              |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| The institution operating the platform instance (the _operator_) | Controller under the GDPR, deployer under the EU AI Act ([platform roles](../../../uniaikit-ai-tools/docs/compliance/README.md#who-is-responsible-for-what)) | Switches the app's features on, chooses the models, writes the privacy notice and the records of processing, tells its staff what the app may see |
| The person using the app                                         | Decides, per feature, whether and when it runs                                                                                                               | Starts every Nibdive task, grants every folder, starts every recording, agrees to usage reports                                                   |
| The project                                                      | Supplier of the software                                                                                                                                     | Builds the app, publishes signed installers on GitHub, documents what the code does and decides no legal question                                 |
| GitHub                                                           | Hosts the installers and `latest.json`                                                                                                                       | Receives the update check ([Recipients](data-protection/recipients.md))                                                                           |

The app has no backend of its own and no account of its own. It is a thin
client of one platform instance ([architecture](../architecture.md#what-lives-where)),
so the platform's operator is the one party that receives the person's data.

## Principles the Code Follows

- **One recipient.** All platform traffic goes to the one chosen instance,
  through the Rust core; the web view's HTTP permission is scoped to it
  (`src-tauri/src/lib.rs`, `src-tauri/capabilities/`;
  [Recipients](data-protection/recipients.md),
  [Isolation](information-security/isolation.md)).
- **Off until chosen.** Nibdive, local folders and voice for Nibdive are off
  until the operator and the person switch them on; usage reports ask first
  (`src/features/telemetry/telemetry.ts`;
  [Operator Settings](operator-privacy-notice/settings.md)).
- **Little is kept on the PC.** Frames, dictation audio and the text Nibdive
  types live in memory; the local store is wiped on sign-out
  (`src-tauri/src/store.rs`; [Local Data](data-protection/local-data.md),
  [Retention](data-protection/retention.md)).
- **The person stays in charge.** Nibdive stops on a mouse move, a key or
  Esc twice and asks before risky steps; a delete, an overwrite or a new file
  that would run by itself in a local folder always asks
  (`src-tauri/src/screen_agent/guard.rs`, `src-tauri/src/folders/confirm.rs`;
  [Nibdive](data-protection/nibdive.md),
  [Local Folders](data-protection/local-folders.md)).
- **Secrets stay in the core.** The refresh token is in Windows Credential
  Manager and never enters the web view (`src-tauri/src/auth/store.rs`;
  [Accounts and Devices](data-protection/accounts-and-devices.md)).
- **The platform decides.** Content, permissions, credits and retention of what
  was sent are the platform's; the app renders what it is sent
  ([architecture](../architecture.md#what-lives-where)).

## Where to Go Next

| Section                                                      | What it holds                                                                                                                                                                 |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Data Protection](data-protection/README.md)                 | The data inventory: what the app reads, sends and keeps, per feature, with recipients and local retention                                                                     |
| [Operator Privacy Notice](operator-privacy-notice/README.md) | What the notice must say about the app, the [settings](operator-privacy-notice/settings.md) that change it and the [Operator Decisions](operator-privacy-notice/decisions.md) |
| [Frameworks](frameworks/README.md)                           | Every law and standard the platform lists: four with an app page, the rest linked to the platform                                                                             |
| [Information Security](information-security/README.md)       | The controls, the update and supply-chain notes and their gaps                                                                                                                |
| [Risk Assessment](risk-assessment/README.md)                 | Which features expose what, and where the safeguards stop                                                                                                                     |

The platform's side of the same data flow:
[Desktop App: Nibdive](../../../uniaikit-ai-tools/docs/compliance/data-protection/desktop-agent.md),
[Desktop App Devices](../../../uniaikit-ai-tools/docs/compliance/data-protection/devices.md),
[Desktop App Runs](../../../uniaikit-ai-tools/docs/compliance/data-protection/api-runs.md)
and [Meetings](../../../uniaikit-ai-tools/docs/compliance/data-protection/meetings.md).
