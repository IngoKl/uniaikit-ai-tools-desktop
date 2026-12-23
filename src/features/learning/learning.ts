/**
 * The Lernbegleitung's data (tag `assistants`): its state,
 * the side panel's overview, the stored transcript per conversation, the
 * logged Lerneinheiten and the learner's switches. The server decides
 * everything; these hooks only fetch and send.
 */
import {
  type InfiniteData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { useRef } from "react";
import { type ApiClient, unwrap } from "@/api/client";
import { isApiError } from "@/api/errors";
import { isAlreadyRecorded, retryWhileAtWork } from "@/api/idempotency";
import type {
  AssistantTurnRequest,
  CheckinRequest,
  LearningAssistantState,
  LearningMessagePage,
  LearningSettingsUpdate,
  Run,
} from "@/api/types";
import { queryKeys } from "@/app/queryClient";
import { useServices } from "@/app/services";
import { postAssistantTurn } from "@/features/assistants/useAssistantTurn";
import { errorMessage } from "@/lib/errorMessage";
import { type SessionLogEntry, sessionLogKey } from "./timer";

/** The assistant's key in `startAssistantTurn`. */
export const LEARNING_KEY = "learning_assistant";
/** The general conversation's `thread`. */
export const GENERAL_THREAD = "";

/** What a turn was, for the caller's follow-ups (a carried message, a pressed check-in). */
export type LearningTurnInput =
  | { kind: "message"; body: AssistantTurnRequest & { message: string; thread: string } }
  | { kind: "welcome"; body: AssistantTurnRequest & { thread: string } }
  | { kind: "checkin"; body: CheckinRequest & { thread: string } };

/**
 * The request of a Lernbegleitung turn: a message or welcome
 * (`startAssistantTurn` with `client_turn_id`, `thread` and the timer) or a
 * check-in / Lerneinheit opener (`startCheckin`). Both answer 202 with an
 * `assistant_turn` run; `useAssistantTurn` streams it. The transcript stays
 * on the server: once a turn ended, the caller reads the history again.
 */
export async function beginLearningTurn(
  api: ApiClient,
  input: LearningTurnInput,
  signal: AbortSignal,
): Promise<Run> {
  if (input.kind !== "checkin") return postAssistantTurn(api, LEARNING_KEY, input.body, signal);
  const answer = await unwrap(
    api.POST("/api/v1/assistants/learning_assistant/checkins/", {
      params: { header: { "Idempotency-Key": crypto.randomUUID() } },
      body: input.body,
      signal,
    }),
  );
  return answer.run;
}

export function useLearningState(enabled = true) {
  const { api } = useServices();
  return useQuery({
    queryKey: queryKeys.learningState,
    queryFn: ({ signal }) => unwrap(api.GET("/api/v1/assistants/learning_assistant/", { signal })),
    enabled,
  });
}

/**
 * The learner's own name for their Lernbegleitung, for the rail and the
 * headings; `null` while unknown, before the setup or with the switch off.
 */
export function useLearningName(enabled: boolean): string | null {
  const state = useLearningState(enabled);
  const name = state.data?.name.trim() ?? "";
  return enabled && name !== "" ? name : null;
}

/**
 * The side panel of `thread`. The first read after the panel opens asks the
 * server to fetch calendars it has not cached (`refresh_calendar`); later
 * reads take the cache, as the contract asks.
 */
export function useLearningOverview(thread: string, enabled: boolean) {
  const { api } = useServices();
  const refreshed = useRef(false);
  return useQuery({
    queryKey: queryKeys.learningOverview(thread),
    queryFn: ({ signal }) => {
      const refresh = !refreshed.current;
      refreshed.current = true;
      return unwrap(
        api.GET("/api/v1/assistants/learning_assistant/overview/", {
          params: { query: { thread, ...(refresh && { refresh_calendar: true }) } },
          signal,
        }),
      );
    },
    enabled,
  });
}

/** The stored transcript of `thread`, one page at a time (newest first on the wire). */
export function useLearningHistory(thread: string, enabled: boolean) {
  const { api } = useServices();
  return useInfiniteQuery({
    queryKey: queryKeys.learningHistory(thread),
    queryFn: ({ signal, pageParam }) =>
      unwrap(
        api.GET("/api/v1/assistants/learning_assistant/history/", {
          params: { query: { thread, ...(pageParam !== null && { before: pageParam }) } },
          signal,
        }),
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (last: LearningMessagePage) => (last.has_more ? last.next_before : null),
    enabled,
  });
}

/** Every message of the pages read so far, oldest first. */
export function historyMessages(data: InfiniteData<LearningMessagePage> | undefined) {
  if (data === undefined) return [];
  return data.pages.flatMap((page) => page.messages).reverse();
}

export function useStudySessions() {
  const { api } = useServices();
  return useQuery({
    queryKey: queryKeys.learningSessions,
    queryFn: ({ signal }) =>
      unwrap(api.GET("/api/v1/assistants/learning_assistant/sessions/", { signal })),
  });
}

/**
 * Keeps a finished Lerneinheit, once however often the learner presses;
 * rejects with the server's error.
 */
export function useLogStudySession() {
  const { api } = useServices();
  const queryClient = useQueryClient();
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.learningSessions });
    void queryClient.invalidateQueries({ queryKey: ["learning", "overview"] });
  };
  return useMutation({
    mutationFn: (entry: SessionLogEntry) =>
      unwrap(
        api.POST("/api/v1/assistants/learning_assistant/sessions/", {
          params: { header: { "Idempotency-Key": sessionLogKey(entry) } },
          body: entry,
        }),
      ),
    ...retryWhileAtWork,
    onSuccess: refresh,
    onError: (error) => {
      if (isAlreadyRecorded(error)) refresh();
    },
  });
}

/** Changes switches or the rhythm; the answer is the new state. */
export function useUpdateLearningSettings() {
  const { api } = useServices();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: LearningSettingsUpdate) =>
      unwrap(api.PATCH("/api/v1/assistants/learning_assistant/settings/", { body })),
    onSuccess: (state: LearningAssistantState) => {
      queryClient.setQueryData(queryKeys.learningState, state);
      void queryClient.invalidateQueries({ queryKey: ["learning", "overview"] });
    },
  });
}

/**
 * The client's wording for the codes the contract names, for a refused
 * request and for a failed run alike (one table, so both say the same).
 */
const ERROR_KEYS = {
  nothing_due: "learning.errors.nothingDue",
  checkins_off: "learning.errors.checkinsOff",
  learning_assistant_disabled: "learning.errors.disabled",
  thread_closed: "learning.errors.threadClosed",
  turn_in_progress: "learning.errors.turnInProgress",
  folder_refused: "learning.errors.folderRefused",
  rate_limited: "learning.errors.capReached",
  network_error: "errors.network",
} as const;

function errorKey(code: string) {
  return Object.hasOwn(ERROR_KEYS, code) ? ERROR_KEYS[code as keyof typeof ERROR_KEYS] : null;
}

/**
 * The sentence for a refused Lernbegleitung request. The server's `detail`
 * wins; the codes the contract names get the client's wording otherwise.
 */
export function learningErrorMessage(t: TFunction, error: unknown): string {
  if (isApiError(error) && error.detail === "") {
    const key = errorKey(error.code);
    if (key !== null) return t(key);
    if (error.isRateLimited) return t("learning.errors.capReached");
  }
  return errorMessage(t, error);
}

/** The same, for a run's or a refusal's `{code, message}`. */
export function learningRunErrorMessage(t: TFunction, code: string, message: string): string {
  if (message !== "") return message;
  const key = errorKey(code);
  return key === null ? t("errors.generic") : t(key);
}

// ---- Page moves (an open set of objects; every field checked) ------------

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * `thread_switch`: the conversation to go to. The web names it by its page
 * address (`…/learning-assistant/?thread=<slug>`); the slug is read from
 * there, or from `thread` when a server sends it plainly. `carry`: the
 * learner's message goes along and is answered there.
 */
export function threadSwitch(moves: unknown): { thread: string; carry: boolean } | null {
  if (!isObject(moves) || !isObject(moves.thread_switch)) return null;
  const move = moves.thread_switch;
  let thread: string | null = typeof move.thread === "string" ? move.thread : null;
  if (thread === null && typeof move.url === "string") {
    try {
      thread = new URL(move.url, "https://platform.invalid").searchParams.get("thread") ?? "";
    } catch {
      thread = null;
    }
  }
  return thread === null ? null : { thread, carry: move.carry === true };
}

/** `checkin_start`: the kind of check-in the answer started (open set). */
export function checkinStart(moves: unknown): string | null {
  if (!isObject(moves) || !isObject(moves.checkin_start)) return null;
  const kind = moves.checkin_start.kind;
  return typeof kind === "string" && kind !== "" ? kind : null;
}

/** One answer of a check-in's opening question: the button's word and what a click sends. */
export interface PulseWord {
  key: string;
  word: string;
  says: string;
}

/** `pulse`: a check-in's opening question with its answer chips. */
export function pulseCard(moves: unknown): { question: string; words: PulseWord[] } | null {
  if (!isObject(moves) || !isObject(moves.pulse)) return null;
  const { question, words } = moves.pulse;
  if (typeof question !== "string" || question === "" || !Array.isArray(words)) return null;
  const read = words.flatMap((raw): PulseWord[] => {
    if (!isObject(raw) || typeof raw.word !== "string" || raw.word === "") return [];
    const says = typeof raw.says === "string" && raw.says !== "" ? raw.says : raw.word;
    return [{ key: typeof raw.key === "string" ? raw.key : raw.word, word: raw.word, says }];
  });
  return read.length === 0 ? null : { question, words: read };
}

/** A fresh `client_turn_id` (`^[A-Za-z0-9_-]{1,64}$`). */
export function newTurnId(): string {
  return crypto.randomUUID();
}
