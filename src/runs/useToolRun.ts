/**
 * Starts a tool run and follows its event stream.
 *
 * `POST /api/v1/runs/` answers 202 with the run at once; the hook then reads
 * `events_url` until `done`. Leaving the page aborts the stream (the run
 * itself continues on the server and shows up in Verlauf).
 */
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useReducer, useRef } from "react";
import { unwrap } from "@/api/client";
import { isApiError } from "@/api/errors";
import { readRunEvents } from "@/api/runEvents";
import { queryKeys } from "@/app/queryClient";
import { useServices } from "@/app/services";
import { initialRunState, type RunError, runReducer } from "./runState";

export type RunSource = "tool_page" | "quick_bar" | "watched_folder";

export interface ToolRunInput {
  toolId: string;
  text: string;
  fields: Record<string, unknown>;
  files: readonly File[];
  source: RunSource;
}

/** Builds the multipart body of `POST /api/v1/runs/` (contract: `CreateRunForm`). */
export function buildRunForm(input: ToolRunInput): FormData {
  const form = new FormData();
  form.set("tool_id", input.toolId);
  form.set("source", input.source);
  if (input.text.trim() !== "") form.set("text", input.text);
  form.set("fields", new Blob([JSON.stringify(input.fields)], { type: "application/json" }));
  for (const file of input.files) form.append("files", file, file.name);
  return form;
}

export function toRunError(error: unknown): RunError {
  if (isApiError(error)) return { code: error.code, message: error.detail };
  return { code: "unknown", message: "" };
}

function isAbort(error: unknown, signal: AbortSignal): boolean {
  return signal.aborted || (error instanceof DOMException && error.name === "AbortError");
}

export function useToolRun() {
  const { api, http, appInfo } = useServices();
  const queryClient = useQueryClient();
  const [state, dispatch] = useReducer(runReducer, initialRunState);
  const controllerRef = useRef<AbortController | null>(null);
  const runIdRef = useRef<string | null>(null);

  useEffect(() => () => controllerRef.current?.abort(), []);

  const start = useCallback(
    async (input: ToolRunInput) => {
      controllerRef.current?.abort();
      const controller = new AbortController();
      controllerRef.current = controller;
      runIdRef.current = null;
      dispatch({ type: "start" });

      try {
        const { run } = await unwrap(
          api.POST("/api/v1/runs/", {
            params: { header: { "Idempotency-Key": crypto.randomUUID() } },
            body: { tool_id: input.toolId },
            bodySerializer: () => buildRunForm(input),
            signal: controller.signal,
          }),
        );
        runIdRef.current = run.id;
        dispatch({ type: "accepted", runId: run.id });

        const url = new URL(run.events_url, `${appInfo.platformUrl}/`).toString();
        for await (const event of readRunEvents({ http, url, signal: controller.signal })) {
          dispatch({ type: "event", event });
        }
        void queryClient.invalidateQueries({ queryKey: queryKeys.runs });
        void queryClient.invalidateQueries({ queryKey: queryKeys.me });
      } catch (error) {
        if (isAbort(error, controller.signal)) return;
        dispatch({ type: "failed", error: toRunError(error) });
      }
    },
    [api, http, appInfo.platformUrl, queryClient],
  );

  /** Asks the server to stop; the stream then ends with `error{cancelled}` and `done`. */
  const cancel = useCallback(async () => {
    const runId = runIdRef.current;
    if (runId === null) {
      controllerRef.current?.abort();
      dispatch({ type: "event", event: { type: "done", status: "cancelled" } });
      return;
    }
    try {
      await unwrap(
        api.POST("/api/v1/runs/{run_id}/cancel/", { params: { path: { run_id: runId } } }),
      );
    } catch (error) {
      dispatch({ type: "failed", error: toRunError(error) });
    }
  }, [api]);

  const reset = useCallback(() => {
    controllerRef.current?.abort();
    runIdRef.current = null;
    dispatch({ type: "reset" });
  }, []);

  return { state, start, cancel, reset };
}
