/**
 * Data for the Chats view: the chatbots to start with, the person's stored
 * conversations and one conversation with its messages (contract tag
 * `chats`). Conversations live on the platform, so the web shows the same.
 */
import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useCallback, useRef } from "react";
import { useTranslation } from "react-i18next";
import { unwrap } from "@/api/client";
import type { Chatbot, ChatMaterial, Message, Run, RunEventToolRequest } from "@/api/types";
import { queryKeys } from "@/app/queryClient";
import { useServices } from "@/app/services";
import { fileExtension } from "@/components/toolForm/model";
import { type TotalTooLarge, totalProblem } from "@/lib/uploadLimits";
import type { LocalFolderGrant } from "@/platform/bridge";
import { refuseTool, SCREEN_ACT, SCREEN_GRANT } from "@/runs/refuseTool";
import { useStreamedRun } from "@/runs/useStreamedRun";
import { activityLine, asLocalFolders, type FolderMode, KI_CHAT_ID } from "./localFolders";
import { useChatSession } from "./session";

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

/**
 * Platform chatbots and the person's own; an unknown kind counts as a
 * platform chatbot. The KI-Chat has its own view and is left out.
 */
export function groupChatbots(chatbots: readonly Chatbot[]): {
  platform: Chatbot[];
  custom: Chatbot[];
} {
  return {
    platform: chatbots.filter((bot) => bot.kind !== "custom" && bot.id !== KI_CHAT_ID),
    custom: chatbots.filter((bot) => bot.kind === "custom"),
  };
}

/** Which conversations a list shows: the KI-Chat's, or every other chatbot's. */
export type ConversationScope = "ki-chat" | "chats";

/** The person's conversations, newest first, page by page; `query` searches titles. */
export function useConversationList(query: string, scope: ConversationScope) {
  const { api } = useServices();
  const q = query.trim();
  const filter =
    scope === "ki-chat" ? { chatbot_id: KI_CHAT_ID } : { exclude_chatbot_id: KI_CHAT_ID };
  return useInfiniteQuery({
    queryKey: queryKeys.conversationList(scope, q),
    initialPageParam: 0,
    queryFn: ({ pageParam }) =>
      unwrap(
        api.GET("/api/v1/conversations/", {
          params: {
            query: {
              limit: CONVERSATION_PAGE_SIZE,
              offset: pageParam,
              ...filter,
              ...(q ? { q } : {}),
            },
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

/** Whether the person may use the KI-Chat (it is among their chatbots). */
export function useKiChatAvailable(): boolean {
  return useChatbots().data?.some((bot) => bot.id === KI_CHAT_ID) ?? false;
}

/** Where a conversation opens: the KI-Chat's own view, or Chats. */
export function chatPathFor(chatbotId: string): "/ki-chat" | "/chats" {
  return chatbotId === KI_CHAT_ID ? "/ki-chat" : "/chats";
}

/** An assistant message whose `chat_turn` is still running (status `writing`). */
export function isBeingWritten(message: Message): boolean {
  return message.role === "assistant" && message.status === "writing";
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

/** Local folders a turn may use and whether it asks before acting. */
export interface FolderChoice {
  folders: readonly LocalFolderGrant[];
  mode: FolderMode;
}

/** Builds the multipart body of a chat message (contract: `SendMessageForm`). */
export function buildMessageForm(
  text: string,
  files: readonly File[],
  choice?: FolderChoice,
): FormData {
  const form = new FormData();
  form.set("text", text);
  for (const file of files) form.append("files", file, file.name);
  if (choice !== undefined && choice.folders.length > 0) {
    form.set("local_folders", JSON.stringify(asLocalFolders(choice.folders)));
    form.set("folder_mode", choice.mode);
  }
  return form;
}

/** A chatbot that starts from material, with what it asks for. */
export type MaterialChatbot = Chatbot & { material: ChatMaterial };

export function isMaterialChatbot(bot: Chatbot | undefined): bot is MaterialChatbot {
  return bot?.material !== undefined;
}

/** What the person gave a material chatbot before the chat. */
export interface MaterialInput {
  chatbotId: string;
  /** The picked file of each slot, by slot name. */
  files: Readonly<Record<string, File>>;
  /** Text pasted into a slot, by slot name. */
  texts: Readonly<Record<string, string>>;
  /** The chatbot's settings, by field name. */
  fieldValues: Readonly<Record<string, unknown>>;
}

/** Builds the multipart body that starts a material chat (contract: `MaterialConversationForm`). */
export function buildMaterialForm(input: MaterialInput): FormData {
  const form = new FormData();
  form.set("chatbot_id", input.chatbotId);
  for (const [slot, file] of Object.entries(input.files)) {
    form.append(`files[${slot}]`, file, file.name);
  }
  // A slot with a file reads the file; its text would only be ignored.
  const texts = Object.fromEntries(
    Object.entries(input.texts).filter(
      ([slot, text]) => text.trim() !== "" && !(slot in input.files),
    ),
  );
  form.set("texts", JSON.stringify(texts));
  form.set("field_values", JSON.stringify(input.fieldValues));
  return form;
}

/** Starts a chat from material; the new conversation is reported through `onCreated`. */
export function useStartMaterialChat(onCreated: (conversationId: string) => void) {
  const { api } = useServices();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: MaterialInput) =>
      unwrap(
        api.POST("/api/v1/conversations/", {
          params: { header: { "Idempotency-Key": crypto.randomUUID() } },
          body: { chatbot_id: input.chatbotId },
          bodySerializer: () => buildMaterialForm(input),
        }),
      ),
    onSuccess: ({ conversation }) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.conversations });
      onCreated(conversation.id);
    },
  });
}

export interface AttachmentRules {
  extensions: readonly string[];
  maxCount: number;
  maxBytes: number | undefined;
  /** What the attachments and the message may have together. */
  maxContentBytes?: number | undefined;
}

export type AttachmentProblem =
  | TotalTooLarge
  | { kind: "file_type"; file: string }
  | { kind: "file_too_large"; file: string; maxBytes: number }
  | { kind: "too_many_files"; max: number };

/** What keeps the attachments from being sent; the server checks again. */
export function attachmentProblems(
  files: readonly File[],
  rules: AttachmentRules,
  text = "",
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
  const total = totalProblem(files, text, rules.maxContentBytes);
  if (total !== null) problems.push(total);
  return problems;
}

export interface ChatTurnInput {
  /** `null` for a new chat: the conversation is created with the first message. */
  conversationId: string | null;
  chatbotId: string;
  text: string;
  files: readonly File[];
  /** Folders on this PC for the KI-Chat; none for any other chatbot. */
  folderChoice?: FolderChoice;
  /** The server took the message; not called when it refuses it. */
  onAccepted?: () => void;
}

export interface ApprovalInput {
  /** The run whose turn asked. */
  runId: string;
  proposalId: string;
  folderChoice: FolderChoice;
  /** The server took the decision; not called when it refuses it. */
  onAccepted?: () => void;
}

/**
 * Sends a message and follows the answer (a `chat_turn` run). A new chat is
 * created first and reported through `onCreated`, so the view can show it.
 * A turn with folders goes on when the view is left (`useChatSession`): the
 * platform reads and changes them only through this app.
 */
export function useChatTurn(onCreated: (conversationId: string) => void) {
  const { api } = useServices();
  const queryClient = useQueryClient();
  const refresh = useCallback(
    () => void queryClient.invalidateQueries({ queryKey: queryKeys.conversations }),
    [queryClient],
  );
  const { bridge } = useServices();
  const { t } = useTranslation();
  const { chooseFolders, keepTurn } = useChatSession();
  // The folders given to the turn being followed: each grant with its name.
  const foldersRef = useRef(new Map<string, string>());
  const remember = useCallback((choice: FolderChoice | undefined) => {
    foldersRef.current = new Map(
      (choice?.folders ?? []).map((folder) => [folder.grant, folder.label]),
    );
  }, []);
  const onToolRequest = useCallback(
    async (request: RunEventToolRequest, runId: string, note: (text: string) => void) => {
      // A `screen` grant or `screen_act` belongs to Nibdive's own turn
      // (`useDesktopAgentTurn`), never to a chat: answer it as unknown.
      if (request.tool === SCREEN_ACT || request.grant === SCREEN_GRANT) {
        await refuseTool(api, runId, request.call_id);
        return;
      }
      // The core runs a call on any folder granted on this PC, also one the
      // person gave to another chat: only this turn's folders reach it.
      const folder = foldersRef.current.get(request.grant);
      if (folder === undefined) {
        await refuseTool(api, runId, request.call_id, "grant_missing");
        return;
      }
      const outcome = await bridge.folders.execute({
        runId,
        callId: request.call_id,
        tool: request.tool,
        grant: request.grant,
        args: request.args,
      });
      note(activityLine(t, request, outcome, folder));
      // The turn waits for this answer: without it the run cannot go on.
      if (outcome.code === "upload_failed") throw new Error("tool result not delivered");
    },
    [api, bridge, t],
  );
  const left = useRef(false);
  const onLeave = (stop: () => void) => {
    left.current = true;
    if (foldersRef.current.size > 0) keepTurn(stop);
    else stop();
  };
  // No `cancel`: a chat turn cannot be stopped in v1 (contract: `cancelRun`).
  const { start, state } = useStreamedRun({ onSettled: refresh, onToolRequest, onLeave });

  const send = useCallback(
    (input: ChatTurnInput) =>
      start(async (signal) => {
        const { folderChoice } = input;
        remember(folderChoice);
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
          if (folderChoice !== undefined) chooseFolders(conversationId, () => folderChoice);
          // The person went elsewhere meanwhile: the message is still sent,
          // but do not pull them back.
          if (!left.current) onCreated(conversationId);
        }
        const { run } = await unwrap(
          api.POST("/api/v1/conversations/{conversation_id}/messages/", {
            params: {
              path: { conversation_id: conversationId },
              header: { "Idempotency-Key": crypto.randomUUID() },
            },
            body: { text: input.text },
            bodySerializer: () => buildMessageForm(input.text, input.files, folderChoice),
            signal,
          }),
        );
        input.onAccepted?.();
        // The list shows the new title and order while the answer streams.
        refresh();
        return run;
      }),
    [api, start, refresh, onCreated, remember, chooseFolders],
  );

  /** Confirms an approval card: the turn that runs the held call, followed like a sent message. */
  const confirm = useCallback(
    (input: ApprovalInput) =>
      start(async (signal) => {
        remember(input.folderChoice);
        const data = await unwrap(
          api.POST("/api/v1/runs/{run_id}/approvals/", {
            params: {
              path: { run_id: input.runId },
              header: { "Idempotency-Key": crypto.randomUUID() },
            },
            body: {
              proposal_id: input.proposalId,
              decision: "confirm",
              local_folders: asLocalFolders(input.folderChoice.folders),
              folder_mode: input.folderChoice.mode,
            },
            signal,
          }),
        );
        input.onAccepted?.();
        refresh();
        if (!("run" in data)) throw new Error("approval answered without a run");
        return data.run as Run;
      }),
    [api, start, refresh, remember],
  );

  /** Dismisses an approval card; nothing runs. */
  const dismiss = useCallback(
    async (runId: string, proposalId: string) => {
      try {
        await unwrap(
          api.POST("/api/v1/runs/{run_id}/approvals/", {
            params: {
              path: { run_id: runId },
              header: { "Idempotency-Key": crypto.randomUUID() },
            },
            body: { proposal_id: proposalId, decision: "dismiss" },
          }),
        );
      } finally {
        // Also when refused: it may have been decided somewhere else.
        refresh();
      }
    },
    [api, refresh],
  );

  return { state, send, confirm, dismiss };
}
