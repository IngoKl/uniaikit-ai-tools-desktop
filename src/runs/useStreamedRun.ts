/**
 * Starts a run and follows its event stream: the shape every long piece of
 * work has (everything long is a run), tool runs and chat turns alike.
 *
 * The caller's `begin` makes the request that answers 202 with the run; the
 * hook then reads `events_url` until `done`. Leaving the view aborts the
 * stream; the run itself continues on the server. A run that needs this app
 * to go on (local folders) can keep its stream instead (`onLeave`).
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
import {
  initialRunState,
  type RunAction,
  type RunError,
  type RunState,
  runReducer,
} from "./runState";

/** The run error code for a local tool call whose answer could not be delivered. */
export const TOOL_RESULT_FAILED = "tool_result_failed";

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
  /** Called instead of `stop` when the view is left after a start; `stop` aborts the stream. */
  onLeave?: (stop: () => void) => void;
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
  const onLeaveRef = useRef(options.onLeave);
  onLeaveRef.current = options.onLeave;

  useEffect(
    () => () => {
      const controller = controllerRef.current;
      if (controller === null) return;
      const stop = () => controller.abort();
      if (onLeaveRef.current) onLeaveRef.current(stop);
      else stop();
    },
    [],
  );

  /**
   * Runs `begin` and follows the run. Resolves with the run's state when it
   * ended, folded alongside what the view shows, so a caller that runs
   * several in a row (a folder of files, in parts) can act on each outcome.
   */
  const start = useCallback(
    async (begin: (signal: AbortSignal) => Promise<Run>): Promise<RunState> => {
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
      let folded = runReducer(initialRunState, { type: "start" });
      const emit = (action: RunAction) => {
        folded = runReducer(folded, action);
        dispatch(action);
      };
      emit({ type: "start" });
      // Credits moved and the run lists changed.
      const invalidateRunQueries = () => {
        void queryClient.invalidateQueries({ queryKey: queryKeys.runs });
        void queryClient.invalidateQueries({ queryKey: queryKeys.me });
      };
      let accepted = false;
      const tool = { failed: false };

      try {
        const run = await begin(beginController.signal);
        if (attempt.cancelWanted) {
          await unwrap(
            api.POST("/api/v1/runs/{run_id}/cancel/", { params: { path: { run_id: run.id } } }),
          ).catch(() => {});
          invalidateRunQueries();
          return folded;
        }
        accepted = true;
        runIdRef.current = run.id;
        emit({ type: "accepted", runId: run.id });

        const url = new URL(run.events_url, `${appInfo.platformUrl}/`).toString();
        // A call can outlive its turn (it runs while the stream is read, and
        // leaving the view does not stop it): its note belongs to this start
        // only, never to the next turn's activity.
        const note = (text: string) => {
          if (attemptRef.current === attempt) emit({ type: "localActivity", text });
        };
        // The turn waits for a tool call's answer: when running the call fails
        // outright, nothing will ever come, so stop following the run.
        let reading = true;
        const onToolFailed = () => {
          if (!reading || attemptRef.current !== attempt || controller.signal.aborted) return;
          tool.failed = true;
          controller.abort();
        };
        try {
          for await (const event of readRunEvents({ http, url, signal: controller.signal })) {
            emit({ type: "event", event });
            if (event.type === "tool_request") {
              void onToolRequestRef.current?.(event, run.id, note).catch(onToolFailed);
            }
          }
        } finally {
          reading = false;
        }
      } catch (error) {
        if (tool.failed && attemptRef.current === attempt) {
          emit({ type: "failed", error: { code: TOOL_RESULT_FAILED, message: "" } });
          invalidateRunQueries();
          onSettledRef.current?.(runIdRef.current);
          return folded;
        }
        if (attempt.cancelWanted || isAbort(error, controller.signal)) {
          // Leaving the view stops only the reading: a run the server accepted
          // goes on and is charged, so balance and run list still go stale.
          if (accepted) invalidateRunQueries();
          return folded;
        }
        emit({ type: "failed", error: toRunError(error) });
      }
      invalidateRunQueries();
      onSettledRef.current?.(runIdRef.current);
      return folded;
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
    controllerRef.current = null;
    attemptRef.current = null;
    runIdRef.current = null;
    dispatch({ type: "reset" });
  }, []);

  return { state, start, cancel, reset };
}
