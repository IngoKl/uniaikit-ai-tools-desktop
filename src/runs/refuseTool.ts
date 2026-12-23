import type { ApiClient } from "@/api/client";

/** Nibdive's tool and its literal grant (`SCREEN_ACT`, `SCREEN_GRANT` on the platform). */
export const SCREEN_ACT = "screen_act";
export const SCREEN_GRANT = "screen";

/**
 * Answers a `tool_request` this view must not run with `outcome: error`, so
 * the turn does not wait for it: a tool that is not the view's
 * (`unknown_tool`), or a folder the turn was not given (`grant_missing`).
 * Best effort.
 */
export async function refuseTool(
  api: ApiClient,
  runId: string,
  callId: string,
  code: "unknown_tool" | "grant_missing" = "unknown_tool",
): Promise<void> {
  const form = new FormData();
  form.set("call_id", callId);
  form.set("outcome", "error");
  form.set("error_code", code);
  await api
    .POST("/api/v1/runs/{run_id}/tool-results/", {
      params: { path: { run_id: runId } },
      body: { call_id: callId, outcome: "error" },
      bodySerializer: () => form,
    })
    .catch(() => {});
}
