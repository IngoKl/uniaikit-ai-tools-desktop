# AGENTS.md

The rules for every change in this repository, for people and coding
agents. Claude Code loads this file through [CLAUDE.md](CLAUDE.md); other
assistants read it directly. Reference material is in [docs/](docs/README.md)
and is linked, not copied. Facts about one area are in
[.claude/rules/](.claude/rules/), one file per area: Claude Code loads them
when a matching file is touched; other agents read them when they work there.

**Code is the source of truth.** Where prose names a value that lives in
code, the code wins; report the discrepancy.

**What this is:** the UniAiKit Desktop App, the Windows app that brings the
platform's tools and chats to the files on a person's computer (Tauri 2,
Rust core in `src-tauri/`, React 19 + TypeScript UI in `src/`, Fluent UI
v9). It is a thin client of one platform instance; the platform
(`../uniaikit-ai-tools`, a separate repository) decides about content,
permissions and credits
([architecture: What Lives Where](docs/architecture.md#what-lives-where)).

## Gates

Run before you report any change as done:

```bash
npm run check   # contract lint + freshness, license notices, Biome, tsc, Vitest, rustfmt, clippy -D warnings, cargo test
```

Mid-loop: `npm run test`, `npm run typecheck`, `npm run lint`,
`npm run rust:lint`. Look at a UI change in the browser against the mock
(`npm run dev:mock`, `http://localhost:1430`), light and dark. Every script
is listed in [docs/development.md](docs/development.md#scripts).

## Rules

- **The platform owns the contract.** `contract/openapi.yaml` is a copy of
  `rest_api/openapi/v1.yaml` in the platform repository, taken with
  `npm run contract:sync` (committed HEAD only). Never edit it here and
  never hand-edit `src/api/generated/`. Propose a change to the platform as
  a diff against their file; once it is committed there, sync and fix what
  the compiler finds. The contract is at `0.5.0`: every operation has a
  server route, it grows additively (new paths, optional fields, open-set
  members), and a change that breaks older clients raises its version.
- **No business rules in the client.** Content, permissions and credits are
  decided on the server. The UI renders what the server sends: tools, forms
  (`Tool.fields`), labels, limits, switches.
- **Open sets.** Unknown SSE event types, field types, run statuses, icon
  kinds and error codes never break the UI; there is always a fallback.
- **All HTTP goes through the native core** (Tauri HTTP plugin via the
  platform bridge). Never call `window.fetch` for platform requests in app
  code; the server sends no CORS headers.
- **One instance at a time.** The person picks the instance at first start
  (or a build is locked to one). The core checks an address before keeping
  it, scopes HTTP to it at startup and keys the refresh token by it;
  switching signs out and restarts. Never let a request, token or cache
  cross instances ([architecture: Instances](docs/architecture.md#instances)).
- **Tokens:** the refresh token never leaves Rust (`src-tauri/src/auth/`).
  Refresh is single-flight on both sides; two parallel refreshes revoke the
  device.
- **UI never imports `@tauri-apps/*`** outside `src/platform/`.
- **Untrusted output:** model text renders only through `MarkdownView` (no
  raw HTML, no remote images, links only http(s)/mailto via the bridge and
  with their host shown).
- **Strings** go in `src/i18n/locales/de.json` and `en.json`, with the same
  keys and placeholders (`src/i18n/locales.test.ts`). Wording rules:
  [.claude/rules/i18n.md](.claude/rules/i18n.md).
- **Accessibility:** every control has an accessible name that contains its
  visible label; prefer Fluent components and semantic elements; test with
  roles and names.
- **Errors:** show the server's `detail` when present (it is already in the
  person's language); otherwise word it via `src/lib/errorMessage.ts`.
  Branch on `code`, never on text. The native core's errors are
  `{code, message}`; `message` is for logs.
- **Look:** Fluent controls themed after the web app
  ([architecture: Look and Feel](docs/architecture.md#look-and-feel)).
  Colors, radii and fonts come from `src/app/theme.ts`; use Fluent `tokens`,
  never literal colors in components.

## Conventions

- American English in identifiers, comments, logs and docs (`color`,
  `canceled`, `normalize`); German only in the German interface.
- TypeScript: strict + `exactOptionalPropertyTypes` +
  `noUncheckedIndexedAccess`. Named exports only. Path alias `@/` = `src/`.
- Styling: Griffel `makeStyles`; merge classes with `mergeClasses`, never
  with string concatenation.
- Tests sit next to the code (`*.test.ts[x]`). Pure logic gets unit tests;
  views get tests through `src/test/renderApp.tsx` against the mock
  platform. Fixtures in `src/mocks/fixtures.ts` are typed against the
  contract.
- Rust: `thiserror` errors serialized as `{code, message}`; no `unwrap()`;
  clippy pedantic is on. Command names stay in step between
  `src-tauri/src/commands.rs` and the `*COMMANDS` maps in `src/platform/`.
- Keep `README.md`, `docs/` and this file true when behavior changes.
  Record a lasting rule in `docs/architecture.md` (the rule and why), not
  in a separate decision file.

## Working with the Platform Repository

`../uniaikit-ai-tools` is a different repository with its own agents. Read
it freely; never edit it from here. Coordinate API changes with the people
(or the agent session) working there.

## Git

Don't commit or push unless asked. Never `git stash` (the checkout may be
shared between sessions); never force-push.
