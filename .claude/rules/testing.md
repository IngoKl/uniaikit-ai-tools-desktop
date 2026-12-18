---
paths:
  - "**/*.test.ts"
  - "**/*.test.tsx"
  - "src/test/**"
  - "src/mocks/**"
  - "vite.config.ts"
---

# Testing

```bash
npm run test          # Vitest (jsdom), once
npm run test:watch
npm run rust:test     # cargo test in src-tauri/
```

- Tests sit next to the code. Pure logic: unit tests. Views: render through
  `src/test/renderApp.tsx` (`renderApp({path, signedIn})`, or
  `renderInstanceSetup()` for first start) and drive by roles and names, as
  Narrator would.
- The mock platform is MSW (`src/mocks/handlers.ts`), the same handlers in
  the browser (`npm run dev:mock`, any origin) and in tests
  (`https://platform.mock`). A test that needs another answer uses
  `mockServer.use(...)`; unhandled requests fail the test.
- Fixtures (`src/mocks/fixtures.ts`) are typed against the contract; a
  contract change shows up there as a compile error.
- `restart` and `fetch` are injected into the browser bridge; assert on them
  instead of reloading.
- **Every test file fails** with "Cannot read properties of undefined
  (reading 'config')" or "Vitest failed to find the runner": the working
  directory has a lower-case drive letter (`c:\…`; Node's `process.cwd()`
  shows it). Vitest then loads its runner under two path spellings. The
  Bash tool and cmd keep `c:\`; PowerShell and `cd` in Bash normalize to
  `C:\`. Run `cd "$PWD"` (Bash) or use PowerShell; the config cannot fix it,
  Vitest fixes its paths before reading it.
- Vitest keeps its own cache (`node_modules/.vite-test`), apart from the
  dev server's `node_modules/.vite`.
- Rust tests: pure functions (`read_config`, `parse_platform_url`, PKCE,
  OAuth errors) and the loopback listener over real TCP. Use `MemoryStore`,
  never the real Credential Manager.
