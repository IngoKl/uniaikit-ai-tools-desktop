# 0002 · React, Fluent UI v9, TanStack Query and Router

Status: Accepted (2026-12-06)

## Context

The spec asks for a TypeScript UI that opens instantly, follows Windows 11 in
light and dark, and works fully with keyboard and Narrator. The UI holds no
business rules; it renders server-driven forms and streams results.

## Decision

- **React 19** for the widest pool of contributors and tooling.
- **Fluent UI React v9**: Microsoft's implementation of Fluent 2, the design
  language of Windows 11, with accessibility built in. Brand colours via a
  custom brand ramp (`app/theme.ts`).
- **TanStack Query** for server state (caching, retries limited to network and
  5xx errors, invalidation after runs).
- **TanStack Router** (code-based routes, hash history) for type-safe routes.
- **i18next** with keys type-checked against `de.json`.

## Consequences

- One component library for every view; custom CSS only through Griffel
  (`makeStyles`) and Fluent tokens.
- The brand ramp is a placeholder until the platform's colour tokens are
  exported for the desktop. _(Superseded by [0005](0005-visual-design.md): the
  theme now follows the web app's tokens.)_
- The bundle is about 1.1 MB minified. It loads from disk, so this is
  acceptable for now; route-level code splitting is the lever if start-up
  time suffers.
