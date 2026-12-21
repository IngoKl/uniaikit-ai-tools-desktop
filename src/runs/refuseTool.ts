import type { ApiClient } from "@/api/client";

/** Nibdive's tool and its literal grant (`SCREEN_ACT`, `SCREEN_GRANT` on the platform). */
export const SCREEN_ACT = "screen_act";
export const SCREEN_GRANT = "screen";

/**
 * Answers a `tool_request` this view must not run with `outcome: error`,
 * `error_code: unknown_tool`, so the turn does not wait for it. Best effort.
 */
export async function refuseTool(api: ApiClient, runId: string, callId: string): Promise<void> {
  const form = new FormData();
  form.set("call_id", callId);
  form.set("outcome", "error");
  form.set("error_code", "unknown_tool");
  await api
    .POST("/api/v1/runs/{run_id}/tool-results/", {
      params: { path: { run_id: runId } },
      body: { call_id: callId, outcome: "error" },
      bodySerializer: () => form,
    })
    .catch(() => {});
}
