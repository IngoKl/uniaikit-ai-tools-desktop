# Accessibility

Audience: Operators and compliance officers
Status: Current implementation
Primary source files: `.claude/rules/ui.md`, `.claude/agents/accessibility-checker.md`, `src/app/theme.ts`, `src/app/motion.ts`, `src/features/desktopAgent/`, `docs/architecture.md`
Last verified: 2026-12-21

The Desktop App is a Windows program, not a web page. Which accessibility law
binds a deployment depends on who runs it and on whether the law covers a
program of this kind; the platform's
[Accessibility Law](../../../../uniaikit-ai-tools/docs/compliance/frameworks/accessibility.md)
and [WCAG](../../../../uniaikit-ai-tools/docs/compliance/frameworks/wcag.md)
pages state the target and the measures for the platform. This page records what
the app's repository provides and holds.

## What the App Provides

| Measure                                                                                                                                                                                                                                                                    | Where                                                                                       |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Fluent UI v9 controls, which carry keyboard handling, focus and screen-reader roles                                                                                                                                                                                        | The UI library; the rule is to prefer Fluent components and semantic elements (`AGENTS.md`) |
| An accessible name on every control that contains its visible label; groups as `fieldset` with `legend`; progress in a `role="status"` region, errors as `role="alert"`                                                                                                    | `.claude/rules/ui.md`; tests query by role and name                                         |
| Three themes that follow Windows: light, dark and high contrast, which is black, white and yellow with square corners and no shadows                                                                                                                                       | `src/app/theme.ts`, `src/app/brand.test.ts`                                                 |
| Contrast checks on the instance's primary color, which the app adjusts where it misses contrast                                                                                                                                                                            | `src/app/brand.ts` and its tests                                                            |
| Reduced motion keeps a fade and drops the travel                                                                                                                                                                                                                           | `src/app/motion.ts`                                                                         |
| Nibdive's confirmation can be answered from the keyboard (Ctrl+Alt+Y, Ctrl+Alt+N), announced assertively; after a task the pill moves the focus to the outcome's first control; the ink is `aria-hidden` and its texts reach screen readers through the pill's live region | [architecture: Nibdive](../../architecture.md#nibdive)                                      |
| A project reviewer for WCAG 2.2 AA and BITV 2.0 checks (Narrator, keyboard, focus, contrast, reduced motion, 200 % zoom) after a UI change                                                                                                                                 | `.claude/agents/accessibility-checker.md`                                                   |

## What the Repository Does Not Hold

- **No accessibility statement** for the app and no feedback channel in it
  that the law's statement requires. The platform's statement is edited at
  `/admin-panel/legal-documents/` and shown at `/accessibility/`; whether it
  covers the app is an
  [operator decision](../operator-privacy-notice/decisions.md#local-data).
- **No recorded test result.** The reviewer is a check done during a change;
  there is no stored conformance report, no automated accessibility test run in
  CI and no Narrator test log.
- **Known limits by design.** The pill is not focusable while Nibdive works
  (so a click never takes the focus from the program being operated); the
  confirmation shortcuts exist only while a confirmation is pending.
