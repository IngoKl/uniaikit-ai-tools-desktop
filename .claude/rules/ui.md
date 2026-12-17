---
paths:
  - "src/app/**"
  - "src/components/**"
  - "src/features/**"
  - "src/auth/**"
  - "src/runs/**"
---

# Views and components

Fluent UI v9 controls, themed after the web app (docs/architecture.md#look-and-feel).

- **Theme** (`src/app/theme.ts`, `brand.ts`): warm paper page
  (`colorNeutralBackground2`) under card surfaces (`colorNeutralBackground1`),
  hairline `colorNeutralStroke2` borders, radii 6/8/12 px, Hanken Grotesk,
  Instrument Serif for page titles, Fraunces for the wordmark (fonts bundled
  in `src/assets/fonts/`). The primary comes from the instance
  (`createThemes(primary)`, contrast-checked); never hard-code a colour in a
  component, use `tokens.*`.
- **Building blocks:** `PageHeader` (serif h1, lead, actions), `Surface`
  (raised card; `useSurfaceStyles` for elements that need their own tag),
  `ToolIconChip`, `ErrorState`, `MarkdownView` (the only way model text is
  rendered), `ResultActions` (Kopieren, Als Datei speichern, credits; for
  tool results and chat answers alike), `visuallyHidden` for
  screen-reader-only text.
- **Layout:** the view sits on the main card in `AppShell`; nested panels are
  inset (`colorNeutralBackground3`), not raised again.
- **Griffel:** merge with `mergeClasses`; shorthands that Griffel types forbid
  (`borderColor`, …) go through `shorthands.*`.
- **Server state** in TanStack Query (keys in `src/app/queryClient.ts`);
  local state in components; nothing persisted in the web view.
- **Forms** are server-driven (`Tool.fields`, `src/components/toolForm/`);
  unknown field types fall back to text.
- **Accessibility:** accessible names on every control, visible label inside
  the accessible name, groups as `fieldset` + `legend`, live regions for
  progress (`role="status"`), errors as `role="alert"`. Motion respects
  `prefers-reduced-motion`.
- Check a visual change in the browser (`npm run dev:mock`, port 1430) in
  light and dark, wide and below 900 px.
