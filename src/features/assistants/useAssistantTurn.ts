/**
 * One turn of an assistant (`startAssistantTurn`, contract 1.2.0): the
 * request that answers 202 with an `assistant_turn` run, then its stream
 * (`status` with `phase` `thinking`/`reading`, `activity`, `result` or
 * `error`, `done`). No `delta`: the answer arrives whole. Shared by Nib and
 * the Lernbegleitung; the caller keeps the transcript.
 */
import type { TFunction } from "i18next";
import { useCallback, useEffect, useRef } from "react";
import { unwrap } from "@/api/client";
import type { AssistantTurnRequest } from "@/api/types";
import { useServices } from "@/app/services";
import { isRunActive, type RunState } from "@/runs/runState";
import { useStreamedRun } from "@/runs/useStreamedRun";
import { type AssistantAnswer, readAnswer } from "./answer";

/** How a turn ended. */
export type TurnOutcome =
  | { kind: "answered"; answer: AssistantAnswer }
  /** Refused before a run existed (the error envelope's `code` and `detail`). */
  | { kind: "refused"; code: string; message: string }
  /** The run failed or was cancelled without an answer. */
  | { kind: "failed"; code: string; message: string };

export function turnOutcome(state: RunState): TurnOutcome | null {
  if (isRunActive(state.phase) || state.phase === "idle") return null;
  if (state.phase === "succeeded" && state.result !== null) {
    return { kind: "answered", answer: readAnswer(state.result.assistant, state.result.markdown) };
  }
  const error = state.error ?? { code: state.phase, message: "" };
  return state.runId === null
    ? { kind: "refused", code: error.code, message: error.message }
    : { kind: "failed", code: error.code, message: error.message };
}

/**
 * Starts turns of `assistantKey` (open set: `nib`, `learning_assistant`).
 * `onFinished` is called once per turn with how it ended; not when the view
 * is left while the turn runs.
 */
export function useAssistantTurn(
  assistantKey: string,
  onFinished: (outcome: TurnOutcome, body: AssistantTurnRequest) => void,
) {
  const { api } = useServices();
  const run = useStreamedRun();
  const bodyRef = useRef<AssistantTurnRequest | null>(null);
  const onFinishedRef = useRef(onFinished);
  onFinishedRef.current = onFinished;

  const outcome = turnOutcome(run.state);
  useEffect(() => {
    const body = bodyRef.current;
    if (outcome === null || body === null) return;
    bodyRef.current = null;
    onFinishedRef.current(outcome, body);
  }, [outcome]);

  const { start } = run;
  const send = useCallback(
    (body: AssistantTurnRequest) => {
      bodyRef.current = body;
      return start(async (signal) => {
        const answer = await unwrap(
          api.POST("/api/v1/assistants/{assistant_key}/turns/", {
            params: {
              path: { assistant_key: assistantKey },
              header: { "Idempotency-Key": crypto.randomUUID() },
            },
            body,
            signal,
          }),
        );
        return answer.run;
      });
    },
    [api, assistantKey, start],
  );

  return {
    state: run.state,
    busy: isRunActive(run.state.phase),
    send,
    cancel: run.cancel,
  };
}

/** What a running turn is doing, for the polite status line; `null` once it ended. */
export function turnProgressText(t: TFunction, state: RunState, name: string): string | null {
  if (!isRunActive(state.phase)) return null;
  if (state.progress?.label === "reading") {
    const step = state.activity.at(-1);
    return step === undefined ? t("assistants.status.reading", { name }) : step;
  }
  return t("assistants.status.thinking", { name });
}
