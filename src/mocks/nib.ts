/**
 * Mock of Nib (contract 1.2.0, tag `assistants`): the profile and settings,
 * the memories, Nib's turns as `assistant_turn` runs with a
 * `result.assistant`, and decisions on its cards. Spread into
 * `createHandlers` (`handlers.ts`) before the generic run routes: the event
 * stream of a Nib turn is answered here, every other run falls through.
 *
 * The state lives in the module so tests can look at what the app sent
 * (`nibMock.turns`) and start fresh (`resetNibMock`).
 */
import { delay, HttpResponse, http } from "msw";
import type {
  AssistantResult,
  AssistantTurnRequest,
  NibMemory,
  NibProfile,
  NibSettingsUpdate,
  Run,
} from "@/api/types";

export function nibProfileFixture(): NibProfile {
  return {
    display_name: "Nib",
    enabled: true,
    active: true,
    site_memory_available: true,
    memory_enabled: true,
    memory_active: true,
    memory_consent: {
      text: "Nib leitet aus Deinen Nachrichten Erinnerungen ab und nutzt sie in späteren Gesprächen.",
      help: "Du kannst Erinnerungen jederzeit ansehen und löschen.",
      consented_at: "2026-12-01T09:00:00Z",
    },
    site_auto_archive_available: true,
    memory_auto_archive_enabled: false,
    project_memory_expiry_days: 30,
    tone: { playful: 3, verbosity: 3, minimum: 1, maximum: 5, default: 3 },
    has_custom_ghost: false,
    equipped_outfit: null,
    web_url: "https://platform.mock/nib/einstellungen/",
    chat_url: "https://platform.mock/nib/",
  };
}

export function nibMemoriesFixture(): NibMemory[] {
  return [
    {
      id: "mem-1",
      title: "Unterrichtet Mathematik",
      type: "fact",
      icon: "📌",
      excerpt: "Unterrichtet Mathematik und Physik in der Oberstufe.",
      created_at: "2026-11-20",
      last_confirmed_at: null,
      expires_at: null,
      confidence: "hoch",
      confirmable: false,
    },
    {
      id: "mem-2",
      title: "Projekt Klimawoche",
      type: "project",
      icon: "🗂️",
      excerpt: "Plant für Januar eine Projektwoche zum Klima.",
      created_at: "2026-12-02",
      last_confirmed_at: "2026-12-02",
      expires_at: "2027-01-01",
      confidence: "mittel",
      confirmable: true,
    },
  ];
}

interface PendingTurn {
  run: Run;
  body: AssistantTurnRequest;
}

interface NibMockState {
  profile: NibProfile;
  memories: NibMemory[];
  /** Every turn body the app sent, oldest first. */
  turns: AssistantTurnRequest[];
  pending: Map<string, PendingTurn>;
  /** Proposal id → status, as the server keeps the cards. */
  proposals: Map<string, string>;
  /** Proposal id → the params the last approval sent. */
  approvals: Map<string, unknown>;
  nextRun: number;
}

function freshState(): NibMockState {
  return {
    profile: nibProfileFixture(),
    memories: nibMemoriesFixture(),
    turns: [],
    pending: new Map(),
    proposals: new Map(),
    approvals: new Map(),
    nextRun: 1,
  };
}

export const nibMock: NibMockState = freshState();

export function resetNibMock(): void {
  Object.assign(nibMock, freshState());
}

/** The answer of a turn: a greeting, or an answer with every kind of card. */
export function nibAnswer(body: AssistantTurnRequest, turn: number): AssistantResult {
  if (body.kind === "welcome") {
    return {
      response: "Hallo, ich bin **Nib**! Schön, dass Du da bist. Wobei kann ich Dir helfen?",
      message_id: null,
      signature: `sig-welcome-${turn}`,
      proposals: [],
      activities: [],
      suggestions: [],
      quick_replies: ["Welche Werkzeuge passen zu mir?", "Erzähl mir von Dir"],
      notices: [],
      unlocked_achievements: [],
      pending_level_ups: [],
    };
  }
  return {
    response:
      "Für Deine Texte passt das Werkzeug **Zusammenfassung**. Soll ich Dir eine Notiz dazu in Deine Nachrichten legen?",
    message_id: null,
    signature: `sig-${turn}`,
    proposals: [
      {
        id: `nib-proposal-${turn}`,
        action: "inbox.send_to_self",
        title: "Notiz an Dich",
        summary: "Eine Nachricht an Dich mit dem Hinweis auf das Werkzeug.",
        status: "pending",
        fields: [{ name: "text", label: "Text der Notiz", type: "textarea", required: true }],
        params: { text: "Werkzeug „Zusammenfassung“ ausprobieren." },
        rows: null,
        before: null,
      },
    ],
    activities: [],
    suggestions: [
      {
        id: "summary-v1",
        name: "Zusammenfassung",
        description: "Fasst Texte und Dokumente zusammen.",
        icon: "📄",
        full_url: "/tools/summary-v1/",
      },
      {
        id: "chat-general",
        name: "Allgemeiner Assistent",
        description: "Ein Chatbot für alles.",
        icon: "💬",
        full_url: "/chat/general/",
      },
    ],
    quick_replies: ["Ja, gern", "Nein, danke"],
    notices: [],
    unlocked_achievements:
      turn === 2 ? [{ title: "Erstes Gespräch", label: "Erfolg freigeschaltet", icon: "🎉" }] : [],
    pending_level_ups: [],
  };
}

const json = (body: unknown, status = 200) => HttpResponse.json(body as object, { status });
const refuse = (status: number, error: string, detail: string) =>
  json({ success: false, error, detail }, status);

function sse(frames: [string, Record<string, unknown>][], frameDelayMs: number) {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    async start(controller) {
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

const SETTING_FIELDS = [
  "nib_enabled",
  "memory_enabled",
  "memory_auto_archive_enabled",
  "tone_playful",
  "tone_verbosity",
] as const;

function applySettings(profile: NibProfile, change: NibSettingsUpdate): NibProfile {
  const next = { ...profile, tone: { ...profile.tone } };
  if (change.nib_enabled !== undefined) {
    next.enabled = change.nib_enabled;
    next.active = change.nib_enabled;
  }
  if (change.memory_enabled !== undefined) {
    next.memory_enabled = change.memory_enabled;
    next.memory_consent = {
      ...next.memory_consent,
      consented_at: change.memory_enabled ? new Date().toISOString() : null,
    };
  }
  if (change.memory_auto_archive_enabled !== undefined) {
    next.memory_auto_archive_enabled = change.memory_auto_archive_enabled;
  }
  if (change.tone_playful !== undefined) next.tone.playful = change.tone_playful;
  if (change.tone_verbosity !== undefined) next.tone.verbosity = change.tone_verbosity;
  next.memory_active = next.active && next.memory_enabled && next.site_memory_available;
  return next;
}

function settingsProblem(profile: NibProfile, change: Record<string, unknown>): string | null {
  for (const [key, value] of Object.entries(change)) {
    if (!(SETTING_FIELDS as readonly string[]).includes(key)) return key;
    if (key.startsWith("tone_")) {
      if (
        typeof value !== "number" ||
        !Number.isInteger(value) ||
        value < profile.tone.minimum ||
        value > profile.tone.maximum
      ) {
        return key;
      }
    } else if (typeof value !== "boolean") {
      return key;
    }
  }
  return null;
}

export function nibHandlers(
  base: string,
  frameDelayMs: number,
  isAuthorized: (request: Request) => boolean,
  unauthorized: () => Response,
) {
  const memoryList = () => ({
    success: true,
    memories: nibMock.memories,
    total: nibMock.memories.length,
    memory_full: false,
  });
  const findMemory = (id: unknown) => nibMock.memories.find((memory) => memory.id === id);
  const memoryNotFound = () =>
    refuse(404, "memory_not_found", "Diese Erinnerung gibt es nicht (mehr).");

  return [
    http.get(`${base}/api/v1/assistants/nib/`, ({ request }) => {
      if (!isAuthorized(request)) return unauthorized();
      return json({ success: true, nib: nibMock.profile });
    }),

    http.patch(`${base}/api/v1/assistants/nib/settings/`, async ({ request }) => {
      if (!isAuthorized(request)) return unauthorized();
      const change = (await request.json()) as Record<string, unknown>;
      const problem = settingsProblem(nibMock.profile, change);
      if (problem !== null) {
        return refuse(400, "validation_error", `Der Wert für „${problem}“ ist ungültig.`);
      }
      const next = applySettings(nibMock.profile, change as NibSettingsUpdate);
      const others = Object.keys(change).some((key) => key !== "nib_enabled");
      if (others && !next.enabled) {
        return refuse(409, "nib_switched_off", "Schalte Nib zuerst ein.");
      }
      nibMock.profile = next;
      return json({ success: true, nib: nibMock.profile });
    }),

    http.get(`${base}/api/v1/assistants/nib/memories/`, ({ request }) => {
      if (!isAuthorized(request)) return unauthorized();
      return json(memoryList());
    }),

    http.post(`${base}/api/v1/assistants/nib/memories/delete-all/`, ({ request }) => {
      if (!isAuthorized(request)) return unauthorized();
      const deleted = nibMock.memories.length;
      nibMock.memories = [];
      return json({ ...memoryList(), deleted });
    }),

    http.post(
      `${base}/api/v1/assistants/nib/memories/:memoryId/confirm/`,
      ({ request, params }) => {
        if (!isAuthorized(request)) return unauthorized();
        const memory = findMemory(params.memoryId);
        if (memory === undefined) return memoryNotFound();
        memory.last_confirmed_at = new Date().toISOString().slice(0, 10);
        memory.expires_at = "2027-02-01";
        return json(memoryList());
      },
    ),

    http.post(`${base}/api/v1/assistants/nib/memories/:memoryId/delete/`, ({ request, params }) => {
      if (!isAuthorized(request)) return unauthorized();
      if (findMemory(params.memoryId) === undefined) return memoryNotFound();
      nibMock.memories = nibMock.memories.filter((memory) => memory.id !== params.memoryId);
      return json(memoryList());
    }),

    http.post(`${base}/api/v1/assistants/nib/turns/`, async ({ request }) => {
      if (!isAuthorized(request)) return unauthorized();
      if (!nibMock.profile.active) {
        return refuse(403, "nib_disabled", "Nib ist für Dich gerade nicht verfügbar.");
      }
      const body = (await request.json()) as AssistantTurnRequest;
      const kind = body.kind ?? "message";
      if (kind === "message" && !body.message?.trim()) {
        return refuse(400, "validation_error", "Schreib bitte eine Nachricht.");
      }
      nibMock.turns.push(body);
      const id = `nib-turn-${nibMock.nextRun++}`;
      const run: Run = {
        id,
        kind: "assistant_turn",
        status: "running",
        tool: null,
        conversation_id: null,
        assistant_key: "nib",
        input_filenames: [],
        created_at: new Date().toISOString(),
        finished_at: null,
        credits_charged: null,
        events_url: `/api/v1/runs/${id}/events/`,
        result: null,
        error: null,
        rerun: null,
      };
      nibMock.pending.set(id, { run, body });
      return json({ success: true, run }, 202);
    }),

    // Only Nib's runs; every other run falls through to the generic stream.
    http.get(`${base}/api/v1/runs/:runId/events/`, ({ request, params }) => {
      const turn = nibMock.pending.get(String(params.runId));
      if (turn === undefined) return undefined;
      if (!isAuthorized(request)) return unauthorized();
      nibMock.pending.delete(turn.run.id);
      const number = Number.parseInt(turn.run.id.replace("nib-turn-", ""), 10);
      const assistant = nibAnswer(turn.body, number);
      for (const proposal of assistant.proposals ?? []) {
        nibMock.proposals.set(proposal.id, "pending");
      }
      const frames: [string, Record<string, unknown>][] = [
        ["status", { status: "running", phase: "thinking", filename: null }],
        ...(turn.body.kind === "welcome"
          ? []
          : ([
              ["status", { status: "running", phase: "reading", filename: null }],
              ["activity", { text: "Nib schaut im Werkzeugkatalog nach …" }],
            ] as [string, Record<string, unknown>][])),
        ["result", { result: { markdown: assistant.response, files: [], assistant } }],
        ["done", { status: "succeeded", credits_charged: "0.20", credit_balance: "119.80" }],
      ];
      return new HttpResponse(sse(frames, frameDelayMs), {
        headers: {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache",
        },
      });
    }),

    http.post(`${base}/api/v1/proposals/:proposalId/`, async ({ request, params }) => {
      if (!isAuthorized(request)) return unauthorized();
      const id = String(params.proposalId);
      const status = nibMock.proposals.get(id);
      // Not one of Nib's cards: another assistant's mock may know it.
      if (status === undefined) return undefined;
      const body = (await request.json()) as { decision?: string; params?: unknown };
      if (body.decision === "undo") {
        if (status !== "applied") {
          return json({ success: false, error: "proposal_not_pending", detail: "", status }, 409);
        }
        nibMock.proposals.set(id, "undone");
        return json({ success: true, status: "undone", message: null, link: null, activity: null });
      }
      if (status !== "pending") {
        return json(
          { success: false, error: "proposal_not_pending", detail: "Schon entschieden.", status },
          409,
        );
      }
      if (body.decision === "reject") {
        nibMock.proposals.set(id, "dismissed");
        return json({
          success: true,
          status: "dismissed",
          message: null,
          link: null,
          activity: null,
        });
      }
      if (body.decision !== "approve") {
        return refuse(400, "invalid_decision", "Diese Entscheidung gibt es nicht.");
      }
      nibMock.proposals.set(id, "applied");
      nibMock.approvals.set(id, body.params);
      return json({
        success: true,
        status: "applied",
        message: "Die Notiz liegt in Deinen Nachrichten.",
        link: "https://platform.mock/nachrichten/",
        activity: {
          id,
          action: "inbox.send_to_self",
          state: "applied",
          summary: "Notiz an Dich gesendet",
          link: "https://platform.mock/nachrichten/",
          undo_until: new Date(Date.now() + 5 * 60_000).toISOString(),
        },
      });
    }),
  ];
}
