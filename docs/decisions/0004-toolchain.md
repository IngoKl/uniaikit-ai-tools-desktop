# 0004 · Node 24 LTS, npm and Biome

Status: Accepted (2026-12-06)

## Context

On Node 23.10 with its bundled npm 11.4, `npm install` crashes with
`Cannot read properties of null (reading 'edgesOut')` while resolving the
peer set of `vitest@5` (an npm arborist bug; npm 11.21 has it too, npm 12
does not). Node 23 is an odd-numbered release and end-of-life. npm 12
requires Node `^22.22.2 || ^24.15.0 || >=26`.

## Decision

- The project targets **Node 24 LTS** (`.nvmrc`, `engines`), whose npm
  installs the tree cleanly.
- **npm** with a committed `package-lock.json` (`npm ci` in CI); no extra
  package manager to install.
- **Biome** for linting and formatting TypeScript, JSON and CSS (one fast
  tool, one config). YAML is linted by Redocly, Rust by clippy/rustfmt.

## Consequences

- Developers on Node 23 must upgrade (or run `npx npm@12 ci`) to install.
- The initial lockfile was produced with npm 12.2.3.
