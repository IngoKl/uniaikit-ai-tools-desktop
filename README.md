# UniAiKit Desktop

The Windows app for UniAiKit: platform tools and chats on local files, with a
main window, a quick bar and watched folders. Everything that needs rules, AI
or money stays on the platform behind one versioned API.

- Product spec: [spec/v1.md](spec/v1.md) (v2 agent: [spec/v2.md](spec/v2.md))
- API contract: [contract/openapi.yaml](contract/openapi.yaml), synced from the platform repo
- Architecture: [docs/architecture.md](docs/architecture.md)
- Decisions: [docs/decisions/](docs/decisions/)

**Status:** milestones 2 and 3 in progress. Sign-in, instance choice, the
main window shell, Werkzeuge (server-driven forms, streaming results),
Verlauf, Als Datei speichern and Chats (stored conversations, platform and
custom chatbots, streaming answers, attachments) run against a mock
platform. The platform side is being built in `../uniaikit-ai-tools`
(`rest_api/`): sign-in, client config, `/me`, the tool list, runs, the run
event stream, result file downloads and chats are live there, and the
contract is frozen at v1 (`1.0.0`).

## Stack

| Part         | Choice                                                                                      |
| ------------ | ------------------------------------------------------------------------------------------- |
| Shell        | Tauri 2 (Rust core, WebView2)                                                               |
| UI           | React 19, TypeScript (strict), Fluent UI v9 themed after the web app (light/dark, Narrator) |
| Server state | TanStack Query; routing with TanStack Router                                                |
| API client   | Generated from the OpenAPI contract (`openapi-typescript` + `openapi-fetch`)                |
| i18n         | i18next; German („Du“) default, English                                                     |
| Tests        | Vitest + Testing Library + MSW; `cargo test`                                                |
| Lint/format  | Biome (TS), rustfmt + clippy (pedantic)                                                     |

## Prerequisites

- **Node.js 24 LTS** (see `.nvmrc`). Node 23 is end-of-life and its bundled
  npm 11 crashes on this dependency tree; see
  [decision 0004](docs/decisions/0004-toolchain.md).
- **Rust** stable (MSVC toolchain) with `clippy` and `rustfmt`.
- **Visual Studio Build Tools** (C++ workload) and **WebView2** (preinstalled on Windows 11).

## Getting started

```bash
npm ci                 # install exactly what package-lock.json pins
npm run dev:mock       # UI in the browser against the mock platform: http://localhost:1430
npm run app:dev        # the real Tauri app (talks to UNIAIKIT_PLATFORM_URL, default http://127.0.0.1:8000)
```

In mock mode the „Im Browser anmelden“ button signs in at once and the mock
platform answers every call (see `src/mocks/`).

## Scripts

| Command                                        | What it does                                                                                                      |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `npm run check`                                | **The gate before every commit:** contract lint + freshness, Biome, typecheck, tests, rustfmt, clippy, cargo test |
| `npm run test` / `test:watch`                  | Vitest                                                                                                            |
| `npm run lint` / `lint:fix`                    | Biome                                                                                                             |
| `npm run typecheck`                            | `tsc -b`                                                                                                          |
| `npm run contract:lint`                        | Redocly lint of `contract/openapi.yaml`                                                                           |
| `npm run contract:sync`                        | Copy the contract as committed in the platform repo (`../uniaikit-ai-tools`) and regenerate the client            |
| `npm run contract:gen`                         | Regenerate `src/api/generated/schema.ts` from the contract                                                        |
| `npm run contract:check`                       | Fail if the generated client is out of date                                                                       |
| `npm run rust:fmt` / `rust:lint` / `rust:test` | Rust checks                                                                                                       |
| `npm run app:build`                            | Installer (NSIS); set `UNIAIKIT_PLATFORM_URL` first. Code signing is not set up yet                               |

## Project layout

```text
contract/openapi.yaml   API contract, synced from the platform repo (rest_api/openapi/v1.yaml)
spec/                   Product specs (v1, v2, ideas)
docs/                   Architecture and decision records
src/                    The UI (TypeScript)
  api/                  Generated client, HTTP layer, error model, SSE reader
  app/                  Providers, router, shell, theme, services
  auth/                 Session hooks, sign-in screen, gate
  components/           Shared UI: tool form, result view, Markdown, icons
  features/<view>/      One folder per main-window view
  i18n/                 de/en strings (type-checked keys)
  mocks/                Mock platform (MSW) and contract-typed fixtures
  platform/             The bridge to Tauri (or the browser in dev/tests)
  runs/                 Run state machine and the tool-run hook
src-tauri/              The Rust core: sign-in, tokens, tray, window
```

## Configuration

UniAiKit runs at many institutions. At first start the app asks which
instance to use (for example `demo.uniaikit.de`), checks that the address
answers like a UniAiKit instance that allows the desktop app, and keeps the
choice. Settings and the sign-in screen offer „Instanz wechseln“; switching
signs out and restarts the app. For local development, enter
`http://127.0.0.1:8000`.

An institution can hand out a build locked to its own instance:

```bash
UNIAIKIT_PLATFORM_URL=https://kit.example.org npm run app:build
```

A locked build never asks and offers no switching. `https://` is required
except for this computer. The web view's HTTP permission covers only the
current instance; see [decision 0006](docs/decisions/0006-instance-choice.md).
