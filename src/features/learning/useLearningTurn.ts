/**
 * The Lernbegleitung's turns: a message (`startAssistantTurn` with
 * `client_turn_id`, `thread` and the timer) or a check-in / Lerneinheit
 * opener (`startCheckin`). Both answer 202 with an `assistant_turn` run
 * that streams like any other (the shared `turnOutcome` reads how it ended).
 * The transcript stays on the server: once a turn ended, the caller reads
 * the history again.
 */
import { useCallback, useEffect, useRef } from "react";
import { unwrap } from "@/api/client";
import type { AssistantResult, AssistantTurnRequest, CheckinRequest } from "@/api/types";
import { useServices } from "@/app/services";
import { type TurnOutcome, turnOutcome } from "@/features/assistants/useAssistantTurn";
import { isRunActive } from "@/runs/runState";
import { useStreamedRun } from "@/runs/useStreamedRun";
import { LEARNING_KEY } from "./learning";

/** What the turn was, for the caller's follow-ups (a carried message, a pressed check-in). */
export type LearningTurnInput =
  | { kind: "message"; body: AssistantTurnRequest & { message: string; thread: string } }
  | { kind: "welcome"; body: AssistantTurnRequest & { thread: string } }
  | { kind: "checkin"; body: CheckinRequest & { thread: string } };

/**
 * `onFinished` gets how the turn ended, what it was, and the raw
 * `result.assistant` (its `message_id` and `page_moves`, which the shared
 * reader leaves out); not when the view is left while the turn runs.
 */
export function useLearningTurn(
  onFinished: (
    outcome: TurnOutcome,
    input: LearningTurnInput,
    assistant: AssistantResult | undefined,
  ) => void,
) {
  const { api } = useServices();
  const run = useStreamedRun();
  const inputRef = useRef<LearningTurnInput | null>(null);
  const onFinishedRef = useRef(onFinished);
  onFinishedRef.current = onFinished;

  const outcome = turnOutcome(run.state);
  const assistant = run.state.result?.assistant;
  useEffect(() => {
    const input = inputRef.current;
    if (outcome === null || input === null) return;
    inputRef.current = null;
    onFinishedRef.current(outcome, input, assistant);
  }, [outcome, assistant]);

  const { start } = run;
  const send = useCallback(
    (input: LearningTurnInput) => {
      inputRef.current = input;
      return start(async (signal) => {
        const header = { "Idempotency-Key": crypto.randomUUID() };
        if (input.kind === "checkin") {
          const answer = await unwrap(
            api.POST("/api/v1/assistants/learning_assistant/checkins/", {
              params: { header },
              body: input.body,
              signal,
            }),
          );
          return answer.run;
        }
        const answer = await unwrap(
          api.POST("/api/v1/assistants/{assistant_key}/turns/", {
            params: { path: { assistant_key: LEARNING_KEY }, header },
            body: input.body,
            signal,
          }),
        );
        return answer.run;
      });
    },
    [api, start],
  );

  return { state: run.state, busy: isRunActive(run.state.phase), send, reset: run.reset };
}
