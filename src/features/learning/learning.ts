/**
 * The Lernbegleitung's data (contract 1.2.0, tag `assistants`): its state,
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
import { unwrap } from "@/api/client";
import { isApiError } from "@/api/errors";
import type {
  LearningAssistantState,
  LearningMessagePage,
  LearningSettingsUpdate,
  LogStudySessionRequest,
} from "@/api/types";
import { queryKeys } from "@/app/queryClient";
import { useServices } from "@/app/services";
import { errorMessage } from "@/lib/errorMessage";

/** The assistant's key in `startAssistantTurn`. */
export const LEARNING_KEY = "learning_assistant";
/** The general conversation's `thread`. */
export const GENERAL_THREAD = "";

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

/** Keeps a finished Lerneinheit; rejects with the server's error. */
export function useLogStudySession() {
  const { api } = useServices();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: LogStudySessionRequest) =>
      unwrap(
        api.POST("/api/v1/assistants/learning_assistant/sessions/", {
          params: { header: { "Idempotency-Key": crypto.randomUUID() } },
          body,
        }),
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.learningSessions });
      void queryClient.invalidateQueries({ queryKey: ["learning", "overview"] });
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
 * The sentence for a refused Lernbegleitung request. The server's `detail`
 * wins; the codes the contract names get the client's wording otherwise.
 */
export function learningErrorMessage(t: TFunction, error: unknown): string {
  if (isApiError(error) && error.detail === "") {
    switch (error.code) {
      case "nothing_due":
        return t("learning.errors.nothingDue");
      case "checkins_off":
        return t("learning.errors.checkinsOff");
      case "learning_assistant_disabled":
        return t("learning.errors.disabled");
      case "thread_closed":
        return t("learning.errors.threadClosed");
      case "turn_in_progress":
        return t("learning.errors.turnInProgress");
      case "folder_refused":
        return t("learning.errors.folderRefused");
    }
    if (error.isRateLimited) return t("learning.errors.capReached");
  }
  return errorMessage(t, error);
}

/** The same, for a run's or a refusal's `{code, message}`. */
export function learningRunErrorMessage(t: TFunction, code: string, message: string): string {
  if (message !== "") return message;
  switch (code) {
    case "nothing_due":
      return t("learning.errors.nothingDue");
    case "checkins_off":
      return t("learning.errors.checkinsOff");
    case "rate_limited":
      return t("learning.errors.capReached");
    case "thread_closed":
      return t("learning.errors.threadClosed");
    case "turn_in_progress":
      return t("learning.errors.turnInProgress");
    case "network_error":
      return t("errors.network");
    default:
      return t("errors.generic");
  }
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
