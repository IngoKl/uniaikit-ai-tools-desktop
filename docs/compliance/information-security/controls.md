# Controls

Audience: Operators and compliance officers
Status: Deep dive
Primary source files: `src-tauri/src/`, `src-tauri/capabilities/`, `src-tauri/tauri.conf.json`, `.github/workflows/`, `docs/architecture.md`
Last verified: 2026-12-21

Deep dive for [Cyber Resilience Act](../frameworks/cyber-resilience-act.md).

The measures that protect the data the Desktop App touches: on the PC, on the
way to the platform and on the release path. The platform's
[Information Security](../../../../uniaikit-ai-tools/docs/compliance/information-security/README.md)
section covers the server, its sessions, its data at rest and its operations.

## Controls at a Glance

| Area              | Control                                                                                                                                                                                                                 | Where                                                              |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Authentication    | Sign-in in the system browser with PKCE and a loopback listener; the app never sees the password; the refresh token in Windows Credential Manager, single-flight refresh, revoked on sign-out                           | [Accounts and Devices](../data-protection/accounts-and-devices.md) |
| Transport         | `https` to the instance (`http` only for loopback addresses, `src-tauri/src/config.rs`); trusts the roots of Mozilla and of Windows; no redirects followed when probing an address; the HTTP scope covers one instance  | [Isolation](isolation.md)                                          |
| Data at rest      | Secrets in Credential Manager; frames, audio and typed text in memory only; the local store wiped on sign-out; the web view's profile cleared on sign-out; recordings and grants are plain files in the Windows profile | [Local Data](../data-protection/local-data.md)                     |
| Access on the PC  | Files only where the person picked or granted; deny list for grants; confirmations in a dialog the core shows; a core-side path check on every folder call                                                              | [Local Folders](../data-protection/local-folders.md)               |
| Screen agent      | Sensitive-window list, content-protected pill and ink, takeover and Esc stops, confirmation gate with a core backstop                                                                                                   | [Nibdive](../data-protection/nibdive.md)                           |
| Untrusted content | Model output never as HTML; links `http`, `https`, `mailto` only, with their host shown; instruction-like text on the screen is data                                                                                    | [Isolation](isolation.md)                                          |
| Updates           | Signature-checked installers, per-user install                                                                                                                                                                          | [Updates and Supply Chain](supply-chain.md)                        |
| Operations        | No log file, no crash report, no analytics SDK; a usage report only after the person agreed                                                                                                                             | [Usage Reports and Updates](../data-protection/telemetry.md)       |

## Gaps

### Open Items

- The app does not encrypt local files: recordings, Nib's transcript, grants and
  file versions are plain files in the Windows profile
  ([Local Data](../data-protection/local-data.md)).
- The app writes no log, so what it did on a PC cannot be reconstructed from the
  PC; the platform's records are the trail
  ([Logs](../../../../uniaikit-ai-tools/docs/compliance/data-protection/logs.md)).
- No central control of the app's settings: the per-person switches (Nibdive,
  quick bar, dictation) are on the PC; only the platform's switches are central
  (`src/platform/bridge.ts`).
- The release path has one signing key (`docs/releasing.md`).
- No penetration-test report exists in this repository; security reviews are
  done by the project's `security-reviewer` agent
  (`.claude/agents/security-reviewer.md`) during a change.
- The gaps in [Isolation](isolation.md#gaps) and the
  [repository gaps](../frameworks/cyber-resilience-act.md#gaps).

### Operator Checks

- Require disk encryption and a protected Windows account on every PC that runs
  the app.
- Use the platform's run history and audit records as the trail.
- Switch features off on the platform ([Operator Settings](../operator-privacy-notice/settings.md)).
- Protect the `release` environment as [Releasing](../../releasing.md) says, or
  distribute a locked build and its updates yourself.
