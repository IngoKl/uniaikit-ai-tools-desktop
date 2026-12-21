# Information Security

Audience: Operators and compliance officers
Status: Current implementation
Primary source files: `src-tauri/src/`, `src-tauri/capabilities/`, `src-tauri/tauri.conf.json`, `.github/workflows/`, `docs/architecture.md`
Last verified: 2026-12-21

The measures that protect the data the Desktop App touches: on the PC, on the
way to the platform and on the release path. The platform's
[Information Security](../../../../uniaikit-ai-tools/docs/compliance/information-security/README.md)
section covers the server, its sessions, its data at rest and its operations;
these pages cover what the app adds.

## Contents

| Page                                        | Covers                                                                                                                                  |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| [Isolation](isolation.md)                   | Capabilities per window, the HTTP scope, the content security policy, what the web view may and may not do, the known gaps of the split |
| [Updates and Supply Chain](supply-chain.md) | The signed update path, the pinned DLLs, the release workflow                                                                           |

## Controls at a Glance

| Area              | Control                                                                                                                                                                                             | Where                                                              |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Authentication    | Sign-in in the system browser with PKCE and a loopback listener; the app never sees the password; the refresh token in Windows Credential Manager, single-flight refresh, revoked on sign-out       | [Accounts and Devices](../data-protection/accounts-and-devices.md) |
| Transport         | `https` to the instance (`http` for `localhost` only); no redirects followed when probing an address; the HTTP scope covers one instance                                                            | [Isolation](isolation.md)                                          |
| Data at rest      | Secrets in Credential Manager; frames, audio and typed text in memory only; the local store wiped on sign-out; recordings, grants and the web view's profile are plain files in the Windows profile | [Local Data](../data-protection/local-data.md)                     |
| Access on the PC  | Files only where the person picked or granted; deny list for grants; confirmations in a dialog the core shows; a core-side path check on every folder call                                          | [Local Folders](../data-protection/local-folders.md)               |
| Screen agent      | Sensitive-window list, content-protected pill and ink, takeover and Esc stops, confirmation gate with a core backstop                                                                               | [Nibdive](../data-protection/nibdive.md)                           |
| Untrusted content | Model output never as HTML; links `http`, `https`, `mailto` only; instruction-like text on the screen is data                                                                                       | [Isolation](isolation.md)                                          |
| Updates           | Signature-checked installers, per-user install                                                                                                                                                      | [Updates and Supply Chain](supply-chain.md)                        |
| Operations        | No log file, no crash report, no analytics SDK; a usage report only after the person agreed                                                                                                         | [Usage Reports and Updates](../data-protection/telemetry.md)       |

## Known Gaps

| Gap                                                                                                                                         | What it means                                                                                                                                                                             | What an operator can do                                                                                                       |
| ------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Local files are not encrypted by the app                                                                                                    | Recordings, Nib's transcript, grants and file versions are plain files in the Windows profile                                                                                             | Require disk encryption and a protected Windows account on every PC that runs the app                                         |
| The app writes no log                                                                                                                       | An operator cannot reconstruct what the app did on a PC from the PC; the platform's records are the trail ([Logs](../../../../uniaikit-ai-tools/docs/compliance/data-protection/logs.md)) | Use the platform's run history and audit records                                                                              |
| No central control of the app's settings                                                                                                    | Per-person switches (Nibdive, quick bar, dictation) are on the PC; only the platform's switches are central                                                                               | Switch features off on the platform ([Operator Settings](../operator-privacy-notice/settings.md))                             |
| The release path has one key                                                                                                                | A stolen signing key could push code to installed apps                                                                                                                                    | Protect the `release` environment as [Releasing](../../releasing.md) says; distribute a locked build and its updates yourself |
| The gaps in [Isolation](isolation.md#known-gaps) and the [repository gaps](../frameworks/cyber-resilience-act.md#what-the-repository-lacks) | See the pages                                                                                                                                                                             | See the pages                                                                                                                 |

Security reviews of the app are done by the project's `security-reviewer` agent
(tokens, IPC, CSP, untrusted output, instance isolation) during a change; there
is no penetration-test report in this repository.
