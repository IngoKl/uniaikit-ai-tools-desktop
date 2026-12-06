---
name: recurring-mistakes
description: Mistakes found in earlier reviews of UniAiKit Desktop that are likely to recur; check each on a new change
metadata:
  type: project
---

Patterns seen in reviews (first noted 2026-12-06, Chats view, milestone 3):

- **Mock looser than the contract.** MSW handlers in `src/mocks/handlers.ts` accept what the contract refuses (e.g. `cancelRun` returned 200 for a `chat_turn`; contract says `409 run_not_cancellable`). Tests then pass against broken UI.
  **Why:** pending operations are built only against the mock, so the mock is the only check.
  **How to apply:** for every new call, read the operation's 4xx/409 responses and descriptions in `contract/openapi.yaml` and confirm the mock models them.

- **`query.isError` replacing data views.** A failed background refetch (polling, invalidation, window focus) sets `isError` while `data` stays; views that early-return `ErrorState` on `isError` blank out content that was fine.
  **How to apply:** look for `isError` checks without `data === undefined`.

- **Diffs bundle another session's work.** The checkout is shared (AGENTS.md); files can appear in `git status` mid-review. Scope the review to the files named in the task and mention strays.
