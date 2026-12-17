# UniAiKit Desktop — AGENTS.md

Rules for every coding agent in this repository. Claude Code loads this file
through [CLAUDE.md](CLAUDE.md); Codex, Copilot and other assistants read it
directly. It holds what you must do without being told. Reference material
lives in [README.md](README.md), [docs/architecture.md](docs/architecture.md)
and [docs/development.md](docs/development.md) and is linked, not copied. Facts about
one area live in [.claude/rules/](.claude/rules/), one file per area: Claude
Code loads them when a matching file is touched, other agents read them when
they work there.

**Code is the source of truth.** Where prose names a value that lives in code,
the code wins; report the discrepancy.

**What this is:** the Windows app for UniAiKit (Tauri 2, Rust core in
`src-tauri/`, React 19 + TypeScript UI in `src/`, Fluent UI v9). A thin
client: the platform (`../uniaikit-ai-tools`, Django, a separate repo) decides
about content, permissions and money ([docs/architecture.md](docs/architecture.md#what-lives-where)).

## Gates

Run before reporting any change as done:

```bash
npm run check   # contract lint + freshness, Biome, tsc, Vitest, rustfmt, clippy -D warnings, cargo test
```

Mid-loop: `npm run test`, `npm run typecheck`, `npm run lint`,
`npm run rust:lint`. A UI change is also looked at in the browser against the
mock (`npm run dev:mock`, http://localhost:1430), light and dark.

## Commands

```bash
npm ci                 # install exactly what package-lock.json pins (Node 24, see .nvmrc)
npm run dev:mock       # UI in the browser against the mock platform, port 1430
npm run app:dev        # the real app (Tauri), Vite on port 1420
npm run contract:sync  # copy the contract from the platform repo, regenerate the client
npm run contract:gen   # regenerate src/api/generated/ from contract/openapi.yaml
npm run app:build      # NSIS installer; UNIAIKIT_PLATFORM_URL locks it to one instance
```

## Rules

- **The platform owns the contract.** `contract/openapi.yaml` is a copy of
  `rest_api/openapi/v1.yaml` in the platform repo, taken with
  `npm run contract:sync` (committed HEAD only). Never edit it here and never
  hand-edit `src/api/generated/`. A change is proposed to the platform team
  as a diff against their file; once it is committed there, sync and fix
  what the compiler finds. The contract is v1 (`1.4.0`): every operation
  has a server route, and within v1 it only grows additively (new paths,
  optional fields, open-set members), so older clients keep working.
- **No business rules in the client.** Content, permissions and money are
  decided on the server (architecture: „What lives where“). The UI renders what the
  server sends: tools, forms (`Tool.fields`), labels, limits, switches.
- **Open sets.** Unknown SSE event types, field types, run statuses, icon
  kinds and error codes never break the UI; there is always a fallback.
- **All HTTP goes through the native core** (Tauri HTTP plugin via the
  platform bridge). Never call `window.fetch` for platform requests in app
  code; the server sends no CORS headers.
- **One instance at a time.** The person picks the UniAiKit instance at first
  start (or a build is locked to one). The core checks an address before
  keeping it, scopes HTTP to it at startup and keys the refresh token by it;
  switching signs out and restarts. Never let a request, token or cache cross
  instances (architecture: „Instances“).
- **Tokens:** the refresh token never leaves Rust (`src-tauri/src/auth/`).
  Refresh is single-flight on both sides; two parallel refreshes revoke the
  device.
- **UI never imports `@tauri-apps/*`** outside `src/platform/`.
- **Untrusted output:** model text renders only through `MarkdownView` (no
  raw HTML, no remote images, links only http(s)/mailto via the bridge).
- **Strings** go in `src/i18n/locales/de.json` and `en.json` (same keys, same
  placeholders; a test enforces it). German uses „Du“.
- **Accessibility:** every control has an accessible name; prefer Fluent
  components and semantic elements; test with roles and names. Visible
  labels are part of the accessible name.
- **Errors:** show the server's `detail` when present (it is already German);
  otherwise word it via `src/lib/errorMessage.ts`. Branch on `code`, never on
  text. The native core's errors are `{code, message}`; `message` is for logs.
- **Look:** Fluent controls themed after the web app (architecture: „Look and feel“). Colours,
  radii and fonts come from `src/app/theme.ts`; use Fluent `tokens`, never
  literal colours in components.

## Conventions

- TypeScript: strict + `exactOptionalPropertyTypes` + `noUncheckedIndexedAccess`.
  Named exports only. Path alias `@/` = `src/`.
- Styling: Griffel `makeStyles`; merge classes with `mergeClasses`, never with
  string concatenation.
- Tests sit next to the code (`*.test.ts[x]`). Pure logic gets unit tests;
  views get tests through `src/test/renderApp.tsx` against the mock platform.
  Fixtures in `src/mocks/fixtures.ts` are typed against the contract.
- Rust: `thiserror` errors serialised as `{code, message}`; no `unwrap()`;
  clippy pedantic is on. Command names stay in step between
  `src-tauri/src/commands.rs` and `src/platform/tauri.ts`.
- Keep README, `docs/` and this file true when behaviour changes. Record a
  lasting rule in `docs/architecture.md` (short: the rule and why), not in a
  separate decision file.

## Working with the platform repo

`../uniaikit-ai-tools` is a different repository with its own agents. Read it
freely; never edit it from here. Coordinate API changes with the people (or
the agent session) working there.

## Git

Don't commit or push unless asked. Never `git stash` (the checkout may be
shared between sessions); never force-push.
