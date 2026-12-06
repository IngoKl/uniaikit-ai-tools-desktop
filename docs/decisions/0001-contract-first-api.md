# 0001 · Contract-first API with a generated client

Status: Accepted (2026-12-06)

## Context

The app and the platform are separate repos built in parallel by different
people. The spec makes the OpenAPI file the contract. The platform's REST API
is plain Django (no DRF, no schema generator).

## Decision

- `contract/openapi.yaml` (OpenAPI 3.1) is written by hand and agreed with the
  platform team before either side builds an endpoint.
- The canonical copy moves to the platform repo (`rest_api/openapi/v1.yaml`,
  served at `/api/v1/openapi.yaml`), where contract tests check real
  responses against it. This repo then syncs from it.
- The client's types are generated with `openapi-typescript`; calls go
  through `openapi-fetch`. Generated code is committed and CI checks it is fresh.
- The app builds against a mock platform (MSW) until the server exists.

## Consequences

- A contract change shows up as type errors wherever the client must follow.
- Shapes the generator cannot express (SSE payloads) are described as schemas
  (`RunEvent*`) and checked at runtime by small guards in `api/runEvents.ts`.
- Mock fixtures are typed against the contract, so they drift loudly, not silently.
