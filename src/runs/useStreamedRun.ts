/**
 * Starts a run and follows its event stream: the shape every long piece of
 * work has (everything long is a run), tool runs and chat turns alike.
 *
 * The caller's `begin` makes the request that answers 202 with the run; the
 * hook then reads `events_url` until `done`. Leaving the view aborts the
 * stream; the run itself continues on the server.
 *
 * `cancel` stops the run on the server (`cancelRun`). Asked before the
 * server answered `begin`, it lets that request finish and cancels the run
 * as soon as its id is known: aborting the request would leave a run the
 * server may already have accepted running, and charged.
 */
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useReducer, useRef } from "react";
import { unwrap } from "@/api/client";
import { isApiError } from "@/api/errors";
import { readRunEvents } from "@/api/runEvents";
import type { Run, RunEventToolRequest } from "@/api/types";
import { queryKeys } from "@/app/queryClient";
import { useServices } from "@/app/services";
import { initialRunState, type RunError, runReducer } from "./runState";

export function toRunError(error: unknown): RunError {
  if (isApiError(error)) return { code: error.code, message: error.detail };
  return { code: "unknown", message: "" };
}

function isAbort(error: unknown, signal: AbortSignal): boolean {
  return signal.aborted || (error instanceof DOMException && error.name === "AbortError");
}

export interface StreamedRunOptions {
  /** Called once the run has ended (or failed after it was accepted); not when aborted. */
  onSettled?: (runId: string | null) => void;
  /**
   * Runs a `tool_request` of the run (local folders). Called
   * without waiting, so the stream keeps reading while the call runs; `note`
   * adds a line to the run's activity.
   */
  onToolRequest?: (
    request: RunEventToolRequest,
    runId: string,
    note: (text: string) => void,
  ) => Promise<void>;
}

export function useStreamedRun(options: StreamedRunOptions = {}) {
  const { api, http, appInfo } = useServices();
  const queryClient = useQueryClient();
  const [state, dispatch] = useReducer(runReducer, initialRunState);
  const controllerRef = useRef<AbortController | null>(null);
  const runIdRef = useRef<string | null>(null);
  /** The current start; `cancelWanted` once `cancel` came before its run id. */
  const attemptRef = useRef<{ cancelWanted: boolean } | null>(null);
  const onSettledRef = useRef(options.onSettled);
  onSettledRef.current = options.onSettled;
  const onToolRequestRef = useRef(options.onToolRequest);
  onToolRequestRef.current = options.onToolRequest;

  useEffect(() => () => controllerRef.current?.abort(), []);

  const start = useCallback(
    async (begin: (signal: AbortSignal) => Promise<Run>) => {
      controllerRef.current?.abort();
      const controller = new AbortController();
      controllerRef.current = controller;
      runIdRef.current = null;
      const attempt = { cancelWanted: false };
      attemptRef.current = attempt;
      // The request that creates the run is aborted with the stream, except
      // after a cancel: then it finishes, so the run can be canceled.
      const beginController = new AbortController();
      controller.signal.addEventListener("abort", () => {
        if (!attempt.cancelWanted) beginController.abort(controller.signal.reason);
      });
      dispatch({ type: "start" });
      // Credits moved and the run lists changed.
      const invalidateRunQueries = () => {
        void queryClient.invalidateQueries({ queryKey: queryKeys.runs });
        void queryClient.invalidateQueries({ queryKey: queryKeys.me });
      };
      let accepted = false;

      try {
        const run = await begin(beginController.signal);
        if (attempt.cancelWanted) {
          await unwrap(
            api.POST("/api/v1/runs/{run_id}/cancel/", { params: { path: { run_id: run.id } } }),
          ).catch(() => {});
          invalidateRunQueries();
          return;
        }
        accepted = true;
        runIdRef.current = run.id;
        dispatch({ type: "accepted", runId: run.id });

        const url = new URL(run.events_url, `${appInfo.platformUrl}/`).toString();
        const note = (text: string) => dispatch({ type: "localActivity", text });
        for await (const event of readRunEvents({ http, url, signal: controller.signal })) {
          dispatch({ type: "event", event });
          if (event.type === "tool_request") {
            // Leaving the view does not stop a call already running: the turn waits for it.
            void onToolRequestRef.current?.(event, run.id, note).catch(() => {});
          }
        }
      } catch (error) {
        if (attempt.cancelWanted || isAbort(error, controller.signal)) {
          // Leaving the view stops only the reading: a run the server accepted
          // goes on and is charged, so balance and run list still go stale.
          if (accepted) invalidateRunQueries();
          return;
        }
        dispatch({ type: "failed", error: toRunError(error) });
      }
      invalidateRunQueries();
      onSettledRef.current?.(runIdRef.current);
    },
    [api, http, appInfo.platformUrl, queryClient],
  );

  /** Asks the server to stop; the stream then ends with `error{canceled}` and `done`. */
  const cancel = useCallback(async () => {
    const runId = runIdRef.current;
    if (runId === null) {
      if (attemptRef.current !== null) attemptRef.current.cancelWanted = true;
      controllerRef.current?.abort();
      dispatch({ type: "event", event: { type: "done", status: "canceled" } });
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
