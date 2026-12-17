---
paths:
  - "contract/**"
  - "src/api/**"
  - "scripts/*contract*"
  - "redocly.yaml"
---

# The API contract and the client

`contract/openapi.yaml` is a copy of the platform's
`rest_api/openapi/v1.yaml` (repo `../uniaikit-ai-tools`, served at
`GET /api/v1/openapi.yaml`). docs/architecture.md#the-contract.

- **Sync, don't edit.** `npm run contract:sync` copies the committed HEAD
  version (`scripts/sync-contract.mjs`; `UNIAIKIT_PLATFORM_REPO` points
  elsewhere) and runs `contract:gen`. A change is proposed to the platform
  team as a diff against their file; never as an edit here.
- `src/api/generated/schema.ts` is generated (openapi-typescript) and checked
  for freshness in CI (`npm run contract:check`). Never hand-edit it; Biome
  skips it.
- The contract is frozen at v1 (`1.0.0`): every operation has a server
  route (the platform's contract tests check both directions). Within v1 it
  only grows where an open set allows; the mock still has to model every
  error response the contract names.
- Type aliases for app code live in `src/api/types.ts`; import from there,
  not from the generated file.

## Wire rules the client relies on

- Envelope: success bodies carry `success: true`; errors are
  `{success: false, error, detail, ...extra}`. `ApiError`
  (`src/api/errors.ts`) carries `status`, `code`, `detail`,
  `retryAfterSeconds` (from the `Retry-After` header) and `extra`.
- `X-UniAiKit-Client` on every request (`clientHeaderValue` in
  `src/api/http.ts`); 426 `client_outdated`.
- `createHttp` adds token, client header and `Accept-Language`; on 401 it
  refreshes once (single-flight) and retries with the newer token.
- Runs answer 202 with `events_url`; `readRunEvents` (`src/api/runEvents.ts`)
  reads SSE frames with ids, resumes with `Last-Event-ID`, treats a clean
  close after a long connection (the server's ~120 s limit) as normal, stops
  after `done`. Unknown event types and `: keepalive` comments are ignored.
  A `429 too_many_streams` (a device holds only a few streams) is waited out
  for its `Retry-After` and retried within the reconnect budget.
- Only network errors and 5xx are retried by TanStack Query
  (`src/app/queryClient.ts`).
