# Cyber Resilience Act

Audience: Operators and compliance officers
Status: Core document
Primary source files: `package-lock.json`, `src-tauri/Cargo.lock`, `src-tauri/Cargo.toml`, `src-tauri/build.rs`, `src-tauri/tauri.conf.json`, `.github/workflows/ci.yml`, `.github/workflows/release.yml`, `docs/releasing.md`
Last verified: 2026-12-23

The Cyber Resilience Act, Regulation (EU) 2024/2847, binds manufacturers and
stewards of products with digital elements, not operators. The platform's
[page](../../../../uniaikit-ai-tools/docs/compliance/frameworks/cyber-resilience-act.md)
states the project's posture; the app is distributed as a Windows installer.
This page lists what the repository holds toward the Act. Whether the Act
applies to a deployment, and who is the manufacturer of a locked build an
institution distributes itself, is not decided here.

## What the Repository Provides

| Measure                                             | In the repository                                                                                                                                                                                                                                                                          |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Pinned dependencies                                 | `package-lock.json` and `src-tauri/Cargo.lock`; CI installs with `npm ci`; the speech engine's DLLs, its archive and the bundled voice-activity model are checked against pinned SHA-256 values in `src-tauri/build.rs`                                                                    |
| Checks on every push and pull request               | `.github/workflows/ci.yml` runs the contract lint and freshness check, lint, typecheck, Vitest, the build, the third-party notices check, `rustfmt`, clippy with warnings denied and the Rust tests                                                                                        |
| Signed updates                                      | Only an installer signed with the release key installs (`plugins.updater.pubkey`, `requireSignedVersion` in `src-tauri/tauri.conf.json`); the key is outside the repository ([Supply Chain](../information-security/supply-chain.md))                                                      |
| A protected release path                            | `.github/workflows/release.yml` runs only on `main` and only after the CI gates passed on the same commit, in a `release` environment that holds the signing secrets; checkout keeps no token; third-party actions in that workflow are pinned by commit ([Releasing](../../releasing.md)) |
| Memory-safe core                                    | `unsafe_code = "forbid"` and `unwrap_used = "deny"` in `src-tauri/Cargo.toml`                                                                                                                                                                                                              |
| Features off by default                             | Features that reach further are off by default ([Operator Settings](../operator-privacy-notice/settings.md))                                                                                                                                                                               |
| A list of third-party components and their licenses | `src-tauri/resources/THIRD_PARTY_NOTICES.txt`, generated from both lock files by `scripts/third-party-notices.mjs`, shipped with the installer and opened from „Einstellungen → Über“; CI fails when it is out of date                                                                     |

## Gaps

### Open Items

- Reports arrive through GitHub private vulnerability reporting
  ([`SECURITY.md`](../../../SECURITY.md)), which works only while it is switched
  on in the repository settings; the page names no other address.
- No SBOM is generated or published with a release.
- No dependency vulnerability audit: `.github/workflows/ci.yml` runs neither
  `npm audit` nor `cargo audit`/`cargo deny`; no automated update pull requests
  exist in `.github/`.
- No Authenticode signing is configured: `src-tauri/tauri.conf.json` names no
  Windows certificate or signing command; the installer carries the updater's
  minisign signature only.
- Workflow actions in `.github/workflows/ci.yml` are pinned by version tag
  (`actions/checkout@v4`); only `release.yml` pins by commit.
- `.npmrc` sets `save-exact=false`: version ranges in `package.json` can move on
  `npm install`; the lock file holds the exact versions.
- No page exists for ISO/IEC 27001 or ISO/IEC 27090 although the app has
  controls of its own; they are in
  [Information Security](../information-security/README.md) and
  [Isolation](../information-security/isolation.md).

### Operator Checks

- Operator decision needed: whether the Act applies to a deployment
  ([Operator Decisions](../operator-privacy-notice/decisions.md)), and how the
  missing items are covered, for example by an audit of the lock files in the
  operator's own pipeline before it distributes a locked build.
- Protect the `release` environment as [Releasing](../../releasing.md) says; a
  stolen signing key could push code to installed apps.

## Deep Dives

- [Information Security](../information-security/README.md): index of the security pages
- [Controls](../information-security/controls.md): the app's controls and gaps at a glance
- [Isolation](../information-security/isolation.md): the split between the web view and the core
- [Updates and Supply Chain](../information-security/supply-chain.md): the signed update path and what is built in

## Related Docs

- [Development](../../development.md)
- [Releasing](../../releasing.md)
