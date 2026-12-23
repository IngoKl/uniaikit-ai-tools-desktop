/**
 * Starts a run and follows its event stream: the shape every long piece of
 * work has (everything long is a run), tool runs and chat turns alike.
 *
 * The caller's `begin` makes the request that answers 202 with the run; the
 * hook then reads `events_url` until `done`. Leaving the view ends only the
 * reading: the run continues on the server, and a `begin` still on its way,
 * with the person's text and files, is let through. A run that needs this app
 * to go on (local folders) can go on being read instead (`onLeave`).
 *
 * `cancel` stops the run on the server (`cancelRun`). Asked before the
 * server answered `begin`, it lets that request finish and cancels the run
 * as soon as its id is known: aborting the request would leave a run the
 * server may already have accepted running, and charged. Either way the run is
 * over only when its stream says so. A cancel that did not reach the server
 * leaves the run as it is, with `cancelError`, so it can be stopped again.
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

/** The server's code for a run of a kind that cannot be stopped (a chat turn). */
const NOT_CANCELABLE = "run_not_cancelable";

export function toRunError(error: unknown): RunError {
  if (isApiError(error)) return { code: error.code, message: error.detail };
  return { code: "unknown", message: "" };
}

/** The server has no such run any more. */
function isGone(error: unknown): boolean {
  return isApiError(error) && error.status === 404;
}

function isAbort(error: unknown, signal: AbortSignal): boolean {
  return signal.aborted || (error instanceof DOMException && error.name === "AbortError");
}

/** One start of a run, from the request that creates it to the end of its stream. */
interface Attempt {
  /** Aborted when the run is put away: by `reset`, or by the next start. */
  controller: AbortController;
  /** `null` until the server accepted the run. */
  runId: string | null;
  /** `cancel` came before the run id. */
  cancelWanted: boolean;
  /** The view is gone; nobody reads the stream any more. */
  left: boolean;
  ended: boolean;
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
  /** Called instead of `stop` when the view is left after a start; `stop` ends the reading. */
  onLeave?: (stop: () => void) => void;
}

export function useStreamedRun(options: StreamedRunOptions = {}) {
  const { api, http, appInfo } = useServices();
  const queryClient = useQueryClient();
  const [state, dispatch] = useReducer(runReducer, initialRunState);
  /** The current start; `null` before the first one and after `reset`. */
  const attemptRef = useRef<Attempt | null>(null);
  const onSettledRef = useRef(options.onSettled);
  onSettledRef.current = options.onSettled;
  const onToolRequestRef = useRef(options.onToolRequest);
  onToolRequestRef.current = options.onToolRequest;
  const onLeaveRef = useRef(options.onLeave);
  onLeaveRef.current = options.onLeave;

  useEffect(
    () => () => {
      const attempt = attemptRef.current;
      if (attempt === null) return;
      const stop = () => {
        attempt.left = true;
        if (attempt.runId !== null) attempt.controller.abort();
      };
      if (onLeaveRef.current) onLeaveRef.current(stop);
      else stop();
    },
    [],
  );

  const requestCancel = useCallback(
    async (attempt: Attempt, runId: string) => {
      try {
        await unwrap(
          api.POST("/api/v1/runs/{run_id}/cancel/", { params: { path: { run_id: runId } } }),
        );
      } catch (error) {
        if (attemptRef.current !== attempt) return;
        const refused = isApiError(error) && error.code === NOT_CANCELABLE;
        dispatch({ type: "cancelFailed", error: refused ? null : toRunError(error) });
      }
    },
    [api],
  );

  /**
   * Runs `begin` and follows the run. Resolves with the run's state when it
   * ended, folded alongside what the view shows, so a caller that runs
   * several in a row (a folder of files, in parts) can act on each outcome.
   */
  const start = useCallback(
    async (begin: (signal: AbortSignal) => Promise<Run>): Promise<RunState> => {
      attemptRef.current?.controller.abort();
      const controller = new AbortController();
      const attempt: Attempt = {
        controller,
        runId: null,
        cancelWanted: false,
        left: false,
        ended: false,
      };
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
        // The view shows the current start only.
        if (attemptRef.current === attempt) dispatch(action);
      };
      emit({ type: "start" });
      // Credits moved and the run lists changed.
      const invalidateRunQueries = () => {
        void queryClient.invalidateQueries({ queryKey: queryKeys.runs });
        void queryClient.invalidateQueries({ queryKey: queryKeys.me });
      };
      const tool = { failed: false };

      try {
        const run = await begin(beginController.signal);
        attempt.runId = run.id;
        emit({ type: "accepted", runId: run.id });
        if (attempt.cancelWanted) void requestCancel(attempt, run.id);
        if (attempt.left || controller.signal.aborted) {
          // Nobody reads its stream here, but it runs and is in the person's list.
          invalidateRunQueries();
          return folded;
        }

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
          const events = readRunEvents({
            http,
            url,
            signal: controller.signal,
            onConnection: (lost) => emit({ type: "connection", lost }),
          });
          for await (const event of events) {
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
          onSettledRef.current?.(attempt.runId);
          return folded;
        }
        if (attempt.left || isAbort(error, controller.signal)) {
          // Leaving the view stops only the reading: a run the server accepted
          // goes on and is charged, so balance and run list still go stale.
          if (attempt.runId !== null) invalidateRunQueries();
          return folded;
        }
        if (attempt.runId !== null && !isGone(error)) {
          emit({ type: "lost", error: toRunError(error) });
        } else if (attempt.runId === null && attempt.cancelWanted) {
          // The request failed, so there is no run left to stop.
          emit({ type: "event", event: { type: "done", status: "canceled" } });
        } else {
          emit({ type: "failed", error: toRunError(error) });
        }
      } finally {
        attempt.ended = true;
      }
      invalidateRunQueries();
      onSettledRef.current?.(attempt.runId);
      return folded;
    },
    [http, appInfo.platformUrl, queryClient, requestCancel],
  );

  /** Asks the server to stop; the stream then ends with `error{canceled}` and `done`. */
  const cancel = useCallback(async () => {
    const attempt = attemptRef.current;
    if (attempt === null || attempt.ended) return;
    dispatch({ type: "canceling" });
    // Without an id yet, `start` sends the cancel as soon as there is one.
    if (attempt.runId === null) attempt.cancelWanted = true;
    else await requestCancel(attempt, attempt.runId);
  }, [requestCancel]);

  const reset = useCallback(() => {
    attemptRef.current?.controller.abort();
    attemptRef.current = null;
    dispatch({ type: "reset" });
  }, []);

  return { state, start, cancel, reset };
}
