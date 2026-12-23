/**
 * One turn of an assistant (`startAssistantTurn`, or the Lernbegleitung's
 * `startCheckin`): the request that answers 202 with an
 * `assistant_turn` run, then its stream
 * (`status` with `phase` `thinking`/`reading`, `activity`, `result` or
 * `error`, `done`). No `delta`: the answer arrives whole. Shared by Nib and
 * the Lernbegleitung; the caller keeps the transcript.
 */
import type { TFunction } from "i18next";
import { useCallback, useEffect, useRef } from "react";
import { type ApiClient, unwrap } from "@/api/client";
import type { AssistantResult, AssistantTurnRequest, Run } from "@/api/types";
import { interruptionText } from "@/runs/interruptionText";
import { isRunActive, type RunState } from "@/runs/runState";
import { useStreamedRun } from "@/runs/useStreamedRun";
import { type AssistantAnswer, readAnswer } from "./answer";

/** How a turn ended. */
export type TurnOutcome =
  | { kind: "answered"; answer: AssistantAnswer }
  /** Refused before a run existed (the error envelope's `code` and `detail`). */
  | { kind: "refused"; code: string; message: string }
  /** The run failed or was canceled without an answer. */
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

/** `startAssistantTurn` for `assistantKey` (open set: `nib`, `learning_assistant`): the run. */
export async function postAssistantTurn(
  api: ApiClient,
  assistantKey: string,
  body: AssistantTurnRequest,
  signal: AbortSignal,
): Promise<Run> {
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
}

/**
 * Starts turns: `begin` sends the request for `input` (it differs per
 * assistant: a turn, a check-in) and answers the run. `onFinished` is
 * called once per turn with how it ended, the input it was started with and
 * the raw `result.assistant` (for fields the shared reader leaves out); not
 * when the component is gone by then, so a transcript that exists only in
 * this app needs its turns in the shell (`nib/session.tsx`).
 */
export function useAssistantTurn<Input>(
  begin: (input: Input, signal: AbortSignal) => Promise<Run>,
  onFinished: (outcome: TurnOutcome, input: Input, assistant: AssistantResult | undefined) => void,
) {
  const run = useStreamedRun();
  const inputRef = useRef<{ input: Input } | null>(null);
  const beginRef = useRef(begin);
  beginRef.current = begin;
  const onFinishedRef = useRef(onFinished);
  onFinishedRef.current = onFinished;

  const outcome = turnOutcome(run.state);
  const assistant = run.state.result?.assistant;
  useEffect(() => {
    const started = inputRef.current;
    if (outcome === null || started === null) return;
    inputRef.current = null;
    onFinishedRef.current(outcome, started.input, assistant);
  }, [outcome, assistant]);

  const { start } = run;
  const send = useCallback(
    (input: Input) => {
      inputRef.current = { input };
      return start((signal) => beginRef.current(input, signal));
    },
    [start],
  );

  return {
    state: run.state,
    busy: isRunActive(run.state.phase),
    send,
    cancel: run.cancel,
    reset: run.reset,
  };
}

/** What a running turn is doing, for the polite status line; `null` once it ended. */
export function turnProgressText(t: TFunction, state: RunState, name: string): string | null {
  if (!isRunActive(state.phase)) return null;
  const interruption = interruptionText(t, state);
  if (interruption !== null) return interruption;
  if (state.progress?.label === "reading") {
    const step = state.activity.at(-1);
    return step === undefined ? t("assistants.status.reading", { name }) : step;
  }
  return t("assistants.status.thinking", { name });
}
