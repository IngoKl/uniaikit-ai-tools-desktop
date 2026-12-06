# 0003 · Tokens and HTTP in the native core

Status: Accepted (2026-12-06)

## Context

Sign-in is OAuth 2 authorization code + PKCE with a loopback redirect
(django-oauth-toolkit on the platform). Refresh tokens rotate on every use and
are stored hashed, so the server has no grace period: two refreshes with the
same token count as reuse and revoke the device. The platform sends no CORS
headers.

## Decision

- The Rust core runs the sign-in (loopback listener on `127.0.0.1`, PKCE
  S256, state check), exchanges the code and stores the refresh token in
  Windows Credential Manager.
- The web view only ever receives the short-lived access token through a
  command and keeps it in memory.
- Refresh is single-flight in Rust (an async mutex; a caller that waited
  takes the token another caller just got) and in TypeScript (`createHttp`
  shares one refresh between concurrent 401s).
- All platform HTTP goes through Tauri's HTTP plugin, whose permission is
  scoped at runtime to the one platform URL the build was made for.

## Consequences

- A compromised web view cannot read the long-lived credential.
- The platform URL is fixed per build (`UNIAIKIT_PLATFORM_URL`), matching
  the spec's „one platform address“.
- Background work (watched folders, milestone 4) will call the same
  `AuthManager`, so it shares the single-flight guarantee.
