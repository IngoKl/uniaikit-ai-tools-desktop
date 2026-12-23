# Development Guide

How to set up the repository and make everyday changes. How the app is
built is in [architecture.md](architecture.md); the rules every change
follows are in [AGENTS.md](../AGENTS.md).

## Prerequisites

- **Node.js 24 LTS** (`.nvmrc`). Node 23's bundled npm 11 crashes on this
  dependency tree.
- **Rust** via rustup; `rust-toolchain.toml` pins the version, `clippy`,
  `rustfmt` and the Windows target, and rustup installs them on first use.
- **Visual Studio Build Tools** (C++ workload) and **WebView2**
  (preinstalled on Windows 11).

## Stack

| Part         | Choice                                                                                      |
| ------------ | ------------------------------------------------------------------------------------------- |
| Shell        | Tauri 2 (Rust core, WebView2)                                                               |
| UI           | React 19, TypeScript (strict), Fluent UI v9 themed after the web app (light/dark, Narrator) |
| Server state | TanStack Query; routing with TanStack Router                                                |
| API client   | Generated from the OpenAPI contract (`openapi-typescript` + `openapi-fetch`)                |
| i18n         | i18next; German („du“) default, English                                                     |
| Tests        | Vitest + Testing Library + MSW; `cargo test`                                                |
| Lint/format  | Biome (TS), rustfmt + clippy (pedantic)                                                     |

## Scripts

| Command                                        | What it does                                                                                                                       |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `npm run check`                                | **The gate before every commit:** contract lint + freshness, license notices, Biome, typecheck, tests, rustfmt, clippy, cargo test |
| `npm run dev:mock`                             | The UI in the browser against the mock platform, `http://localhost:1430`                                                           |
| `npm run app:dev`                              | The real app (Tauri), Vite on port 1420                                                                                            |
| `npm run test` / `test:watch`                  | Vitest                                                                                                                             |
| `npm run lint` / `lint:fix`                    | Biome                                                                                                                              |
| `npm run typecheck`                            | `tsc -b`                                                                                                                           |
| `npm run contract:sync`                        | Copy the contract as committed in the platform repo (`../uniaikit-ai-tools`), regenerate the client                                |
| `npm run contract:gen`                         | Regenerate `src/api/generated/schema.ts` from `contract/openapi.yaml`                                                              |
| `npm run contract:lint` / `contract:check`     | Redocly lint of the contract; fail if the generated client is out of date                                                          |
| `npm run tokens:sync`                          | Copy the platform's committed `tokens.css` to `contract/tokens.css`; `src/app/tokens.test.ts` checks the theme                     |
| `npm run notices` / `notices:check`            | Write the license texts the installer carries ([below](#change-a-dependency)); fail if the file is out of date                     |
| `npm run rust:fmt` / `rust:lint` / `rust:test` | Rust checks                                                                                                                        |
| `npm run app:build` / `app:build:windows`      | The installer; see [building.md](building.md)                                                                                      |
| `npm run release:build` / `release:publish`    | A signed release for the updater; see [releasing.md](releasing.md)                                                                 |

## The Loop

1. Run the UI against the mock platform: `npm run dev:mock`. „Im Browser
   anmelden“ signs in at once, and the mock answers every call
   (`src/mocks/`).
2. Work with `npm run test:watch` open.
3. Look at UI changes in light and dark.
4. Before you call it done: `npm run check`.

For the real app against a local platform, start the platform's
`runserver` on port 8000, run `npm run app:dev` and enter
`http://127.0.0.1:8000` as the instance.

## Common Tasks

### Change a Dependency

After adding, removing or updating an npm or cargo dependency, run
`npm run notices` and commit
`src-tauri/resources/THIRD_PARTY_NOTICES.txt` with the lock file. The script
reads the license files of the npm production packages (from `node_modules`)
and of the crates linked into the Windows build (through `cargo metadata`),
including those of the code a crate vendors in subdirectories.

A package that publishes no license file stops it: copy the project's own
license text into `scripts/notices/texts/` and name it under
`withoutLicenseFile` in `scripts/notices/components.json`. What is not a
package (the speech models and DLLs, the fonts, the libraries compiled into
the DLLs, the Rust standard library) is listed by hand in that file and in
`src/features/settings/thirdPartyNotices.ts`; check it when the sherpa-onnx
version changes.

### Use a New or Changed API Field

The platform owns the contract, so the change starts there.

1. Change `rest_api/openapi/v1.yaml` in the platform repo and commit it.
2. Here: `npm run contract:sync`.
3. Fix what `npm run typecheck` reports, and update the mock
   (`src/mocks/handlers.ts`, `fixtures.ts`).

Never edit `contract/openapi.yaml` or `src/api/generated/` by hand.

### Add a View

1. Create `src/features/<view>/` with the view and its test.
2. Add the route in `src/app/router.tsx` and the entry in `AppShell.tsx`.
3. Hide it while its feature switch in `ClientConfig.features` is off.
4. Fetch with TanStack Query; add the query key in `src/app/queryClient.ts`.
5. Put strings in both locale files (below).

### Add a Native Command

1. Write the logic in a module in `src-tauri/src/` and a thin command in
   `commands.rs`; errors are `AppError` (`{code, message}`), no `unwrap()`.
2. Register it in `lib.rs` and list it in `build.rs`.
3. Grant it in the window's capability (`src-tauri/capabilities/*.json`);
   grant small windows as little as possible.
4. Expose it in `src/platform/bridge.ts`, implement it in `tauri.ts` (or
   the area's `tauri*.ts`) and in the browser stand-in (`browser.ts` or a
   `fake*.ts`), so `dev:mock` and tests keep working.

### Add a String

Add the same key to `src/i18n/locales/de.json` and `en.json`, with the same
placeholders; `src/i18n/locales.test.ts` checks it. The wording rules are in
[.claude/rules/i18n.md](../.claude/rules/i18n.md).

### Keep a Value Between Starts

Use the core's store ([architecture: Local Data](architecture.md#local-data)).

## Testing

- **Unit tests** for pure logic, next to the code (`*.test.ts`).
- **View tests** render the app against the mock platform with
  `src/test/renderApp.tsx` and find elements by role and name, as a screen
  reader would. `accentButtons` (`src/test/accent.ts`) finds the view's main
  action by its color.
- **Rust tests** with `npm run rust:test`.

## Troubleshooting

| Problem                                         | Fix                                                                    |
| ----------------------------------------------- | ---------------------------------------------------------------------- |
| `npm ci` crashes with `reading 'edgesOut'`      | You are on Node 23. Use Node 24 (`.nvmrc`).                            |
| Vitest fails every file on Windows              | Open the folder with an upper-case drive letter (`C:\…`, not `c:\…`).  |
| `contract:check` fails                          | Run `npm run contract:gen` (or `contract:sync`) and commit the result. |
| The build cannot download sherpa-onnx (offline) | See [building.md](building.md#dictation-libraries).                    |
| A sherpa-onnx hash mismatch                     | Delete `src-tauri/target/sherpa-onnx-prebuilt/` and build again.       |
| The app shows „Zugriff verweigert“ / 426        | The instance has the Desktop App off, or wants a newer app version.    |
