---
paths:
  - "src/app/**"
  - "src/components/**"
  - "src/features/**"
  - "src/auth/**"
  - "src/runs/**"
---

# Views and Components

Fluent UI v9 controls, themed after the web app (docs/architecture.md#look-and-feel).

- **The rules** are the family's: the meta repo's `design/experience/`
  (how a view behaves; the reviewer's questions), `design/visual-design/`
  and `design/language-design/`. Review a view against them.
- **Theme** (`src/app/theme.ts`, `brand.ts`): warm paper page
  (`colorNeutralBackground2`) under card surfaces (`colorNeutralBackground1`),
  hairline `colorNeutralStroke2` borders, radii 6/8/12 px, two-layer warm
  shadows, Hanken Grotesk, Instrument Serif for page titles (its italic for
  empty-state titles), Fraunces for the wordmark (fonts bundled in
  `src/assets/fonts/`). Three themes by `useThemeMode`: light, dark, high
  contrast. The primary comes from the instance (`createThemes(primary)`,
  contrast-checked); never hard-code a color in a component, use `tokens.*`.
  The values follow the platform's `tokens.css`: after `npm run tokens:sync`,
  `src/app/tokens.test.ts` names any value that drifted; change the theme,
  never `contract/tokens.css`.
- **Atmosphere** (`src/app/atmosphere.ts`): a surface of its own (a card, an inset,
  a tile, a panel) takes
  `backgroundImage: SURFACE_GRAIN`; the page grain, dots and glow belong to
  `AppShell`.
- **Motion** (`src/app/motion.ts`): compose `useMotionStyles()` (enter,
  fade, press, lift, draw, `staggerClass`) and `motion.*` timings; no
  keyframes or durations of a component's own. An entrance plays when a
  node mounts, never on a re-render.
- **Building blocks:** `PageHeader` (serif h1, lead, actions), `EmptyState`
  (sketch, italic title, one sentence, one action), `Surface`
  (raised card; `useSurfaceStyles` for elements that need their own tag),
  `ToolIconChip`, `ErrorState`, `MarkdownView` (the only way model text is
  rendered), `ResultActions` (Kopieren, Als Datei speichern, credits; for
  tool results and chat answers alike), `rowMark` (the open or picked row of a
  list), `visuallyHidden` for screen-reader-only text.
- **Layout:** the view sits on the main card in `AppShell`; nested panels are
  inset (`colorNeutralBackground3`), not raised again. The window never
  scrolls, only the rail's groups and the view; a box in the view that scrolls
  by itself keeps a `minHeight`. A grid of cards takes
  `minmax(min(100%, …px), 1fr)`, so that it fits a small or zoomed window.
- **Griffel:** merge with `mergeClasses`; shorthands that Griffel types forbid
  (`borderColor`, …) go through `shorthands.*`.
- **Server state** in TanStack Query (keys in `src/app/queryClient.ts`);
  local state in components; nothing persisted in the web view.
- **Forms** are server-driven (`Tool.fields`, `src/components/toolForm/`);
  unknown field types fall back to text.
- **Accessibility:** accessible names on every control, visible label inside
  the accessible name, groups as `fieldset` + `legend`, live regions for
  progress (`role="status"`), errors as `role="alert"`. Motion respects
  `prefers-reduced-motion` through `motion.ts`. A view's h1 takes
  `ref={viewTitle}` (`PageHeader` has it), so that it gets the focus when a
  navigation took the focused element away.
- Check a visual change in the browser (`npm run dev:mock`, port 1430) in
  light and dark, wide, below 900 px and at 320 × 240 px (the smallest window
  at 200 % zoom).
