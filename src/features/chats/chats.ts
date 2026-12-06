/**
 * Data for the Chats view: the chatbots to start with, the person's stored
 * conversations and one conversation with its messages (contract tag
 * `chats`). Conversations live on the platform, so the web shows the same.
 */
import {
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useCallback } from "react";
import { unwrap } from "@/api/client";
import type { Chatbot, Message } from "@/api/types";
import { queryKeys } from "@/app/queryClient";
import { useServices } from "@/app/services";
import { fileExtension } from "@/components/toolForm/model";
import { useStreamedRun } from "@/runs/useStreamedRun";

export const CONVERSATION_PAGE_SIZE = 30;

/** How often a conversation is asked for again while an answer is still being written. */
const WRITING_POLL_MS = 3000;

export function useChatbots() {
  const { api } = useServices();
  return useQuery({
    queryKey: queryKeys.chatbots,
    queryFn: async () => (await unwrap(api.GET("/api/v1/chatbots/"))).chatbots,
    staleTime: 5 * 60_000,
  });
}

/** Platform chatbots and the person's own; an unknown kind counts as a platform chatbot. */
export function groupChatbots(chatbots: readonly Chatbot[]): {
  platform: Chatbot[];
  custom: Chatbot[];
} {
  return {
    platform: chatbots.filter((bot) => bot.kind !== "custom"),
    custom: chatbots.filter((bot) => bot.kind === "custom"),
  };
}

/** The person's conversations, newest first, page by page; `query` searches titles. */
export function useConversationList(query: string) {
  const { api } = useServices();
  const q = query.trim();
  return useInfiniteQuery({
    queryKey: queryKeys.conversationList(q),
    initialPageParam: 0,
    queryFn: ({ pageParam }) =>
      unwrap(
        api.GET("/api/v1/conversations/", {
          params: {
            query: { limit: CONVERSATION_PAGE_SIZE, offset: pageParam, ...(q ? { q } : {}) },
          },
        }),
      ),
    getNextPageParam: (last) => {
      const next = last.offset + last.count;
      return last.count > 0 && next < last.total ? next : undefined;
    },
    // The previous results stay while a search loads.
    placeholderData: keepPreviousData,
  });
}

/**
 * After this long, an answer without text no longer counts as being written:
 * its turn failed or was stopped. (`Message` has no status of its own yet.)
 */
export const WRITING_TIMEOUT_MS = 10 * 60_000;

/** An assistant message whose turn has probably not finished: it has a run, no text, and is recent. */
export function isBeingWritten(message: Message, now: number = Date.now()): boolean {
  return (
    message.role === "assistant" &&
    message.markdown === "" &&
    Boolean(message.run_id) &&
    now - Date.parse(message.created_at) < WRITING_TIMEOUT_MS
  );
}

/**
 * One conversation with its messages. Polled while an answer is still being
 * written elsewhere (another device, or this view was left mid-answer);
 * `streaming` turns that off while this view follows the answer itself.
 */
export function useConversation(conversationId: string | undefined, streaming = false) {
  const { api } = useServices();
  return useQuery({
    queryKey: queryKeys.conversation(conversationId ?? ""),
    queryFn: () =>
      unwrap(
        api.GET("/api/v1/conversations/{conversation_id}/", {
          params: { path: { conversation_id: conversationId ?? "" } },
        }),
      ),
    enabled: conversationId !== undefined,
    refetchInterval: (query) =>
      !streaming && query.state.data?.messages.some(isBeingWritten) ? WRITING_POLL_MS : false,
  });
}

/**
 * The stored messages without the turn this view streams itself: the
 * answer produced by `runId` and the question right before it.
 */
export function withoutTurn(messages: readonly Message[], runId: string | null): Message[] {
  const index = runId === null ? -1 : messages.findIndex((message) => message.run_id === runId);
  if (index < 0) return [...messages];
  const first = index > 0 && messages[index - 1]?.role === "user" ? index - 1 : index;
  return [...messages.slice(0, first), ...messages.slice(index + 1)];
}

/** Builds the multipart body of a chat message (contract: `SendMessageForm`). */
export function buildMessageForm(text: string, files: readonly File[]): FormData {
  const form = new FormData();
  form.set("text", text);
  for (const file of files) form.append("files", file, file.name);
  return form;
}

export interface AttachmentRules {
  extensions: readonly string[];
  maxCount: number;
  maxBytes: number | undefined;
}

export type AttachmentProblem =
  | { kind: "file_type"; file: string }
  | { kind: "file_too_large"; file: string; maxBytes: number }
  | { kind: "too_many_files"; max: number };

/** What keeps the attachments from being sent; the server checks again. */
export function attachmentProblems(
  files: readonly File[],
  rules: AttachmentRules,
): AttachmentProblem[] {
  const problems: AttachmentProblem[] = [];
  if (files.length > rules.maxCount) problems.push({ kind: "too_many_files", max: rules.maxCount });
  for (const file of files) {
    if (!rules.extensions.includes(fileExtension(file.name))) {
      problems.push({ kind: "file_type", file: file.name });
    } else if (rules.maxBytes !== undefined && file.size > rules.maxBytes) {
      problems.push({ kind: "file_too_large", file: file.name, maxBytes: rules.maxBytes });
    }
  }
  return problems;
}

export interface ChatTurnInput {
  /** `null` for a new chat: the conversation is created with the first message. */
  conversationId: string | null;
  chatbotId: string;
  text: string;
  files: readonly File[];
}

/**
 * Sends a message and follows the answer (a `chat_turn` run). A new chat is
 * created first and reported through `onCreated`, so the view can show it.
 */
export function useChatTurn(onCreated: (conversationId: string) => void) {
  const { api } = useServices();
  const queryClient = useQueryClient();
  const refresh = useCallback(
    () => void queryClient.invalidateQueries({ queryKey: queryKeys.conversations }),
    [queryClient],
  );
  // No `cancel`: a chat turn cannot be stopped in v1 (contract: `cancelRun`).
  const { start, state } = useStreamedRun({ onSettled: refresh });

  const send = useCallback(
    (input: ChatTurnInput) =>
      start(async (signal) => {
        let conversationId = input.conversationId;
        if (conversationId === null) {
          const { conversation } = await unwrap(
            api.POST("/api/v1/conversations/", {
              params: { header: { "Idempotency-Key": crypto.randomUUID() } },
              body: { chatbot_id: input.chatbotId },
              signal,
            }),
          );
          conversationId = conversation.id;
          refresh();
          // The person went elsewhere meanwhile: do not pull them back.
          signal.throwIfAborted();
          onCreated(conversationId);
        }
        const { run } = await unwrap(
          api.POST("/api/v1/conversations/{conversation_id}/messages/", {
            params: {
              path: { conversation_id: conversationId },
              header: { "Idempotency-Key": crypto.randomUUID() },
            },
            body: { text: input.text },
            bodySerializer: () => buildMessageForm(input.text, input.files),
            signal,
          }),
        );
        // The list shows the new title and order while the answer streams.
        refresh();
        return run;
      }),
    [api, start, refresh, onCreated],
  );

  return { state, send };
}
