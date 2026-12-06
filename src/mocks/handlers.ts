/**
 * Mock platform for dev and tests (Mock Service Worker).
 *
 * It follows the contract's behaviour where the UI depends on it: the error
 * envelope, 202 + `events_url` for runs, and SSE frames with ids and a final
 * `done`.
 */
import { delay, HttpResponse, http } from "msw";
import type { Message, Run } from "@/api/types";
import { MOCK_PLATFORM_URL } from "@/platform/browser";
import {
  categories,
  chatAnswer,
  chatbots,
  clientConfig,
  historyRuns,
  me,
  newConversation,
  resultFiles,
  sampleAnswer,
  sampleRun,
  storedConversations,
  tools,
} from "./fixtures";

export interface MockOptions {
  baseUrl?: string;
  /** Delay between streamed frames; 0 in tests. */
  frameDelayMs?: number;
}

function sseFrames(
  frames: [string, Record<string, unknown>][],
  frameDelayMs: number,
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    async start(controller) {
      // The platform sends a comment while a stream is idle; readers skip it.
      controller.enqueue(encoder.encode(": keepalive\n\n"));
      let id = 0;
      for (const [type, data] of frames) {
        id += 1;
        if (frameDelayMs > 0) await delay(frameDelayMs);
        controller.enqueue(
          encoder.encode(
            `id: ${id}\nevent: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`,
          ),
        );
      }
      controller.close();
    },
  });
}

function unauthorized() {
  return HttpResponse.json(
    { success: false, error: "unauthorized", detail: "Bitte melde Dich an." },
    { status: 401, headers: { "WWW-Authenticate": 'Bearer realm="uniaikit"' } },
  );
}

function isAuthorized(request: Request): boolean {
  return request.headers.get("Authorization")?.startsWith("Bearer ") ?? false;
}

function notFound(detail: string) {
  return HttpResponse.json({ success: false, error: "not_found", detail }, { status: 404 });
}

function pageParam(url: URL, name: string, fallback: number): number {
  const value = Number.parseInt(url.searchParams.get(name) ?? "", 10);
  return Number.isNaN(value) || value < 0 ? fallback : value;
}

export function createHandlers(options: MockOptions = {}) {
  const base = options.baseUrl ?? MOCK_PLATFORM_URL;
  const frameDelayMs = options.frameDelayMs ?? 120;
  let nextRunId = 1;
  // The person's runs, as the server keeps them; newest first.
  const runs: Run[] = historyRuns();
  const findRun = (id: string) => runs.find((run) => run.id === id);
  const updateRun = (id: string, change: Partial<Run>) => {
    const index = runs.findIndex((run) => run.id === id);
    const current = runs[index];
    if (current !== undefined) runs[index] = { ...current, ...change };
  };
  let nextConversationId = 1;
  let nextMessageId = 1;
  // The person's stored conversations; the most recently active first.
  const conversations = storedConversations();
  const findConversation = (id: string) =>
    conversations.find((stored) => stored.conversation.id === id);

  return [
    http.get(`${base}/api/v1/client/config/`, () => HttpResponse.json(clientConfig)),

    http.get(`${base}/api/v1/me/`, ({ request }) =>
      isAuthorized(request) ? HttpResponse.json(me) : unauthorized(),
    ),

    http.get(`${base}/api/v1/tools/`, ({ request }) => {
      if (!isAuthorized(request)) return unauthorized();
      return HttpResponse.json({
        success: true,
        total: tools.length,
        count: tools.length,
        limit: 50,
        offset: 0,
        tools,
        categories,
      });
    }),

    http.post(`${base}/api/v1/runs/`, async ({ request }) => {
      if (!isAuthorized(request)) return unauthorized();
      const form = await request.formData();
      const toolId = form.get("tool_id");
      if (typeof toolId !== "string" || !tools.some((t) => t.id === toolId)) {
        return notFound("Dieses Werkzeug gibt es nicht.");
      }
      const fields = form.get("fields");
      const files = form.getAll("files").filter((part): part is File => part instanceof File);
      const run: Run = {
        ...sampleRun(`run-${nextRunId++}`, toolId),
        input_filenames: files.map((file) => file.name),
        rerun: { fields: fields instanceof Blob ? JSON.parse(await fields.text()) : {} },
      };
      runs.unshift(run);
      return HttpResponse.json(
        { success: true, run },
        { status: 202, headers: { Location: `/api/v1/runs/${run.id}/` } },
      );
    }),

    http.get(`${base}/api/v1/runs/`, ({ request }) => {
      if (!isAuthorized(request)) return unauthorized();
      const url = new URL(request.url);
      const kind = url.searchParams.get("kind");
      const limit = Math.min(pageParam(url, "limit", 20) || 20, 100);
      const offset = pageParam(url, "offset", 0);
      const matching = runs.filter((run) => kind === null || run.kind === kind);
      const page = matching.slice(offset, offset + limit).map((run) => ({ ...run, result: null }));
      return HttpResponse.json({
        success: true,
        total: matching.length,
        count: page.length,
        limit,
        offset,
        runs: page,
      });
    }),

    http.get(`${base}/api/v1/runs/:runId/`, ({ request, params }) => {
      if (!isAuthorized(request)) return unauthorized();
      const run = findRun(String(params.runId));
      return run
        ? HttpResponse.json({ success: true, run })
        : notFound("Diesen Lauf gibt es nicht.");
    }),

    http.get(`${base}/api/v1/runs/:runId/events/`, ({ request, params }) => {
      if (!isAuthorized(request)) return unauthorized();
      const run = findRun(String(params.runId));
      const chat = run?.kind === "chat_turn";
      const parts = chat ? chatAnswer : sampleAnswer;
      const markdown = parts.join("");
      const runId = String(params.runId);
      const result = chat
        ? { markdown, files: [] }
        : {
            markdown,
            suggested_filename: "Zusammenfassung",
            files: resultFiles(runId, "Zusammenfassung", markdown),
          };
      // The mock decides the outcome up front; Verlauf sees it once the stream is served.
      updateRun(String(params.runId), {
        status: "succeeded",
        finished_at: new Date().toISOString(),
        credits_charged: "1.00",
        result,
      });
      if (chat) {
        const answer = findConversation(run?.conversation_id ?? "")?.messages.find(
          (message) => message.run_id === run?.id,
        );
        if (answer !== undefined) {
          answer.markdown = markdown;
          answer.status = "done";
        }
      }
      type Frame = [string, Record<string, unknown>];
      const phases = chat ? ["thinking"] : ["preparing", "thinking"];
      const frames: Frame[] = [
        ...phases.map((phase): Frame => ["status", { status: "running", phase, filename: null }]),
        ...parts.map((text): Frame => ["delta", { text }]),
        ["result", { result }],
        ["done", { status: "succeeded", credits_charged: "1.00", credit_balance: "119.00" }],
      ];
      return new HttpResponse(sseFrames(frames, frameDelayMs), {
        headers: {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache",
        },
      });
    }),

    http.get(`${base}/api/v1/runs/:runId/files/:fileId/`, ({ request, params }) => {
      if (!isAuthorized(request)) return unauthorized();
      const result = findRun(String(params.runId))?.result;
      const file = result?.files.find((candidate) => candidate.id === params.fileId);
      if (result === undefined || result === null || file === undefined) {
        return notFound("Diese Datei gibt es nicht.");
      }
      // The Markdown file is the result as written; Word and PDF are stand-in bytes.
      const body = file.id === "md" ? result.markdown : `mock ${file.filename}`;
      return new HttpResponse(new TextEncoder().encode(body), {
        headers: { "Content-Type": file.content_type },
      });
    }),

    http.get(`${base}/api/v1/chatbots/`, ({ request }) =>
      isAuthorized(request) ? HttpResponse.json({ success: true, chatbots }) : unauthorized(),
    ),

    http.get(`${base}/api/v1/conversations/`, ({ request }) => {
      if (!isAuthorized(request)) return unauthorized();
      const url = new URL(request.url);
      const query = (url.searchParams.get("q") ?? "").trim().toLowerCase();
      const limit = Math.min(pageParam(url, "limit", 20) || 20, 100);
      const offset = pageParam(url, "offset", 0);
      const matching = conversations
        .map((stored) => stored.conversation)
        .filter((conversation) => conversation.title.toLowerCase().includes(query));
      const page = matching.slice(offset, offset + limit);
      return HttpResponse.json({
        success: true,
        total: matching.length,
        count: page.length,
        limit,
        offset,
        conversations: page,
      });
    }),

    http.post(`${base}/api/v1/conversations/`, async ({ request }) => {
      if (!isAuthorized(request)) return unauthorized();
      const body = (await request.json()) as { chatbot_id?: unknown; title?: unknown };
      const chatbotId = typeof body.chatbot_id === "string" ? body.chatbot_id : "";
      if (!chatbots.some((bot) => bot.id === chatbotId)) {
        return notFound("Diesen Chatbot gibt es nicht.");
      }
      const title = typeof body.title === "string" ? body.title : "";
      const conversation = newConversation(`conv-new-${nextConversationId++}`, chatbotId, title);
      conversations.unshift({ conversation, messages: [] });
      return HttpResponse.json({ success: true, conversation }, { status: 201 });
    }),

    http.get(`${base}/api/v1/conversations/:conversationId/`, ({ request, params }) => {
      if (!isAuthorized(request)) return unauthorized();
      const stored = findConversation(String(params.conversationId));
      return stored
        ? HttpResponse.json({ success: true, ...stored })
        : notFound("Diesen Chat gibt es nicht mehr.");
    }),

    http.post(
      `${base}/api/v1/conversations/:conversationId/messages/`,
      async ({ request, params }) => {
        if (!isAuthorized(request)) return unauthorized();
        const stored = findConversation(String(params.conversationId));
        if (stored === undefined) return notFound("Diesen Chat gibt es nicht mehr.");
        const busy = stored.messages.some((message) => {
          const turn = findRun(message.run_id ?? "");
          return turn !== undefined && (turn.status === "queued" || turn.status === "running");
        });
        if (busy) {
          return HttpResponse.json(
            {
              success: false,
              error: "turn_in_progress",
              detail: "Warte, bis die letzte Antwort fertig ist.",
            },
            { status: 409 },
          );
        }
        const form = await request.formData();
        const text = form.get("text");
        if (typeof text !== "string" || text.trim() === "") {
          return HttpResponse.json(
            { success: false, error: "invalid_request", detail: "Schreib eine Nachricht." },
            { status: 400 },
          );
        }
        const files = form.getAll("files").filter((part): part is File => part instanceof File);
        const run: Run = {
          ...sampleRun(`chat-run-new-${nextRunId++}`, ""),
          kind: "chat_turn",
          conversation_id: stored.conversation.id,
          input_filenames: files.map((file) => file.name),
        };
        runs.unshift(run);
        const now = new Date().toISOString();
        const question: Message = {
          id: `msg-${nextMessageId++}`,
          role: "user",
          markdown: text,
          created_at: now,
          attachments: files.map((file) => ({ filename: file.name, size: file.size })),
          status: "done",
        };
        const answer: Message = {
          id: `msg-${nextMessageId++}`,
          role: "assistant",
          markdown: "",
          created_at: now,
          attachments: [],
          run_id: run.id,
          status: "writing",
        };
        stored.messages.push(question, answer);
        stored.conversation = {
          ...stored.conversation,
          // Like the platform: an untitled chat is named after its first question.
          title: stored.conversation.title || text.trim().slice(0, 60),
          updated_at: now,
        };
        conversations.splice(conversations.indexOf(stored), 1);
        conversations.unshift(stored);
        return HttpResponse.json({ success: true, run }, { status: 202 });
      },
    ),

    http.post(`${base}/api/v1/runs/:runId/cancel/`, ({ params }) => {
      const id = String(params.runId);
      // v1: a chat turn is stored and charged as on the web; it cannot be stopped.
      if (findRun(id)?.kind === "chat_turn") {
        return HttpResponse.json(
          {
            success: false,
            error: "run_not_cancellable",
            detail: "Eine Chat-Antwort lässt sich nicht stoppen.",
          },
          { status: 409 },
        );
      }
      updateRun(id, { status: "cancelled", result: null, credits_charged: null });
      return HttpResponse.json({
        success: true,
        run: findRun(id) ?? { ...sampleRun(id, "summary-v1"), status: "cancelled" },
      });
    }),
  ];
}
