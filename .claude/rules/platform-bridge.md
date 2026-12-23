---
paths:
  - "src/platform/**"
---

# The Platform Bridge (`src/platform/`)

The only place that may import `@tauri-apps/*`. `PlatformBridge`
(`bridge.ts`) is everything the UI needs from the machine: app info, fetch,
auth, instance choice, saving files (`files`: choose a target, write it
once, reveal it in Explorer), folders for tools that take files
(`toolFolders`; stand-in `fakeToolFolders.ts`), opening links and the
installed license texts.

- `tauri.ts` calls the core's commands; `COMMANDS` mirrors
  `src-tauri/src/commands.rs`.
- `browser.ts` stands in for the core in `npm run dev:mock` and in tests:
  fake sign-in in session storage, the chosen instance in session storage,
  `restart` injectable. Saving has no dialog there: `chooseSaveFormat`
  stands in for the person's choice (default: the first format, `null`
  cancels) and `saveFile` for the write (default: a browser download; tests
  get a `vi.fn()` from `renderApp`). It must behave like the core where the UI can tell
  the difference: same error codes (`{code, message}`), same address rules
  (`instanceAddress.ts` mirrors `config.rs`, with the same test cases).
- `VITE_PLATFORM_URL` locks the browser build to one instance, like
  `UNIAIKIT_PLATFORM_URL` locks the app.
- Errors from either side are `BridgeError` (`isBridgeError`); word them with
  `instanceErrorMessage` / `signInErrorMessage` / `errorMessage` in
  `src/lib/errorMessage.ts`.
