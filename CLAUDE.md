@AGENTS.md

# Claude Code

Claude-specific additions to [AGENTS.md](AGENTS.md), which holds the rules.

## Rules that load by path

[.claude/rules/](.claude/rules/) holds one file per area with a `paths:`
frontmatter list. Claude Code loads a file when Read, Edit or Write touches a
matching path:

| Rule                                                   | Area                                                          |
| ------------------------------------------------------ | ------------------------------------------------------------- |
| [contract.md](.claude/rules/contract.md)               | The API contract, generated client, HTTP layer, SSE           |
| [rust-core.md](.claude/rules/rust-core.md)             | `src-tauri/`: commands, errors, auth, instances, capabilities |
| [platform-bridge.md](.claude/rules/platform-bridge.md) | `src/platform/`: Tauri bridge and the browser stand-in        |
| [ui.md](.claude/rules/ui.md)                           | Views and components: Fluent, theme, layout, accessibility    |
| [i18n.md](.claude/rules/i18n.md)                       | Strings and wording                                           |
| [testing.md](.claude/rules/testing.md)                 | Vitest, the mock platform, Rust tests                         |

When you work on an area and its rule did not load, read it.

## Agents

Project agents live in [.claude/agents/](.claude/agents/). Harness agents
(`Explore`, `Plan`, `general-purpose`) are also available.

| Task                                                   | Agent                   | Model |
| ------------------------------------------------------ | ----------------------- | ----- |
| Review a change before it is called done               | `code-reviewer`         | Opus  |
| Tokens, IPC, CSP, untrusted output, instance isolation | `security-reviewer`     | Opus  |
| WCAG 2.2 / BITV, Narrator, keyboard                    | `accessibility-checker` | Fable |
| Tests for a change                                     | `tester`                | Fable |

Reviewers report and do not edit. Do not delegate reading a known file, one
command or anything finishable in a few steps.

## Hooks

`.claude/settings.json` wires three hooks, all Node scripts in
`.claude/hooks/` (Node is already a prerequisite; no other runtime needed):

- `session_start.mjs` at session start: Node version against `.nvmrc`,
  missing or stale `node_modules`, a lower-case drive letter in the working
  directory (breaks Vitest), and whether `contract/openapi.yaml` still
  matches the platform repo's committed contract.
- `format_on_edit.mjs` after every Edit/Write: Biome on TS/TSX/JS/JSON/CSS and
  Markdown files (not `.claude/**/*.md`: Biome breaks their frontmatter),
  `rustfmt` on Rust files; remaining findings come back as context. A change
  to `contract/openapi.yaml` gets a reminder that the platform owns it.
- `git_guard.mjs` before every Bash call: refuses `git stash`, asks before a
  force push or a forced branch delete.

None of them replaces `npm run check`.

## Permissions

`.claude/settings.json` holds the shared rules:

- **Allowed:** `npm run …`, `npm ci`, Biome, Vitest, tsc, cargo
  check/test/clippy/fmt, and read-only git, including on the platform repo.
- **Asks first:** editing `contract/openapi.yaml`, changing dependencies,
  `npm publish`, push, and git commands that discard work.
- **Refused:** editing `src/api/generated/`, `git stash`, reading or editing
  `.env`, `.env.local` and `.env.*.local` (`.env.example` stays readable).

## Local settings

Host-specific permission rules (PowerShell, Windows paths) belong in
`.claude/settings.local.json`, which git ignores;
[.claude/settings.local.example.json](.claude/settings.local.example.json) is a
starting point.
