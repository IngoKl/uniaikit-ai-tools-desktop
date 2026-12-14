# 0007 · Local app data per instance and account

Status: Accepted (2026-12-13)

## Context

Until now the app kept nothing between starts except the chosen instance
(`instance.json`), the refresh token (Credential Manager) and the folder
grants (`folders/`). The next features need small values that survive a
restart: Nib's transcript (client-held by design on the platform), the
Lerneinheit timer, the inbox poller's last-seen message, the switch for
Windows toasts and dictation settings. The UI keeps nothing itself („nothing
persisted in the web view“, `ui.md`), and decision 0006 says nothing may cross
instances.

## Decision

- **One store in the native core** (`src-tauri/src/store.rs`), in the app's
  local data folder (`%LOCALAPPDATA%\de.uniaikit.desktop\`):
  `<instance key>/store/<account key>/<key>.json`. The instance key is the
  hash `folders` already uses; the account key is a hash of the user id from
  `GET /api/v1/me/`, so neither an address nor a name becomes a folder name.
- **Keys** are `namespace.name` (`[a-z0-9_.-]`, at most 64 characters), one
  JSON file each. Rust modules use any namespace (`inbox.*`, `timer.*`,
  `dictation.*`). The web view reaches only `settings.*`, `nib.*` and `ui.*`
  through `store_get` / `store_set`; other keys are refused
  (`invalid_argument`), so the web view cannot read or change what the core
  owns.
- **Writes are atomic** (a temporary file, then a rename) and **capped**:
  4 MiB per value, 32 MiB and 512 keys per account (`store_full`). The
  account's sizes are read from its folder once and then kept in memory,
  so a write does not scan the folder.
- **Wipe rules:** every value of the instance's accounts is deleted when the
  grant is forgotten (sign-out, or the platform rejected the grant: the
  `AuthManager`'s sign-out hook) and when the person switches instance
  (`instance_select`, before the restart). The store writes nothing until an
  account is bound again (`store_unavailable`).
- **Binding is tied to the session it was asked in.** Every wipe starts a
  new epoch; the store's epoch is read before `GET /api/v1/me/` and the
  answer binds only if no wipe happened meanwhile, so a `/me` that was on
  its way during a sign-out never binds the store to the old account. A
  sign-in while a grant is still stored (a sign-in over a live session)
  runs the sign-out hook first (wipe, poller stop, timer and dictation
  cleared) and revokes the replaced grant.
- **Never kept here:** tokens or codes, file contents from local folders,
  anything the platform already holds and serves (messages, runs, chats).
  Large downloads such as dictation models are not account data: they live
  in their own folder outside the store and survive a sign-out.

## Consequences

- A second account on the same PC, or another instance, never sees the
  first one's values; signing out leaves nothing personal behind in the store.
- Nib's transcript and the timer state are lost on sign-out by design.
- The browser stand-in (`src/platform/browserLocal.ts`) keeps the same rules
  in session storage for `npm run dev:mock` and tests.
- New namespaces for the web view are a deliberate change to
  `WEB_NAMESPACES` (and its stand-in), reviewed like a new permission.
