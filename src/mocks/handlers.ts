/**
 * Mock platform for dev and tests (Mock Service Worker).
 *
 * It follows the contract's behavior where the UI depends on it: the error
 * envelope, 202 + `events_url` for runs, and SSE frames with ids and a final
 * `done`.
 */
import { delay, HttpResponse, http } from "msw";
import type {
  LocalFolder,
  Message,
  ProposalCard,
  Run,
  RunEventTiming,
  Tool,
  UpcomingAppointments,
} from "@/api/types";
import { MOCK_PLATFORM_URL } from "@/platform/browser";
import { appsHandlers } from "./apps";
import { courseHandlers } from "./courses";
import { dictationHandlers } from "./dictation";
import { editorHandlers, type WritingInput, writingFrames, writingTool } from "./editor";
import {
  activities,
  agenticTool,
  categories,
  chatAnswer,
  chatbots,
  clientConfig,
  extraCategories,
  historyRuns,
  imageTool,
  me,
  newConversation,
  renameTool,
  resultFiles,
  sampleAnswer,
  sampleRun,
  storedConversations,
  tools,
} from "./fixtures";
import { flashcardHandlers } from "./flashcards";
import { createInboxHandlers } from "./inbox";
import { learningHandlers } from "./learning";
import { meetingHandlers, meetingToolIds } from "./meetings";
import { compareTool } from "./multiFileTools";
import { nibHandlers } from "./nib";
import { samplePicture } from "./samplePicture";

export interface MockOptions {
  baseUrl?: string;
  /** Delay between streamed frames; 0 in tests. */
  frameDelayMs?: number;
  /** The tools of the desktop catalog; the sample tools by default. */
  catalog?: Tool[];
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

type Send = (type: string, data: Record<string, unknown>) => Promise<void>;

/** A stream whose frames are produced as the run goes, e.g. waiting for a tool's answer. */
function liveFrames(
  produce: (send: Send) => Promise<void>,
  frameDelayMs: number,
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let closed = false;
  return new ReadableStream({
    async start(controller) {
      controller.enqueue(encoder.encode(": keepalive\n\n"));
      let id = 0;
      const send: Send = async (type, data) => {
        id += 1;
        if (frameDelayMs > 0) await delay(frameDelayMs);
        // The reader may have gone (a view left, a test ended).
        if (closed) return;
        controller.enqueue(
          encoder.encode(
            `id: ${id}\nevent: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`,
          ),
        );
      };
      await produce(send);
      if (!closed) controller.close();
    },
    cancel() {
      closed = true;
    },
  });
}

/** How a KI-Chat turn with local folders goes in the mock. */
interface FolderTurn {
  /**
   * `sort`: look at the scans and propose moves; `apply`: run the confirmed
   * moves (then propose to put duplicates in the Recycle Bin); `clean`: put the
   * confirmed duplicates in the Recycle Bin.
   */
  step: "sort" | "apply" | "clean";
  folder: LocalFolder;
  /** With `clean`: the paths to delete. */
  paths?: string[];
  mode: string;
}

/** What the mock KI-Chat proposes for the sample folder's scans. */
const SORT_MOVES = [
  { from: "Scan_001.pdf", to: "Rechnungen/2026-03 Stadtwerke.pdf" },
  { from: "Scan_002.pdf", to: "Rechnungen/2026-04 Stadtwerke.pdf" },
  { from: "Antrag.docx", to: "Anträge/Antrag Dienstreise.docx" },
];
/** Steps of the mock's long Nibdive turn: the platform allows up to 150. */
export const LONG_TURN_STEPS = 150;
/** The long turn first adds this many slides, one line each, in a row. */
export const LONG_TURN_REPEATS = 7;
/** Where the scripted Nibdive turn's time went (`timing`, before its result). */
export const AGENT_TURN_TIMING = {
  total_ms: 253_400,
  confirm_ms: 12_000,
  steps: 13,
  fast_steps: 3,
  model_ms: 16_000,
  device_ms: 3_500,
  pc_ms: 2_100,
  settle_ms: 800,
  transfer_ms: 1_400,
} satisfies Omit<RunEventTiming, "type">;
/** Stand-in bytes of the Word overview the server renders. */
const OVERVIEW_BYTES = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x0a, 0x00, 0x00, 0x00]);

function parseFolders(raw: FormDataEntryValue | null | unknown): LocalFolder[] {
  if (raw === null || raw === undefined) return [];
  try {
    const value: unknown = typeof raw === "string" ? JSON.parse(raw) : raw;
    return Array.isArray(value)
      ? value.filter(
          (item): item is LocalFolder =>
            typeof item === "object" && item !== null && typeof item.grant === "string",
        )
      : [];
  } catch {
    return [];
  }
}

function unauthorized() {
  return HttpResponse.json(
    { success: false, error: "unauthorized", detail: "Bitte melde dich an." },
    { status: 401, headers: { "WWW-Authenticate": 'Bearer realm="uniaikit"' } },
  );
}

function isAuthorized(request: Request): boolean {
  return request.headers.get("Authorization")?.startsWith("Bearer ") ?? false;
}

function notFound(detail: string) {
  return HttpResponse.json({ success: false, error: "not_found", detail }, { status: 404 });
}

/**
 * A JSON part of a multipart body. Tests build the body with jsdom's `Blob`,
 * which MSW hands back as Node's `File`; neither is `instanceof` the other.
 */
async function jsonPart(part: FormDataEntryValue | null): Promise<Record<string, unknown>> {
  if (part === null) return {};
  const text = typeof part === "string" ? part : await part.text();
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function pageParam(url: URL, name: string, fallback: number): number {
  const value = Number.parseInt(url.searchParams.get(name) ?? "", 10);
  return Number.isNaN(value) || value < 0 ? fallback : value;
}

/** Two appointments ahead of `now` (ms) and an all-day one, earliest first, in UTC. */
export function upcomingAppointments(now: number): UpcomingAppointments {
  const at = (minutes: number) => new Date(now + minutes * 60_000).toISOString();
  const midnight = new Date(now);
  midnight.setUTCHours(24, 0, 0, 0);
  return {
    success: true,
    // ISO timestamps in UTC sort as text: the earliest first, as the contract says.
    appointments: [
      {
        id: "mock-seminar-1",
        title: "Seminar Statistik",
        start: at(12),
        end: at(102),
        all_day: false,
        location: "Hörsaal 2",
      },
      {
        id: "mock-office-hours-1",
        title: "Sprechstunde",
        start: at(45),
        end: at(75),
        all_day: false,
      },
      {
        id: "mock-excursion-1",
        title: "Exkursion",
        start: midnight.toISOString(),
        end: new Date(midnight.getTime() + 86_400_000).toISOString(),
        all_day: true,
      },
    ].sort((a, b) => a.start.localeCompare(b.start)),
    truncated: false,
    pending: false,
  };
}

/**
 * The name of an uploaded file. jsdom's `FormData` drops a file's name on the
 * way to the mock ("blob"); a test that needs the names puts each name in the
 * file's text instead (`toolFolders.test.tsx`).
 */
async function uploadedName(file: File): Promise<string> {
  return file.name === "blob" ? await file.text() : file.name;
}

function refused(error: string, detail: string) {
  return HttpResponse.json({ success: false, error, detail }, { status: 400 });
}

/** The platform reads no larger multipart request (`payload_too_large`). */
function requestTooLarge(form: FormData): Response | null {
  const max = clientConfig.upload.max_request_bytes ?? Infinity;
  let size = 0;
  for (const [, value] of form) size += typeof value === "string" ? value.length : value.size;
  return size > max
    ? HttpResponse.json(
        {
          success: false,
          error: "payload_too_large",
          detail: `Die Anfrage ist größer als ${max / (1024 * 1024)} MB.`,
        },
        { status: 413 },
      )
    : null;
}

/**
 * The files of a run's form, or the refusal the platform's run door answers
 * (`_gate_files` in its `rest_api/runs/views.py`): a tool with slots takes
 * files only as `files[<slot>]` with a slot it names, any other tool only as
 * `files`, and none more than `max_count`.
 */
function runFiles(form: FormData, tool: Tool | undefined): File[] | Response {
  const slots = new Set((tool?.accepts.files.slots ?? []).map((slot) => slot.name));
  const files: File[] = [];
  for (const [part, value] of form) {
    // A part that is not text is a file (the global `File` may be jsdom's or Node's).
    if (typeof value === "string" || part === "fields") continue;
    const slot = /^files\[([^\]]+)\]$/.exec(part)?.[1];
    if (slot === undefined ? part !== "files" || slots.size > 0 : !slots.has(slot)) {
      return refused("unknown_slot", "Dieses Werkzeug kennt dieses Dateifeld nicht.");
    }
    files.push(value);
  }
  return files.length > Math.max(1, tool?.accepts.files.max_count ?? 1)
    ? refused("too_many_files", "Dieses Werkzeug nimmt nur eine Datei.")
    : files;
}

export function createHandlers(options: MockOptions = {}) {
  const base = options.baseUrl ?? MOCK_PLATFORM_URL;
  const frameDelayMs = options.frameDelayMs ?? 120;
  let nextRunId = 1;
  const offered = options.catalog ?? [...tools, imageTool, agenticTool, renameTool, compareTool];
  // The person's runs, as the server keeps them; newest first.
  const runs: Run[] = historyRuns();
  const findRun = (id: string) => runs.find((run) => run.id === id);

  /** The multipart form that starts a material chat: the slots' files or texts, then the chat. */
  const startMaterialChat = async (form: FormData) => {
    const chatbotId = String(form.get("chatbot_id") ?? "");
    const bot = chatbots.find((candidate) => candidate.id === chatbotId);
    if (bot === undefined) return notFound("Diesen Chatbot gibt es nicht.");
    if (bot.material === undefined) {
      return HttpResponse.json(
        {
          success: false,
          error: "material_not_supported",
          detail: "Dieser Chatbot nimmt zum Start kein Material.",
        },
        { status: 400 },
      );
    }
    const texts = await jsonPart(form.get("texts"));
    const material: { label: string; filename: string }[] = [];
    for (const slot of bot.material.slots) {
      const part = form.get(`files[${slot.name}]`);
      const text = texts[slot.name];
      if (part !== null && typeof part !== "string") {
        material.push({ label: slot.label, filename: (part as File).name });
      } else if (typeof text === "string" && text.trim() !== "") {
        material.push({ label: slot.label, filename: "" });
      } else if (slot.required) {
        return HttpResponse.json(
          {
            success: false,
            error: "validation_error",
            detail: "Wähle eine Datei oder füge einen Text ein.",
            fields: { [`files[${slot.name}]`]: "Wähle eine Datei oder füge einen Text ein." },
          },
          { status: 400 },
        );
      }
    }
    const conversation = newConversation(
      `conv-new-${nextConversationId++}`,
      chatbotId,
      "",
      material,
    );
    conversations.unshift({ conversation, messages: [] });
    return HttpResponse.json({ success: true, conversation }, { status: 201 });
  };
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
  // Local folders: the turns that use them, and the tool answers they wait for.
  const folderTurns = new Map<string, FolderTurn>();
  // Runs of the editor's writing help, with what they were asked.
  const writingRuns = new Map<string, WritingInput>();
  /** What the person asked an image run to draw, by run. */
  const pictureRuns = new Map<string, string>();
  const toolAnswers = new Map<string, (form: FormData) => void>();
  const toolKey = (runId: string, callId: string) => `${runId}/${callId}`;
  const askDevice = (
    send: Send,
    runId: string,
    callId: string,
    tool: string,
    folder: LocalFolder,
    args: Record<string, unknown>,
  ) =>
    new Promise<FormData | null>((resolve) => {
      const timer = setTimeout(() => {
        toolAnswers.delete(toolKey(runId, callId));
        resolve(null);
      }, 10_000);
      toolAnswers.set(toolKey(runId, callId), (form) => {
        clearTimeout(timer);
        resolve(form);
      });
      void send("tool_request", {
        call_id: callId,
        tool,
        grant: folder.grant,
        args,
        timeout_seconds: 10,
      });
    });

  // Nibdive turns (`desktop_agent_turn`): their mode, and the call each waits for.
  const agentTurns = new Map<string, { mode: string; long: boolean }>();
  const agentWaiting = new Map<string, () => void>();
  const agentKeys = new Map<string, string>();
  const askScreen = (
    send: Send,
    runId: string,
    callId: string,
    args: Record<string, unknown>,
    confirmLabel?: string,
  ) =>
    new Promise<FormData | null>((resolve) => {
      const timer = setTimeout(() => {
        toolAnswers.delete(toolKey(runId, callId));
        resolve(null);
      }, 120_000);
      const done = (form: FormData | null) => {
        clearTimeout(timer);
        agentWaiting.delete(runId);
        resolve(form);
      };
      toolAnswers.set(toolKey(runId, callId), done);
      agentWaiting.set(runId, () => {
        toolAnswers.delete(toolKey(runId, callId));
        done(null);
      });
      void send("tool_request", {
        call_id: callId,
        tool: "screen_act",
        grant: "screen",
        args,
        timeout_seconds: 120,
        ...(confirmLabel !== undefined && { confirm: "always", confirm_label: confirmLabel }),
      });
    });

  /**
   * The scripted turn: look, act, ask once before it saves, then report (or
   * only show). A long one (a task about a „Foliensatz“) logs
   * `LONG_TURN_STEPS` steps, as a slide deck built in PowerPoint would.
   */
  const agentTurnStream = (run: Run, { mode, long }: { mode: string; long: boolean }) =>
    liveFrames(async (send) => {
      const capture = { max_edge: 1280, quality: 70 };
      const canceled = () => findRun(run.id)?.status === "canceled";
      const finish = async (markdown: string) => {
        const result = { markdown, files: [] };
        updateRun(run.id, {
          status: "succeeded",
          finished_at: new Date().toISOString(),
          credits_charged: "2.00",
          result,
        });
        await send("timing", AGENT_TURN_TIMING);
        await send("result", { result });
        await send("done", {
          status: "succeeded",
          credits_charged: "2.00",
          credit_balance: "117.00",
        });
      };
      const stopped = async () => {
        await send("error", { code: "stopped", message: "" });
        await send("done", { status: "canceled" });
      };
      await send("status", { status: "running", phase: "looking", filename: null });
      await askScreen(send, run.id, "s-look", { actions: [], capture });
      if (canceled()) return stopped();
      if (long) {
        await send("status", { status: "running", phase: "acting", filename: null });
        // Lines repeated in a row, as a batch that adds slides sends them.
        for (let slide = 1; slide <= LONG_TURN_REPEATS; slide += 1) {
          await send("activity", { text: "Klickt auf „Neue Folie“" });
        }
        for (let step = 1; step <= LONG_TURN_STEPS; step += 1) {
          await send("activity", { text: `Folie bearbeiten, Schritt ${step}` });
        }
        if (canceled()) return stopped();
        return finish("Der Foliensatz hat jetzt **5 Folien**.");
      }
      if (mode === "show") {
        await send("activity", { text: "Zeigt auf „Seitenränder“" });
        await askScreen(send, run.id, "s-show", {
          actions: [
            { type: "point", x: 220, y: 160, label: "Seitenränder" },
            { type: "say", text: "Hier stellst du die Seitenränder ein." },
          ],
          capture,
        });
        if (canceled()) return stopped();
        return finish("Ich habe dir gezeigt, wo du die Seitenränder einstellst.");
      }
      await send("status", { status: "running", phase: "acting", filename: null });
      await send("activity", { text: "Klickt auf „Datei“" });
      await askScreen(send, run.id, "s-click", {
        actions: [{ type: "click", x: 40, y: 24 }],
        capture,
      });
      if (canceled()) return stopped();
      await send("activity", { text: "Notiz: Speichern mit Strg+S" });
      const answer = await askScreen(
        send,
        run.id,
        "s-save",
        { actions: [{ type: "key", keys: "ctrl+s" }], capture },
        "Das Dokument „Bericht.docx“ speichern.",
      );
      if (canceled()) return stopped();
      const declined = answer?.get("error_code") === "not_confirmed";
      return finish(
        declined
          ? "Ich habe nichts gespeichert, weil du es nicht bestätigt hast."
          : "Erledigt: Ich habe „Bericht.docx“ gespeichert.",
      );
    }, frameDelayMs);

  /** Adds a turn's question and its answer being written, as `sendMessage` stores them. */
  const storeTurn = (
    stored: NonNullable<ReturnType<typeof findConversation>>,
    run: Run,
    text: string,
    attachments: Message["attachments"],
  ) => {
    const now = new Date().toISOString();
    stored.messages.push(
      {
        id: `msg-${nextMessageId++}`,
        role: "user",
        markdown: text,
        created_at: now,
        attachments,
        status: "done",
      },
      {
        id: `msg-${nextMessageId++}`,
        role: "assistant",
        markdown: "",
        created_at: now,
        attachments: [],
        run_id: run.id,
        status: "writing",
      },
    );
    stored.conversation = {
      ...stored.conversation,
      // Like the platform: an untitled chat is named after its first question.
      title: stored.conversation.title || text.trim().slice(0, 60),
      updated_at: now,
    };
    conversations.splice(conversations.indexOf(stored), 1);
    conversations.unshift(stored);
  };

  const answerOf = (run: Run | undefined) =>
    findConversation(run?.conversation_id ?? "")?.messages.find(
      (message) => message.run_id === run?.id,
    );

  /** The stream of a KI-Chat turn with a local folder. */
  const folderTurnStream = (run: Run, turn: FolderTurn) =>
    liveFrames(async (send) => {
      const { folder } = turn;
      await send("status", { status: "running", phase: "thinking", filename: null });
      const moveAndWrite = async () => {
        await askDevice(send, run.id, "c-move", "move_files", folder, { moves: SORT_MOVES });
        await askDevice(send, run.id, "c-write", "write_file", folder, {
          path: "Übersicht.docx",
          content_url: `/api/v1/runs/${run.id}/tool-calls/c-write/content/`,
          content_type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          size: OVERVIEW_BYTES.length,
          expected_version: null,
        });
      };
      /** Copies the search finds, e.g. „Scan_001 (Kopie).pdf“. */
      const findCopies = async (): Promise<string[]> => {
        const form = await askDevice(send, run.id, "c-copies", "search_files", folder, {
          query: "(Kopie)",
        });
        const raw = form?.get("result");
        if (typeof raw !== "string") return [];
        const matches = (JSON.parse(raw) as { matches?: { path?: unknown }[] }).matches ?? [];
        return matches
          .map((match) => match.path)
          .filter((path): path is string => typeof path === "string" && path.includes("(Kopie)"));
      };
      const sorted =
        "Erledigt: Die Scans sind einsortiert, die Übersicht steht in „Übersicht.docx“.";
      const deleteProposal = (paths: string[]): ProposalCard => ({
        id: `prop-del-${run.id}`,
        summary:
          paths.length === 1
            ? "Der Chat möchte eine doppelte Datei in den Papierkorb legen."
            : `Der Chat möchte ${paths.length} doppelte Dateien in den Papierkorb legen.`,
        action: "In den Papierkorb",
        tool: "delete_files",
        effect: "destructive",
        grant: folder.grant,
        params: { paths },
        credits: null,
        status: "pending",
      });
      let markdown: string;
      let proposal: ProposalCard | null = null;
      if (turn.step === "clean") {
        await askDevice(send, run.id, "c-delete", "delete_files", folder, {
          paths: turn.paths ?? [],
        });
        markdown = "Erledigt: Die doppelten Dateien liegen jetzt im Papierkorb.";
      } else if (turn.step === "apply") {
        await moveAndWrite();
        const copies = await findCopies();
        markdown = sorted;
        if (copies.length > 0) {
          proposal = deleteProposal(copies);
          markdown = `${sorted} Außerdem habe ich doppelte Dateien gefunden.`;
        }
      } else {
        await askDevice(send, run.id, "c-list", "list_files", folder, {});
        await askDevice(send, run.id, "c-read", "read_file", folder, { path: "Scan_001.pdf" });
        if (turn.mode === "auto") {
          await moveAndWrite();
          const copies = await findCopies();
          markdown = sorted;
          if (copies.length > 0) {
            await askDevice(send, run.id, "c-delete", "delete_files", folder, { paths: copies });
            markdown = `${sorted} Doppelte Dateien liegen im Papierkorb.`;
          }
        } else {
          proposal = {
            id: `prop-${run.id}`,
            summary: `Der Chat möchte ${SORT_MOVES.length} Dateien verschieben.`,
            tool: "move_files",
            effect: "write",
            grant: folder.grant,
            params: { moves: SORT_MOVES },
            credits: null,
            status: "pending",
          };
          markdown = "Ich schlage vor, die Scans nach Art und Monat zu ordnen.";
        }
      }
      if (proposal !== null) await send("approval_request", { proposal });
      for (const text of [markdown]) await send("delta", { text });
      const result = { markdown, files: [] };
      updateRun(run.id, {
        status: "succeeded",
        finished_at: new Date().toISOString(),
        credits_charged: "1.00",
        result,
      });
      const answer = answerOf(run);
      if (answer !== undefined) {
        answer.markdown = markdown;
        answer.status = "done";
        answer.proposal = proposal;
      }
      await send("result", { result });
      await send("done", {
        status: "succeeded",
        credits_charged: "1.00",
        credit_balance: "119.00",
      });
    }, frameDelayMs);

  return [
    ...createInboxHandlers({ baseUrl: base }),
    ...nibHandlers(base, frameDelayMs, isAuthorized, unauthorized),
    ...learningHandlers(base, frameDelayMs),
    ...dictationHandlers(base, isAuthorized, unauthorized),
    ...appsHandlers(base, isAuthorized, unauthorized),
    ...flashcardHandlers(base, isAuthorized, unauthorized),
    ...courseHandlers(base, isAuthorized, unauthorized),
    ...meetingHandlers(base, isAuthorized, unauthorized),
    ...editorHandlers(base, isAuthorized, unauthorized),
    http.get(`${base}/api/v1/client/config/`, () => HttpResponse.json(clientConfig)),

    // Nib's appointment reminders: the core reads this, the web view never does.
    // Usage reports: answered like the platform, kept nowhere.
    http.post(`${base}/api/v1/desktop/telemetry/`, ({ request }) => {
      if (!isAuthorized(request)) return unauthorized();
      return HttpResponse.json({ success: true });
    }),
    http.delete(`${base}/api/v1/desktop/telemetry/:installationId/`, ({ request }) => {
      if (!isAuthorized(request)) return unauthorized();
      return HttpResponse.json({ success: true });
    }),

    http.get(`${base}/api/v1/calendar/upcoming/`, ({ request }) => {
      if (!isAuthorized(request)) return unauthorized();
      const hours = Number(new URL(request.url).searchParams.get("hours") ?? "24");
      if (!Number.isInteger(hours) || hours < 1 || hours > 48) {
        return HttpResponse.json(
          { success: false, code: "validation_error", detail: "hours: 1–48" },
          { status: 400 },
        );
      }
      return HttpResponse.json(upcomingAppointments(Date.now()));
    }),

    http.get(`${base}/api/v1/me/`, ({ request }) =>
      isAuthorized(request) ? HttpResponse.json(me) : unauthorized(),
    ),

    http.get(`${base}/api/v1/tools/`, ({ request }) => {
      if (!isAuthorized(request)) return unauthorized();
      return HttpResponse.json({
        success: true,
        total: offered.length,
        count: offered.length,
        limit: 50,
        offset: 0,
        tools: offered,
        categories: [...categories, ...extraCategories],
        activities,
      });
    }),

    http.post(`${base}/api/v1/runs/`, async ({ request }) => {
      if (!isAuthorized(request)) return unauthorized();
      const form = await request.formData();
      const tooLarge = requestTooLarge(form);
      if (tooLarge !== null) return tooLarge;
      const toolId = form.get("tool_id");
      const tool = offered.find((candidate) => candidate.id === toolId);
      const known =
        tool !== undefined || toolId === writingTool.id || meetingToolIds.includes(String(toolId));
      if (typeof toolId !== "string" || !known) {
        return notFound("Dieses Werkzeug gibt es nicht.");
      }
      const files = runFiles(form, tool);
      if (files instanceof Response) return files;
      const fields = form.get("fields");
      const run: Run = {
        ...sampleRun(`run-${nextRunId++}`, toolId),
        input_filenames:
          toolId === renameTool.id
            ? await Promise.all(files.map(uploadedName))
            : files.map((file) => file.name),
        rerun: { fields: await jsonPart(fields) },
      };
      runs.unshift(run);
      if (toolId === imageTool.id) {
        const text = form.get("text");
        pictureRuns.set(run.id, typeof text === "string" ? text.trim() : "");
      }
      if (toolId === writingTool.id) {
        const text = form.get("text");
        writingRuns.set(run.id, {
          text: typeof text === "string" ? text : "",
          fields: run.rerun?.fields ?? {},
        });
      }
      return HttpResponse.json(
        { success: true, run },
        { status: 202, headers: { Location: `/api/v1/runs/${run.id}/` } },
      );
    }),

    http.get(`${base}/api/v1/runs/`, ({ request }) => {
      if (!isAuthorized(request)) return unauthorized();
      const url = new URL(request.url);
      const kind = url.searchParams.get("kind");
      const toolId = url.searchParams.get("tool_id");
      const limit = Math.min(pageParam(url, "limit", 20) || 20, 100);
      const offset = pageParam(url, "offset", 0);
      const matching = runs.filter(
        (run) =>
          (kind === null || run.kind === kind) && (toolId === null || run.tool?.id === toolId),
      );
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
      const folderTurn = folderTurns.get(String(params.runId));
      const agentTurn = agentTurns.get(String(params.runId));
      const writing = writingRuns.get(String(params.runId));
      if (run !== undefined && writing !== undefined) {
        writingRuns.delete(run.id);
        const frames = writingFrames(writing);
        const result = frames.find(([type]) => type === "result")?.[1].result as Run["result"];
        updateRun(run.id, {
          status: "succeeded",
          finished_at: new Date().toISOString(),
          credits_charged: "0.50",
          result: result ?? null,
        });
        return new HttpResponse(sseFrames(frames, frameDelayMs), {
          headers: {
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-cache",
          },
        });
      }
      if (run !== undefined && agentTurn !== undefined) {
        agentTurns.delete(run.id);
        return new HttpResponse(agentTurnStream(run, agentTurn), {
          headers: {
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-cache",
          },
        });
      }
      if (run !== undefined && folderTurn !== undefined) {
        folderTurns.delete(run.id);
        return new HttpResponse(folderTurnStream(run, folderTurn), {
          headers: {
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-cache",
          },
        });
      }
      const description = pictureRuns.get(String(params.runId));
      if (run !== undefined && description !== undefined) {
        pictureRuns.delete(run.id);
        const result: Run["result"] = {
          kind: "image",
          markdown: description,
          suggested_filename: "Bild",
          files: [
            {
              id: "image-1",
              filename: "Bild.png",
              content_type: "image/png",
              size: samplePicture().length,
              url: `/api/v1/runs/${run.id}/files/image-1/`,
            },
          ],
        };
        updateRun(run.id, {
          status: "succeeded",
          finished_at: new Date().toISOString(),
          credits_charged: "2.00",
          result,
        });
        return new HttpResponse(
          sseFrames(
            [
              ["status", { status: "running", phase: "thinking", filename: null }],
              ["result", { result }],
              ["done", { status: "succeeded", credits_charged: "2.00", credit_balance: "118.00" }],
            ],
            frameDelayMs,
          ),
          {
            headers: {
              "Content-Type": "text/event-stream; charset=utf-8",
              "Cache-Control": "no-cache",
            },
          },
        );
      }
      if (run !== undefined && run.tool?.id === renameTool.id) {
        // Each file comes back under a new name: „Umbenannt – <name>“.
        const files = (run.input_filenames ?? []).map((name, index) => ({
          id: `file-${index + 1}`,
          filename: `Umbenannt – ${name}`,
          content_type: "application/pdf",
          size: null,
          url: `/api/v1/runs/${run.id}/files/file-${index + 1}/`,
        }));
        const result: Run["result"] = {
          kind: "files",
          markdown: `${files.length} Dateien umbenannt.`,
          files,
          documents: (
            [
              ["md", "text/markdown"],
              ["docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
              ["pdf", "application/pdf"],
            ] as const
          ).map(([id, content_type]) => ({
            id,
            filename: `Bericht.${id}`,
            content_type,
            size: null,
            url: `/api/v1/runs/${run.id}/files/${id}/`,
          })),
        };
        updateRun(run.id, {
          status: "succeeded",
          finished_at: new Date().toISOString(),
          credits_charged: "1.00",
          result,
        });
        return new HttpResponse(
          sseFrames(
            [
              ["status", { status: "running", phase: "thinking", filename: null }],
              ["result", { result }],
              ["done", { status: "succeeded", credits_charged: "1.00", credit_balance: "119.00" }],
            ],
            frameDelayMs,
          ),
          {
            headers: {
              "Content-Type": "text/event-stream; charset=utf-8",
              "Cache-Control": "no-cache",
            },
          },
        );
      }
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
      const file = [...(result?.files ?? []), ...(result?.documents ?? [])].find(
        (candidate) => candidate.id === params.fileId,
      );
      if (result === undefined || result === null || file === undefined) {
        return notFound("Diese Datei gibt es nicht.");
      }
      if (result.kind === "image") {
        return new HttpResponse(samplePicture(), {
          headers: { "Content-Type": file.content_type },
        });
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
      const onlyBot = url.searchParams.get("chatbot_id");
      const notBot = url.searchParams.get("exclude_chatbot_id");
      const matching = conversations
        .map((stored) => stored.conversation)
        .filter(
          (conversation) =>
            conversation.title.toLowerCase().includes(query) &&
            (onlyBot === null || conversation.chatbot.id === onlyBot) &&
            (notBot === null || conversation.chatbot.id !== notBot),
        );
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
      if (request.headers.get("Content-Type")?.startsWith("multipart/form-data")) {
        const form = await request.formData();
        return requestTooLarge(form) ?? startMaterialChat(form);
      }
      const body = (await request.json()) as { chatbot_id?: unknown; title?: unknown };
      const chatbotId = typeof body.chatbot_id === "string" ? body.chatbot_id : "";
      const chosen = chatbots.find((bot) => bot.id === chatbotId);
      if (chosen === undefined) {
        return notFound("Diesen Chatbot gibt es nicht.");
      }
      if (chosen.material !== undefined) {
        return HttpResponse.json(
          {
            success: false,
            error: "material_missing",
            detail:
              "Für diesen Chat fehlt noch das Material: Wähle eine Datei oder füge einen Text ein.",
          },
          { status: 400 },
        );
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
        const tooLarge = requestTooLarge(form);
        if (tooLarge !== null) return tooLarge;
        if (form.getAll("files").length > (clientConfig.upload.max_chat_attachments ?? Infinity)) {
          return refused("too_many_attachments", "Das sind zu viele Anhänge für eine Nachricht.");
        }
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
        const folders = parseFolders(form.get("local_folders"));
        const firstFolder = folders[0];
        if (firstFolder !== undefined) {
          if (stored.conversation.chatbot.id !== "generalchat-v1") {
            return HttpResponse.json(
              {
                success: false,
                error: "local_folders_unavailable",
                detail: "Ordner auf dem PC kann nur der KI-Chat nutzen.",
              },
              { status: 409 },
            );
          }
          const mode = form.get("folder_mode");
          folderTurns.set(run.id, {
            step: "sort",
            folder: firstFolder,
            mode: typeof mode === "string" ? mode : "ask",
          });
        }
        runs.unshift(run);
        storeTurn(
          stored,
          run,
          text,
          files.map((file) => ({ filename: file.name, size: file.size })),
        );
        return HttpResponse.json({ success: true, run }, { status: 202 });
      },
    ),

    http.post(`${base}/api/v1/desktop-agent/turns/`, async ({ request }) => {
      if (!isAuthorized(request)) return unauthorized();
      const failure = (status: number, error: string, detail: string) =>
        HttpResponse.json({ success: false, error, detail }, { status });
      const caps = request.headers.get("X-UniAiKit-Client") ?? "";
      if (!/caps=[^)]*\bcomputer_use\b/.test(caps)) {
        return failure(409, "computer_use_unavailable", "Diese App meldet Nibdive nicht an.");
      }
      if (!clientConfig.features.computer_use) {
        return failure(
          403,
          "computer_use_disabled",
          "Nibdive ist auf dieser Plattform nicht freigeschaltet.",
        );
      }
      const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
      const task = typeof body?.task === "string" ? body.task.trim() : "";
      const screen = body?.screen as Record<string, unknown> | undefined;
      const mode = body?.mode ?? "act";
      if (task === "" || task.length > 2000 || typeof screen?.width !== "number") {
        return failure(400, "validation_error", "Beschreibe die Aufgabe und den Bildschirm.");
      }
      if (mode !== "act" && mode !== "show") {
        return failure(400, "validation_error", "Dieser Modus ist unbekannt.");
      }
      const key = request.headers.get("Idempotency-Key") ?? "";
      const fingerprint = JSON.stringify(body);
      if (key !== "" && agentKeys.has(key) && agentKeys.get(key) !== fingerprint) {
        return failure(
          422,
          "idempotency_key_reused",
          "Dieser Schlüssel gehörte zu einer anderen Anfrage.",
        );
      }
      if (key !== "") agentKeys.set(key, fingerprint);
      const run: Run = {
        ...sampleRun(`agent-run-${nextRunId++}`, ""),
        kind: "desktop_agent_turn",
      };
      runs.unshift(run);
      agentTurns.set(run.id, { mode: String(mode), long: task.includes("Foliensatz") });
      return HttpResponse.json(
        { success: true, run },
        { status: 202, headers: { Location: `/api/v1/runs/${run.id}/` } },
      );
    }),

    http.post(`${base}/api/v1/runs/:runId/tool-results/`, async ({ request, params }) => {
      if (!isAuthorized(request)) return unauthorized();
      const form = await request.formData();
      const callId = form.get("call_id");
      const key = toolKey(String(params.runId), typeof callId === "string" ? callId : "");
      const waiting = toolAnswers.get(key);
      if (waiting === undefined) {
        return HttpResponse.json(
          { success: false, error: "call_not_pending", detail: "Dieser Aufruf wartet nicht mehr." },
          { status: 409 },
        );
      }
      toolAnswers.delete(key);
      waiting(form);
      return HttpResponse.json({ success: true });
    }),

    http.get(`${base}/api/v1/runs/:runId/tool-calls/:callId/content/`, ({ request }) => {
      if (!isAuthorized(request)) return unauthorized();
      return new HttpResponse(OVERVIEW_BYTES, {
        headers: { "Content-Type": "application/octet-stream" },
      });
    }),

    http.post(`${base}/api/v1/runs/:runId/approvals/`, async ({ request, params }) => {
      if (!isAuthorized(request)) return unauthorized();
      const asked = findRun(String(params.runId));
      const body = (await request.json()) as {
        proposal_id?: unknown;
        decision?: unknown;
        local_folders?: unknown;
        folder_mode?: unknown;
      };
      const answer = answerOf(asked);
      const proposal = answer?.proposal;
      if (asked === undefined || proposal == null || proposal.id !== body.proposal_id) {
        return notFound("Diesen Vorschlag gibt es nicht.");
      }
      if (proposal.status !== "pending") {
        return HttpResponse.json(
          {
            success: false,
            error: "proposal_not_pending",
            detail: "Über diesen Vorschlag ist schon entschieden.",
          },
          { status: 409 },
        );
      }
      if (body.decision === "dismiss") {
        proposal.status = "dismissed";
        return HttpResponse.json({ success: true, status: "dismissed" });
      }
      const stored = findConversation(asked.conversation_id ?? "");
      const folder = parseFolders(body.local_folders)[0];
      if (stored === undefined || folder === undefined) {
        return HttpResponse.json(
          {
            success: false,
            error: "local_folders_unavailable",
            detail: "Der Ordner ist in diesem Chat nicht mehr freigegeben.",
          },
          { status: 409 },
        );
      }
      proposal.status = "applied";
      const run: Run = {
        ...sampleRun(`chat-run-new-${nextRunId++}`, ""),
        kind: "chat_turn",
        conversation_id: stored.conversation.id,
      };
      runs.unshift(run);
      const paths = Array.isArray(proposal.params.paths)
        ? proposal.params.paths.filter((path): path is string => typeof path === "string")
        : [];
      folderTurns.set(run.id, {
        step: proposal.tool === "delete_files" ? "clean" : "apply",
        folder,
        mode: typeof body.folder_mode === "string" ? body.folder_mode : "ask",
        paths,
      });
      storeTurn(stored, run, "Weiter mit dem bestätigten Vorschlag", []);
      return HttpResponse.json({ success: true, run }, { status: 202 });
    }),

    http.post(`${base}/api/v1/runs/:runId/cancel/`, ({ params }) => {
      const id = String(params.runId);
      // v1: a chat turn is stored and charged as on the web; it cannot be stopped.
      if (findRun(id)?.kind === "chat_turn") {
        return HttpResponse.json(
          {
            success: false,
            error: "run_not_cancelable",
            detail: "Eine Chat-Antwort lässt sich nicht stoppen.",
          },
          { status: 409 },
        );
      }
      updateRun(id, { status: "canceled", result: null, credits_charged: null });
      // A turn waiting for the PC's answer ends with the stop.
      agentWaiting.get(id)?.();
      return HttpResponse.json({
        success: true,
        run: findRun(id) ?? { ...sampleRun(id, "summary-v1"), status: "canceled" },
      });
    }),
  ];
}
