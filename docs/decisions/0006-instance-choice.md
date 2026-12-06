# 0006 · The person chooses the UniAiKit instance

Status: Accepted (2026-12-06)

## Context

UniAiKit runs at many institutions: `demo.uniaikit.de` and others. The first
design baked one platform address into each build (`UNIAIKIT_PLATFORM_URL`),
which means one installer per institution. People should instead install one
app and pick their instance, as they open their instance in the browser.

The platform already allows this: every instance registers the same public
OAuth client (`uniaikit-desktop`, platform migration
`rest_api/0005_desktop_application`), and `GET /api/v1/client/config/` answers
without a token, with the instance's name and whether it allows the desktop
app (`features.desktop_enabled`).

## Decision

- **First start asks.** The person types an address (`demo.uniaikit.de` is
  enough; `https://` is added) or takes a suggestion. The native core asks the
  address for its client configuration and the UI shows what answered before
  connecting. Only an address that answers like a UniAiKit instance and allows
  the desktop app is kept. No redirects are followed: the app keeps talking to
  the address it checked.
- **Address rules** (`config.rs`): `https://` anywhere, `http://` only for
  this computer (development); no user name or password; a path is kept, so
  an instance can live under one.
- **One instance at a time.** The choice is stored in `instance.json` in the
  app's config folder. Switching (settings, sign-in screen) checks the new
  address, signs out of the current instance, saves and **restarts the app**.
  The restart is what keeps instances apart: the web view's HTTP permission is
  scoped to one instance at startup and cannot be narrowed at runtime, and
  every cache starts empty.
- **Tokens per instance.** The refresh token's Credential Manager entry is
  keyed by the instance URL, so a token can only be sent to the instance that
  issued it.
- **Locked builds.** If `UNIAIKIT_PLATFORM_URL` is set at build time, the
  build talks only to that instance: no picker, no switching. For
  institutions that distribute their own build.
- **Suggestions** are a short list in the client
  (`src/features/instance/suggestions.ts`), a convenience only.

## Consequences

- No contract change: the check uses the existing, unauthenticated client
  configuration. The platform must keep that endpoint free of login, free of
  redirects and cheap.
- Two instances at once (for example a personal and an institutional one)
  are not supported; that would need several sessions side by side and is
  left for later.
- The suggestion list ships with the app. A directory of public instances
  (for example from the Hub) could replace it later.
- The browser stand-in (`src/platform/browser.ts`) repeats the address rules
  for dev and tests; the native core is authoritative. Both carry the same
  test cases.
