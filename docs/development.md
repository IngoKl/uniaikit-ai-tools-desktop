# Development guide

How to make everyday changes. Setup and scripts are in the
[README](../README.md); how the app is built is in
[architecture.md](architecture.md).

## The loop

1. Run the UI against the mock platform: `npm run dev:mock`
   (http://localhost:1430). „Im Browser anmelden“ signs in at once.
2. Work with `npm run test:watch` open.
3. Look at UI changes in light and dark.
4. Before you call it done: `npm run check`.

For the real app against a local platform, start the platform's
`runserver` on port 8000, run `npm run app:dev` and enter
`http://127.0.0.1:8000` as the instance.

## Common tasks

### Use a new or changed API field

The platform owns the contract, so the change starts there.

1. Change `rest_api/openapi/v1.yaml` in the platform repo and commit it.
2. Here: `npm run contract:sync`.
3. Fix what `npm run typecheck` reports, and update the mock
   (`src/mocks/handlers.ts`, `fixtures.ts`).

Never edit `contract/openapi.yaml` or `src/api/generated/` by hand.

### Add a view

1. Create `src/features/<view>/` with the view and its test.
2. Add the route in `src/app/router.tsx` and the entry in `AppShell.tsx`.
3. Hide it while its feature switch in `ClientConfig.features` is off.
4. Fetch with TanStack Query; add the query key in `src/app/queryClient.ts`.
5. Put strings in both locale files (below).

### Add a native command

1. Write the logic in a module in `src-tauri/src/` and a thin command in
   `commands.rs`; errors are `AppError` (`{code, message}`), no `unwrap()`.
2. Register it in `lib.rs` and list it in `build.rs`.
3. Grant it in the window's capability (`src-tauri/capabilities/*.json`);
   grant small windows as little as possible.
4. Expose it in `src/platform/bridge.ts`, implement it in `tauri.ts` and in
   the browser stand-in (`browser.ts` or a `fake*.ts`), so `dev:mock` and
   tests keep working.

UI code never imports `@tauri-apps/*` outside `src/platform/`.

### Add a string

Add the same key to `src/i18n/locales/de.json` and `en.json`, with the same
placeholders (a test checks it). German uses „Du“.

### Keep a value between starts

Use the core's store (`store.rs`). From the web view only `settings.*`,
`nib.*` and `ui.*` keys work. Never store tokens or file contents. Values
are wiped on sign-out.

## Releases

Installed apps update from this repository's GitHub releases. Making a
release, the signing key and the GitHub secrets are in
[releasing.md](releasing.md).

## Testing

- **Unit tests** for pure logic, next to the code (`*.test.ts`).
- **View tests** render the app against the mock platform with
  `src/test/renderApp.tsx` and find elements by role and name, as a screen
  reader would.
- **Rust tests** with `npm run rust:test`.

## Troubleshooting

| Problem                                         | Fix                                                                              |
| ----------------------------------------------- | -------------------------------------------------------------------------------- |
| `npm ci` crashes with `reading 'edgesOut'`      | You are on Node 23. Use Node 24 (`.nvmrc`).                                      |
| Vitest fails oddly on Windows                   | Open the folder with an upper-case drive letter (`C:\…`, not `c:\…`).            |
| `contract:check` fails                          | Run `npm run contract:gen` (or `contract:sync`) and commit the result.           |
| The build cannot download sherpa-onnx (offline) | Download the archive, check its hash and set `SHERPA_ONNX_ARCHIVE_DIR` (README). |
| A sherpa-onnx hash mismatch                     | Delete `src-tauri/target/sherpa-onnx-prebuilt/` and build again.                 |
| The app shows „Zugriff verweigert“ / 426        | The instance has the desktop app off, or wants a newer app version.              |
