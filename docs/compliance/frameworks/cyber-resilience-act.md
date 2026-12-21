# Cyber Resilience Act

Audience: Operators and compliance officers
Status: Current implementation
Primary source files: `package-lock.json`, `src-tauri/Cargo.lock`, `src-tauri/build.rs`, `src-tauri/tauri.conf.json`, `.github/workflows/ci.yml`, `.github/workflows/release.yml`, `docs/releasing.md`
Last verified: 2026-12-21

The Cyber Resilience Act, Regulation (EU) 2024/2847, binds manufacturers and
stewards of products with digital elements, not operators. The platform's
[page](../../../../uniaikit-ai-tools/docs/compliance/frameworks/cyber-resilience-act.md)
states the project's posture (published as source, not monetized, working to the
steward practices of Art. 24) and what changes it; the same posture applies to
the app, which is distributed as a Windows installer. This page lists what the
repository holds toward it. Whether the Act applies to a deployment, and who is
the manufacturer of a locked build an institution distributes itself, is not
decided here.

## What the Repository Provides

| Measure                                             | In the repository                                                                                                                                                                                                           |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pinned dependencies                                 | `package-lock.json` and `src-tauri/Cargo.lock`; CI installs with `npm ci`; the speech engine's DLLs, its archive and the bundled voice-activity model are checked against pinned SHA-256 values in `build.rs`               |
| Checks on every push and pull request               | CI runs the contract lint and freshness check, Biome, `tsc`, Vitest, `rustfmt`, clippy with warnings denied and the Rust tests ([Development](../../development.md))                                                        |
| Signed updates                                      | Only an installer signed with the release key installs; the key is outside the repository ([Supply Chain](../information-security/supply-chain.md))                                                                         |
| A protected release path                            | The release job runs only on `main`, in a `release` environment that holds the signing secrets; checkout keeps no token; third-party actions in the release workflow are pinned by commit ([Releasing](../../releasing.md)) |
| Memory-safe core                                    | `unsafe` is forbidden in the app's Rust crate (`unsafe_code = "forbid"`); `unwrap` is denied by clippy                                                                                                                      |
| Secure defaults                                     | Features that reach further are off by default ([Operator Settings](../operator-privacy-notice/settings.md))                                                                                                                |
| A list of third-party components and their licenses | „Einstellungen → Über“ (`src/features/settings/thirdPartyNotices.ts`, kept by hand)                                                                                                                                         |

## What the Repository Lacks

| Gap                                                                     | What it means                                                                                                                                                                             |
| ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No `SECURITY.md` or reporting address in this repository                | The platform's security policy is the project's; a person finding a flaw in the app is not told where to send it from this repository                                                     |
| No SBOM                                                                 | None is generated or published with a release                                                                                                                                             |
| No dependency vulnerability audit and no automated update pull requests | CI runs neither `npm audit` nor `cargo audit`/`cargo deny`; the lock files change only by hand                                                                                            |
| No `LICENSE` file                                                       | The repository states no license for the app's code; the platform is MIT-licensed                                                                                                         |
| No Windows code-signing certificate                                     | The installer carries the updater's minisign signature; `tauri.conf.json` names no Authenticode certificate or signing command, so the installer has no Windows code signature configured |
| Workflow actions in CI not pinned by commit                             | `ci.yml` uses version tags (`actions/checkout@v4`); only the release workflow pins by commit                                                                                              |
| `.npmrc` sets `save-exact=false`                                        | Version ranges in `package.json` can move on `npm install`; the lock file holds the exact versions                                                                                        |

Operator decision needed: whether the Act applies, and how the missing items are
covered, for example by an audit of the lock files in the operator's own
pipeline before it distributes a locked build.
