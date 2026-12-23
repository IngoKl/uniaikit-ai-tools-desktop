/**
 * Nib's conversation, kept while the person moves between views. Only this
 * app has the transcript (`transcript.ts`), so one provider in the shell
 * holds it together with the turn being answered: an answer that arrives
 * while another view or Nib's settings are open is kept like any other, and
 * a message that failed is marked unsent. Signing out stops the turn.
 */
import { createContext, type ReactNode, useCallback, useContext, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { AssistantTurnRequest } from "@/api/types";
import { useServices } from "@/app/services";
import type { Reward } from "@/features/assistants/answer";
import {
  postAssistantTurn,
  type TurnOutcome,
  useAssistantTurn,
} from "@/features/assistants/useAssistantTurn";
import { runErrorMessage } from "@/lib/errorMessage";
import type { RunState } from "@/runs/runState";
import { useNibTranscript } from "./nib";
import {
  answerMessage,
  historyOf,
  type NibAnswer,
  type NibMessage,
  type NibQuestion,
  newId,
} from "./transcript";

/** A welcome nobody asked for stays quiet about these (another turn already runs). */
const QUIET_WELCOME_CODES = ["turn_in_progress", "transcript_not_empty"];

/** How a turn ended, for the chat on screen; the transcript has it already. */
export interface NibTurnEnd {
  /** The answer; `null` when none came, or it carries nothing to show. */
  answer: NibAnswer | null;
  rewards: readonly Reward[];
  /** Why the person's message was not answered; `null` when it was. */
  unsent: string | null;
}

interface NibSession {
  transcript: ReturnType<typeof useNibTranscript>;
  /** The newest turn, and whether its answer is still on its way. */
  state: RunState;
  busy: boolean;
  /** What the newest answer could not do. */
  notices: readonly string[];
  /** Why the newest welcome did not come. */
  refusal: string | null;
  /** Has Nib greet the person. */
  welcome: () => void;
  /** Adds the person's message to the transcript and sends it. */
  ask: (message: string) => void;
  /** Says that the chat is on screen, until the returned function is called. */
  openChat: (onTurnEnd: (end: NibTurnEnd) => void) => () => void;
}

const NibSessionContext = createContext<NibSession | null>(null);

export function NibSessionProvider({ children }: { children: ReactNode }) {
  const { api } = useServices();
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const chat = useRef<((end: NibTurnEnd) => void) | null>(null);
  const transcript = useNibTranscript(open);
  const { update } = transcript;
  const [notices, setNotices] = useState<readonly string[]>([]);
  const [refusal, setRefusal] = useState<string | null>(null);
  /** The message the running turn answers. */
  const pendingQuestion = useRef<string | null>(null);

  const onFinished = (outcome: TurnOutcome, body: AssistantTurnRequest) => {
    const questionId = pendingQuestion.current;
    pendingQuestion.current = null;
    if (outcome.kind === "answered") {
      const answer = answerMessage(outcome.answer);
      if (answer !== null) update((current) => [...current, answer]);
      setNotices(outcome.answer.notices);
      chat.current?.({ answer, rewards: outcome.answer.rewards, unsent: null });
      return;
    }
    const reason = runErrorMessage(t, { code: outcome.code, message: outcome.message });
    if (body.kind === "welcome") {
      if (!QUIET_WELCOME_CODES.includes(outcome.code)) setRefusal(reason);
      return;
    }
    update((current) =>
      current.map((message) =>
        message.id === questionId && message.role === "user"
          ? { ...message, unsent: { reason } }
          : message,
      ),
    );
    chat.current?.({ answer: null, rewards: [], unsent: reason });
  };

  const turn = useAssistantTurn(
    (body: AssistantTurnRequest, signal: AbortSignal) =>
      postAssistantTurn(api, "nib", body, signal),
    onFinished,
  );
  const sendTurn = turn.send;
  const send = useCallback(
    (body: AssistantTurnRequest) => {
      setNotices([]);
      setRefusal(null);
      void sendTurn(body);
    },
    [sendTurn],
  );

  const welcome = useCallback(() => send({ kind: "welcome" }), [send]);

  const ask = (message: string) => {
    const question: NibQuestion = {
      id: newId(),
      role: "user",
      content: message,
      at: new Date().toISOString(),
    };
    pendingQuestion.current = question.id;
    // From the newest transcript: a retry has just withdrawn the unsent copy.
    let next: NibMessage[] = [];
    update((current) => {
      next = [...current, question];
      return next;
    });
    // As the web: the history includes the question; the server drops the repeat.
    send({ kind: "message", message, conversation: historyOf(next) });
  };

  const openChat = useCallback((onTurnEnd: (end: NibTurnEnd) => void) => {
    chat.current = onTurnEnd;
    setOpen(true);
    return () => {
      chat.current = null;
      setOpen(false);
    };
  }, []);

  return (
    <NibSessionContext.Provider
      value={{
        transcript,
        state: turn.state,
        busy: turn.busy,
        notices,
        refusal,
        welcome,
        ask,
        openChat,
      }}
    >
      {children}
    </NibSessionContext.Provider>
  );
}

export function useNibSession(): NibSession {
  const session = useContext(NibSessionContext);
  if (session === null) throw new Error("useNibSession outside NibSessionProvider");
  return session;
}
