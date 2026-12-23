/**
 * The Lernbegleitung in the mock platform: its state,
 * overview, transcript per conversation, logged Lerneinheiten, settings,
 * check-ins and turns. Turns are `assistant_turn` runs whose stream sends
 * `status`, `result` (with `result.assistant`, page moves included) and
 * `done`, as the platform does. Spread into `createHandlers` before the
 * generic run routes; requests that are not the Lernbegleitung's fall
 * through to them.
 *
 * What a turn answers depends on the message, so the dev build can show
 * every move: „Timer“ starts a 25-minute Lerneinheit, „Stopp“ ends it,
 * „Projekt“ moves to the project's conversation, „Check-in“ starts one;
 * anything else answers with quick replies and a proposal card.
 */
import { delay, HttpResponse, http } from "msw";
import type {
  AssistantResult,
  LearningAssistantState,
  LearningMessage,
  LearningOverview,
  Run,
  StudySession,
} from "@/api/types";

// ---- Fixtures ---------------------------------------------------------------

export function learningStateFixture(): LearningAssistantState {
  return {
    success: true,
    set_up: true,
    active: true,
    name: "Lumi",
    role: "mentor",
    role_label: "Mentorin",
    paused: false,
    checkin_due: false,
    checkin_rhythm: "weekly",
    checkin_rhythms: ["weekly", "biweekly", "monthly"],
    switches: {
      learning_checkins_enabled: true,
      wellbeing_checkins_enabled: true,
      session_reminders_enabled: true,
      deadline_reminders_enabled: true,
      platform_dates_enabled: false,
    },
    site: { checkins: true, reminders: true, calendar: true, voice: false, tool_runs: true },
    timer_minute_choices: [15, 25, 45, 60],
    session_minutes: { min: 5, max: 240 },
    threads: [{ slug: "hausarbeit", title: "Hausarbeit Soziologie", paused: false }],
    setup_url: "https://platform.mock/learning-assistant/setup/",
    web_url: "https://platform.mock/learning-assistant/",
  };
}

const HAUSARBEIT = {
  slug: "hausarbeit",
  title: "Hausarbeit Soziologie",
  status: "active",
  deadline: "2027-01-15",
  deadline_label: "Frist in 4 Wochen",
  deadline_soon: false,
  next_step: "Gliederung mit der Betreuerin abstimmen",
  milestones: { total: 4, done: 1 },
};

function todayAt(hours: number, minutes: number): string {
  const date = new Date();
  date.setHours(hours, minutes, 0, 0);
  return date.toISOString();
}

export function learningOverviewFixture(thread: string, due: boolean): LearningOverview {
  const next = {
    label: "Kapitel 3 lesen",
    project: "hausarbeit",
    starts_at: todayAt(16, 0),
    ends_at: todayAt(16, 45),
    minutes: 45,
    today: true,
  };
  return {
    success: true,
    thread,
    now: due && thread === "" ? { kind: "checkin" } : { kind: "session_today", session: next },
    checkins: {
      due,
      dormant: false,
      kinds: ["learning", "wellbeing"],
      next_kind: "learning",
      next_date: "2026-12-21",
      can_start: true,
    },
    current_session: null,
    next_session: next,
    default_minutes: 25,
    projects: [HAUSARBEIT],
    thread_project: thread === "hausarbeit" ? HAUSARBEIT : null,
    onboarding_open: false,
    upcoming: {
      calendars: 1,
      events: [
        {
          date: "2026-12-15",
          day: "Di., 15. Dez.",
          time: "10:00",
          title: "Seminar Methoden",
          location: "Raum 2.14",
        },
        {
          date: "2026-12-18",
          day: "Fr., 18. Dez.",
          time: "09:00",
          title: "Klausur Statistik",
          exam: true,
        },
      ],
      more: false,
      failed: [],
      throttled: false,
    },
  };
}

function message(
  id: string,
  role: "user" | "assistant",
  content: string,
  thread: string,
  extra: Partial<LearningMessage> = {},
): LearningMessage {
  return {
    id,
    role,
    kind: "message",
    content,
    thread,
    created_at: "2026-12-13T09:00:00Z",
    rating: null,
    page_moves: {},
    proposals: [],
    activities: [],
    ...extra,
  };
}

/** The stored transcripts, oldest first. */
export function learningTranscriptFixture(): Record<string, LearningMessage[]> {
  const general: LearningMessage[] = [];
  // Enough messages for a second page.
  for (let i = 1; i <= 12; i += 1) {
    general.push(
      message(`g-${i * 2 - 1}`, "user", `Frage ${i}`, ""),
      message(`g-${i * 2}`, "assistant", `Antwort ${i}`, ""),
    );
  }
  return {
    "": general,
    hausarbeit: [
      message("h-1", "assistant", "Wie weit bist du mit der **Gliederung**?", "hausarbeit"),
    ],
  };
}

export function studySessionsFixture(): StudySession[] {
  return [
    {
      date: "2026-12-12",
      started_at: "2026-12-12T14:00:00Z",
      ended_at: "2026-12-12T14:45:00Z",
      minutes: 45,
      label: "Kapitel 2 lesen",
      project: "Hausarbeit Soziologie",
      points: ["Begriffe geklärt", "Zitate gesammelt"],
    },
    {
      date: "2026-12-10",
      started_at: "2026-12-10T08:30:00Z",
      ended_at: "2026-12-10T08:55:00Z",
      minutes: 25,
      label: "",
      project: "",
      points: [],
    },
  ];
}

// ---- Handlers ---------------------------------------------------------------

const PAGE_SIZE = 10;
/** Started check-ins a day, as the platform caps them. */
const CHECKIN_CAP = 3;

type Frame = [string, Record<string, unknown>];

function sse(frames: Frame[], frameDelayMs: number): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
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

function refusal(status: number, error: string, detail = "") {
  return HttpResponse.json({ success: false, error, detail }, { status });
}

function authorized(request: Request): boolean {
  return request.headers.get("Authorization")?.startsWith("Bearer ") ?? false;
}

function unauthorized() {
  return HttpResponse.json(
    { success: false, error: "unauthorized", detail: "Bitte melde dich an." },
    { status: 401 },
  );
}

const SETTINGS_FIELDS = [
  "paused",
  "checkin_rhythm",
  "learning_checkins_enabled",
  "wellbeing_checkins_enabled",
  "session_reminders_enabled",
  "deadline_reminders_enabled",
  "platform_dates_enabled",
] as const;

/** The answer a message gets in the mock (see the module comment). */
export function mockAnswer(text: string, thread: string, n: number): AssistantResult {
  const base: AssistantResult = {
    response: "",
    message_id: null,
    proposals: [],
    activities: [],
    suggestions: [],
    quick_replies: [],
    notices: [],
    page_moves: {},
  };
  const lower = text.toLowerCase();
  if (lower.includes("stopp")) {
    return {
      ...base,
      response: "Gut gemacht! Ich beende die Lerneinheit.",
      page_moves: { timer: { action: "stop" } },
    };
  }
  if (lower.includes("timer") || lower.includes("lerneinheit")) {
    return {
      ...base,
      response: "Los geht’s: **25 Minuten** für Kapitel 3.",
      page_moves: { timer: { action: "start", minutes: 25, label: "Kapitel 3" } },
    };
  }
  if (lower.includes("projekt") && thread !== "hausarbeit") {
    return {
      ...base,
      response: "Lass uns dazu im Projekt weitersprechen.",
      page_moves: {
        thread_switch: {
          url: "https://platform.mock/learning-assistant/?thread=hausarbeit",
          title: "Hausarbeit Soziologie",
          carry: false,
        },
      },
    };
  }
  if (lower.includes("check-in")) {
    return {
      ...base,
      response: "Gern, ich starte einen kurzen Lern-Check-in.",
      page_moves: {
        checkin_start: { kind: "learning", endpoint: "/learning-assistant/api/checkin/" },
      },
    };
  }
  return {
    ...base,
    response: `Danke! Was ist dein nächster Schritt? (${n})`,
    quick_replies: ["Kapitel lesen", "Pause machen"],
    proposals: [
      {
        id: `la-prop-${n}`,
        action: "inbox.send_to_self",
        title: "Notiz an dich",
        summary: "Morgen: Kapitel 3 zusammenfassen.",
        status: "pending",
        fields: [],
        params: {},
      },
    ],
  };
}

export function learningHandlers(base: string, frameDelayMs: number) {
  const root = `${base}/api/v1/assistants/learning_assistant`;
  let state = learningStateFixture();
  // No check-in is due in the mock; tests answer otherwise with `mockServer.use`.
  let due = false;
  const transcripts = learningTranscriptFixture();
  const sessions = studySessionsFixture();
  /** What each `Idempotency-Key` logged: a repeat gets the first answer. */
  const logged = new Map<string, { sent: string; session: StudySession }>();
  /** Answers waiting for their run's stream. */
  const pending = new Map<string, { thread: string; answer: AssistantResult }>();
  let nextId = 1;
  let checkinsToday = 0;

  const threadOf = (url: URL) => url.searchParams.get("thread") ?? "";
  const known = (thread: string) => thread === "" || state.threads.some((t) => t.slug === thread);
  const notSetUp = () =>
    state.set_up
      ? null
      : refusal(
          403,
          "learning_assistant_not_set_up",
          "Richte die Lernbegleitung zuerst im Browser ein.",
        );

  const run = (answer: AssistantResult, thread: string) => {
    const id = `la-run-${nextId++}`;
    pending.set(id, { thread, answer });
    const value: Run = {
      id,
      kind: "assistant_turn",
      status: "running",
      assistant_key: "learning_assistant",
      created_at: new Date().toISOString(),
      events_url: `/api/v1/runs/${id}/events/`,
    };
    return HttpResponse.json({ success: true, run: value }, { status: 202 });
  };

  return [
    http.get(`${root}/`, ({ request }) =>
      authorized(request) ? HttpResponse.json({ ...state, checkin_due: due }) : unauthorized(),
    ),

    http.get(`${root}/overview/`, ({ request }) => {
      if (!authorized(request)) return unauthorized();
      const refused = notSetUp();
      if (refused) return refused;
      const thread = threadOf(new URL(request.url));
      if (!known(thread)) return refusal(404, "thread_closed");
      return HttpResponse.json(learningOverviewFixture(thread, due));
    }),

    http.get(`${root}/history/`, ({ request }) => {
      if (!authorized(request)) return unauthorized();
      const refused = notSetUp();
      if (refused) return refused;
      const url = new URL(request.url);
      const thread = threadOf(url);
      if (!known(thread)) return refusal(404, "thread_closed");
      const all = transcripts[thread] ?? [];
      const before = url.searchParams.get("before");
      let end = all.length;
      if (before !== null) {
        end = all.findIndex((m) => m.id === before);
        if (end < 0) return refusal(404, "not_found");
      }
      const start = Math.max(0, end - PAGE_SIZE);
      const page = all.slice(start, end).reverse();
      return HttpResponse.json({
        success: true,
        thread,
        messages: page,
        has_more: start > 0,
        next_before: start > 0 ? (page.at(-1)?.id ?? null) : null,
      });
    }),

    http.get(`${root}/sessions/`, ({ request }) => {
      if (!authorized(request)) return unauthorized();
      const minutes = sessions.reduce((sum, s) => sum + s.minutes, 0);
      return HttpResponse.json({
        success: true,
        sessions,
        totals: {
          week: { count: sessions.length, minutes },
          recent: { count: sessions.length, minutes },
        },
      });
    }),

    http.post(`${root}/sessions/`, async ({ request }) => {
      if (!authorized(request)) return unauthorized();
      const body = (await request.json()) as Record<string, unknown>;
      const minutes = body.minutes;
      if (typeof minutes !== "number" || minutes < 1 || minutes > 240) {
        return refusal(400, "invalid", "Die Dauer liegt außerhalb der erlaubten Grenzen.");
      }
      const key = request.headers.get("Idempotency-Key") ?? "";
      const sent = JSON.stringify(body);
      const first = logged.get(key);
      if (first !== undefined) {
        return first.sent === sent
          ? HttpResponse.json({ success: true, session: first.session }, { status: 201 })
          : refusal(
              422,
              "idempotency_key_reused",
              "Diese Anfrage kam schon einmal mit anderem Inhalt.",
            );
      }
      const started =
        typeof body.started_at === "string" ? body.started_at : new Date().toISOString();
      const project = state.threads.find((t) => t.slug === body.project)?.title ?? "";
      const session: StudySession = {
        date: started.slice(0, 10),
        started_at: started,
        ended_at: new Date(Date.parse(started) + minutes * 60_000).toISOString(),
        minutes,
        label: typeof body.label === "string" ? body.label : "",
        project,
        points:
          typeof body.note === "string"
            ? body.note
                .split("\n")
                .map((p) => p.trim())
                .filter(Boolean)
            : [],
      };
      sessions.unshift(session);
      if (key !== "") logged.set(key, { sent, session });
      return HttpResponse.json({ success: true, session }, { status: 201 });
    }),

    http.patch(`${root}/settings/`, async ({ request }) => {
      if (!authorized(request)) return unauthorized();
      const body = (await request.json()) as Record<string, unknown>;
      const unknown = Object.keys(body).find(
        (key) => !(SETTINGS_FIELDS as readonly string[]).includes(key),
      );
      if (unknown !== undefined) return refusal(400, "validation_error", "Unbekanntes Feld.");
      const next = { ...state, switches: { ...state.switches } };
      for (const [key, value] of Object.entries(body)) {
        if (key === "paused" && typeof value === "boolean") next.paused = value;
        else if (
          key === "checkin_rhythm" &&
          typeof value === "string" &&
          state.checkin_rhythms.includes(value)
        ) {
          next.checkin_rhythm = value;
        } else if (key !== "paused" && key !== "checkin_rhythm" && typeof value === "boolean") {
          next.switches[key] = value;
        } else {
          return refusal(400, "validation_error", "Ungültiger Wert.");
        }
      }
      state = next;
      return HttpResponse.json(state);
    }),

    http.post(`${root}/checkins/`, async ({ request }) => {
      if (!authorized(request)) return unauthorized();
      const refused = notSetUp();
      if (refused) return refused;
      const body = (await request.json()) as Record<string, unknown>;
      const thread = typeof body.thread === "string" ? body.thread : "";
      const kind = typeof body.kind === "string" ? body.kind : null;
      if (kind === null) {
        if (!due || thread !== "") return refusal(409, "nothing_due");
        due = false;
        return run({ response: "Hallo! Wie lief deine Woche?", page_moves: {} }, thread);
      }
      if ((kind === "learning" || kind === "wellbeing") && state.site.checkins === false) {
        return refusal(409, "checkins_off");
      }
      checkinsToday += 1;
      if (checkinsToday > CHECKIN_CAP) {
        return refusal(429, "rate_limited", "Für heute hast du genug Check-ins gestartet.");
      }
      if (kind === "session") {
        const minutes = typeof body.minutes === "number" ? body.minutes : 25;
        return run(
          {
            response: `Viel Erfolg in deiner Lerneinheit (${minutes} Minuten)!`,
            page_moves: { timer: { action: "start", minutes, label: "" } },
          },
          thread,
        );
      }
      return run(
        {
          response: "Kurzer Check-in:",
          page_moves: {
            pulse: {
              question: "Wie kommst du gerade voran?",
              words: [
                { key: "good", word: "Gut", says: "Es läuft gut." },
                { key: "stuck", word: "Hänge fest", says: "Ich hänge gerade fest." },
              ],
            },
          },
        },
        thread,
      );
    }),

    http.post(`${root}/turns/`, async ({ request }) => {
      if (!authorized(request)) return unauthorized();
      const refused = notSetUp();
      if (refused) return refused;
      const body = (await request.json()) as Record<string, unknown>;
      const thread = typeof body.thread === "string" ? body.thread : "";
      if (
        typeof body.client_turn_id !== "string" ||
        !/^[A-Za-z0-9_-]{1,64}$/.test(body.client_turn_id)
      ) {
        return refusal(400, "invalid_turn_id");
      }
      if (!known(thread)) return refusal(404, "thread_closed");
      if (body.kind === "welcome") {
        if ((transcripts[thread] ?? []).length > 0) return refusal(409, "transcript_not_empty");
        return run({ response: `Hallo, ich bin ${state.name}!`, page_moves: {} }, thread);
      }
      const text = typeof body.message === "string" ? body.message : "";
      if (text.trim() === "") return refusal(400, "validation_error", "Schreib eine Nachricht.");
      const list = transcripts[thread] ?? [];
      transcripts[thread] = list;
      list.push(message(`m-${nextId}-u`, "user", text, thread));
      return run(mockAnswer(text, thread, nextId), thread);
    }),

    http.post(`${base}/api/v1/proposals/:proposalId/`, async ({ request, params }) => {
      const id = String(params.proposalId);
      if (!id.startsWith("la-prop-")) return undefined;
      if (!authorized(request)) return unauthorized();
      const body = (await request.json()) as Record<string, unknown>;
      const status =
        body.decision === "reject" ? "dismissed" : body.decision === "undo" ? "undone" : "applied";
      return HttpResponse.json({
        success: true,
        status,
        message: status === "applied" ? "Notiz ist in deinen Nachrichten." : null,
        link: null,
        activity: null,
      });
    }),

    http.get(`${base}/api/v1/runs/:runId/events/`, ({ request, params }) => {
      const id = String(params.runId);
      const turn = pending.get(id);
      if (turn === undefined) return undefined;
      if (!authorized(request)) return unauthorized();
      pending.delete(id);
      const list = transcripts[turn.thread] ?? [];
      transcripts[turn.thread] = list;
      const stored = message(`${id}-a`, "assistant", turn.answer.response, turn.thread, {
        page_moves: turn.answer.page_moves ?? {},
        proposals: turn.answer.proposals ?? [],
      });
      list.push(stored);
      const result = {
        markdown: turn.answer.response,
        files: [],
        assistant: { ...turn.answer, message_id: stored.id },
      };
      const frames: Frame[] = [
        ["status", { status: "running", phase: "thinking", filename: null }],
        ["result", { result }],
        ["done", { status: "succeeded", credits_charged: "0.50", credit_balance: "119.50" }],
      ];
      return new HttpResponse(sse(frames, frameDelayMs), {
        headers: {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache",
        },
      });
    }),
  ];
}
