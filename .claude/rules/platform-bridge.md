---
paths:
  - "src/platform/**"
---

# The platform bridge (`src/platform/`)

The only place that may import `@tauri-apps/*`. `PlatformBridge`
(`bridge.ts`) is everything the UI needs from the machine: app info, fetch,
auth, instance choice, opening links.

- `tauri.ts` calls the core's commands; `COMMANDS` mirrors
  `src-tauri/src/commands.rs`.
- `browser.ts` stands in for the core in `npm run dev:mock` and in tests:
  fake sign-in in session storage, the chosen instance in session storage,
  `restart` injectable. It must behave like the core where the UI can tell
  the difference: same error codes (`{code, message}`), same address rules
  (`instanceAddress.ts` mirrors `config.rs`, with the same test cases).
- `VITE_PLATFORM_URL` locks the browser build to one instance, like
  `UNIAIKIT_PLATFORM_URL` locks the app.
- Errors from either side are `BridgeError` (`isBridgeError`); word them with
  `instanceErrorMessage` / `errorMessage` in `src/lib/errorMessage.ts`.
