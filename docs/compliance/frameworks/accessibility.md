# Accessibility

Audience: Operators and compliance officers
Status: Core document
Primary source files: `.claude/rules/ui.md`, `.claude/agents/accessibility-checker.md`, `src/app/theme.ts`, `src/app/brand.ts`, `src/app/motion.ts`, `src/features/desktopAgent/`, `src-tauri/src/screen_agent/pill.rs`
Last verified: 2026-12-21

The Desktop App is a Windows program, not a web page. Which accessibility law
binds a deployment depends on who runs it and on whether the law covers a
program of this kind. The platform's
[Accessibility Law](../../../../uniaikit-ai-tools/docs/compliance/frameworks/accessibility.md)
and [WCAG](../../../../uniaikit-ai-tools/docs/compliance/frameworks/wcag.md)
pages state the target and the measures for the platform; this page records
what the app's repository provides.

## What the App Provides

| Measure                                                                                                                                                                                                                               | Source                                                                              |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Fluent UI v9 controls, which carry keyboard handling, focus and screen-reader roles; the rule is to prefer Fluent components and semantic elements                                                                                    | `AGENTS.md`, `.claude/rules/ui.md`                                                  |
| An accessible name on every control that contains its visible label; groups as `fieldset` with `legend`; progress and the arrival of a result in a `role="status"` region, errors as `role="alert"`                                   | `.claude/rules/ui.md`                                                               |
| Three themes that follow Windows: light, dark and high contrast (black, white and a yellow accent, square corners, no shadows)                                                                                                        | `src/app/theme.ts`, `src/app/brand.test.ts`                                         |
| Under a Windows contrast theme, which paints every background alike, a bar marks the open chat and the open meeting in their lists                                                                                                    | `src/components/currentEntryBar.ts`                                                 |
| Contrast checks on the instance's primary color, which the app adjusts where it misses contrast                                                                                                                                       | `src/app/brand.ts`                                                                  |
| The picked tool in the quick bar and the open recording have a bar at their start, in Windows' contrast themes an outline                                                                                                             | `src/components/rowMark.ts`                                                         |
| Ctrl and plus, minus or the mouse wheel zoom the main window and the quick bar; only the view and the rail's groups scroll, never the window                                                                                          | `src-tauri/tauri.conf.json`, `src-tauri/src/quick_bar.rs`, `src/app/AppShell.tsx`   |
| The icons of the narrow navigation rail have their names in tooltips, for the mouse and the keyboard                                                                                                                                  | `src/app/AppShell.tsx`                                                              |
| When a navigation takes the focused element away, the title of the view that opened takes the focus                                                                                                                                   | `src/app/viewFocus.ts`                                                              |
| Reduced motion keeps a fade and drops the travel                                                                                                                                                                                      | `src/app/motion.ts`                                                                 |
| Nibdive's confirmation can be answered from the keyboard (Ctrl+Alt+Y, Ctrl+Alt+N); the pill has a polite and an assertive live region; the pill moves the focus to the outcome's first control after a task; the ink is `aria-hidden` | `src/features/desktopAgent/AgentPill.tsx`, `src/features/desktopAgent/AgentInk.tsx` |
| The KI-Chat's question before it changes files is read out from a `role="status"` region; when its card goes, the message box takes the focus                                                                                         | `src/features/chats/ConversationPane.tsx`, `src/features/chats/ApprovalCard.tsx`    |
| A project reviewer for WCAG 2.2 AA and BITV 2.0 (Narrator, keyboard, focus, contrast, reduced motion, 200 % zoom), run after a UI change                                                                                              | `.claude/agents/accessibility-checker.md`                                           |

## Gaps

### Open Items

- No accessibility statement for the app and no feedback channel in it for the
  statement the law requires. The platform's statement is described on the
  platform's page linked above.
- No recorded test result: the reviewer runs during a change; the repository
  holds no conformance report, no automated accessibility test in
  `.github/workflows/ci.yml` and no Narrator test log.
- No app-specific WCAG page exists although the app has its own UI; the measures
  above are its only record. The platform's page covers the web UI.
- The pill is not focusable while Nibdive works, so a click never takes the
  focus from the program being operated; the confirmation shortcuts exist only
  while a confirmation is pending (`src-tauri/src/screen_agent/pill.rs`).

### Operator Checks

- Operator decision needed: whether the instance's accessibility statement
  covers the app ([Operator Decisions](../operator-privacy-notice/decisions.md#local-data)).

## Deep Dives

No deep dive exists for this standard.

## Related Docs

- [Architecture: Nibdive](../../architecture.md#nibdive)
