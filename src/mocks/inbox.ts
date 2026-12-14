/**
 * The mock platform's inbox (contract 1.2.0, tag `inbox`): fixtures and
 * handlers for every route. `createHandlers` spreads these in; a test that
 * wants a fresh inbox calls `createInboxHandlers()` again and `use`s it.
 *
 * It follows the platform where the UI can tell: newest first, `kinds` in
 * the web's filter order with the person's count, an unknown kind is
 * `400 validation_error`, another person's or an unknown id is
 * `404 inbox_message_not_found`, the GET of one message changes nothing.
 */
import { HttpResponse, http } from "msw";
import type { InboxKind, InboxMessage, InboxSummary } from "@/api/types";
import { MOCK_PLATFORM_URL } from "@/platform/browser";

/** The kinds in the web's filter order (`inbox/kinds.py`). */
export const inboxKinds: readonly Omit<InboxKind, "count">[] = [
  { id: "task", label: "Aufgaben" },
  { id: "assistant", label: "Assistenten" },
  { id: "personal", label: "Von Personen" },
  { id: "announcement", label: "Mitteilungen" },
  { id: "system", label: "System" },
];

const WEB = MOCK_PLATFORM_URL;

/** Sample messages, newest first. A fresh copy each call. */
export function inboxMessages(): InboxMessage[] {
  return [
    {
      id: "m-6",
      kind: "task",
      subject: "Deine Zusammenfassung ist fertig",
      body: "Die Zusammenfassung von **Projektbericht.pdf** liegt bereit.\n\n- 3 Absätze\n- 1 Credit",
      sender: { type: "system", name: "System", assistant_key: null },
      link_url: `${WEB}/tools/summary-v1/`,
      target: { type: "tool", id: "summary-v1" },
      web_url: `${WEB}/user/messages/6/`,
      is_read: false,
      created_at: "2026-12-14T08:30:00Z",
    },
    {
      id: "m-5",
      kind: "assistant",
      subject: "Zeit für Deine Lerneinheit",
      body: "Du wolltest heute 25 Minuten an *Statistik* arbeiten. Wollen wir loslegen?",
      sender: { type: "assistant", name: "Mira", assistant_key: "learning_assistant" },
      link_url: `${WEB}/learning-assistant/`,
      target: { type: "learning_assistant", id: null },
      web_url: `${WEB}/user/messages/5/`,
      is_read: false,
      created_at: "2026-12-13T17:05:00Z",
    },
    {
      id: "m-4",
      kind: "personal",
      subject: "Rückfrage zu Sitzung 4",
      body: "Hallo Ingo, kannst Du Dir meine Frage im Chat ansehen?",
      sender: { type: "person", name: "Alex Beispiel", assistant_key: null },
      link_url: `${WEB}/chatbots/custom-7/?c=conv-1`,
      target: { type: "conversation", id: "conv-1" },
      web_url: `${WEB}/user/messages/4/`,
      is_read: true,
      created_at: "2026-12-12T10:15:00Z",
    },
    {
      id: "m-3",
      kind: "announcement",
      subject: "Wartung am Samstag",
      body: "Am Samstag von 8 bis 10 Uhr ist UniAiKit nicht erreichbar. [Mehr dazu](https://status.example.org)",
      sender: { type: "system", name: "System", assistant_key: null },
      link_url: "https://status.example.org/",
      target: null,
      web_url: `${WEB}/user/messages/3/`,
      is_read: false,
      created_at: "2026-12-10T09:00:00Z",
    },
    {
      id: "m-2",
      kind: "assistant",
      subject: "Nib hat sich etwas gemerkt",
      body: "Ich habe mir Deine Kursliste für das Wintersemester gemerkt.",
      sender: { type: "assistant", name: "Nib", assistant_key: "nib" },
      link_url: `${WEB}/nib/`,
      target: { type: "nib", id: null },
      web_url: `${WEB}/user/messages/2/`,
      is_read: true,
      created_at: "2026-12-05T14:20:00Z",
    },
    {
      id: "m-1",
      kind: "system",
      subject: "Willkommen bei UniAiKit",
      body: "Schön, dass Du da bist. Hier findest Du Nachrichten von Personen, Assistenten und dem System.",
      sender: { type: "system", name: "System", assistant_key: null },
      link_url: null,
      target: null,
      web_url: `${WEB}/user/messages/1/`,
      is_read: true,
      created_at: "2026-12-01T09:00:00Z",
    },
  ];
}

function isAuthorized(request: Request): boolean {
  return request.headers.get("Authorization")?.startsWith("Bearer ") ?? false;
}

function failure(status: number, error: string, detail: string) {
  return HttpResponse.json({ success: false, error, detail }, { status });
}

const unauthorized = () => failure(401, "unauthorized", "Bitte melde Dich an.");
const notFound = () =>
  failure(404, "inbox_message_not_found", "Diese Nachricht gibt es nicht (mehr).");

function intParam(url: URL, name: string, fallback: number): number {
  const value = Number.parseInt(url.searchParams.get(name) ?? "", 10);
  return Number.isNaN(value) || value < 0 ? fallback : value;
}

export interface InboxMockOptions {
  baseUrl?: string;
  /** The messages to start with; defaults to {@link inboxMessages}. */
  messages?: InboxMessage[];
}

/** Handlers for every inbox route, over their own copy of the messages. */
export function createInboxHandlers(options: InboxMockOptions = {}) {
  const base = options.baseUrl ?? MOCK_PLATFORM_URL;
  const messages = options.messages ?? inboxMessages();
  const unread = () => messages.filter((message) => !message.is_read).length;
  const find = (id: unknown) => messages.find((message) => message.id === String(id));

  return [
    http.get(`${base}/api/v1/inbox/summary/`, ({ request }) => {
      if (!isAuthorized(request)) return unauthorized();
      const since = new URL(request.url).searchParams.get("since");
      const sinceIndex = since === null ? -1 : messages.findIndex((m) => m.id === since);
      const newer = since === null ? [] : messages.slice(0, Math.max(sinceIndex, 0));
      const latest = messages[0];
      const summary: InboxSummary = {
        success: true,
        unread_count: unread(),
        latest: latest
          ? { id: latest.id, subject: latest.subject, created_at: latest.created_at }
          : null,
        new: newer.filter((message) => !message.is_read).slice(0, 10),
        poll_seconds: 60,
      };
      return HttpResponse.json(summary);
    }),

    http.get(`${base}/api/v1/inbox/`, ({ request }) => {
      if (!isAuthorized(request)) return unauthorized();
      const url = new URL(request.url);
      const kind = url.searchParams.get("kind");
      if (kind !== null && !inboxKinds.some((known) => known.id === kind)) {
        return failure(400, "validation_error", "Diese Art von Nachrichten gibt es nicht.");
      }
      const onlyUnread = url.searchParams.get("unread") === "true";
      const limit = Math.min(Math.max(intParam(url, "limit", 20), 1), 100);
      const offset = intParam(url, "offset", 0);
      const matching = messages.filter(
        (message) => (kind === null || message.kind === kind) && (!onlyUnread || !message.is_read),
      );
      const page = matching.slice(offset, offset + limit);
      return HttpResponse.json({
        success: true,
        total: matching.length,
        count: page.length,
        limit,
        offset,
        messages: page,
        unread_count: unread(),
        kinds: inboxKinds.map((known) => ({
          ...known,
          count: messages.filter((message) => message.kind === known.id).length,
        })),
      });
    }),

    http.post(`${base}/api/v1/inbox/mark-all-read/`, ({ request }) => {
      if (!isAuthorized(request)) return unauthorized();
      let updated = 0;
      for (const message of messages) {
        if (!message.is_read) {
          message.is_read = true;
          updated += 1;
        }
      }
      return HttpResponse.json({ success: true, updated, unread_count: 0 });
    }),

    http.get(`${base}/api/v1/inbox/:messageId/`, ({ request, params }) => {
      if (!isAuthorized(request)) return unauthorized();
      const message = find(params.messageId);
      if (message === undefined) return notFound();
      // Unlike the web's message page, this marks nothing read.
      return HttpResponse.json({ success: true, message, unread_count: unread() });
    }),

    http.patch(`${base}/api/v1/inbox/:messageId/`, async ({ request, params }) => {
      if (!isAuthorized(request)) return unauthorized();
      const message = find(params.messageId);
      if (message === undefined) return notFound();
      const body = (await request.json().catch(() => null)) as { is_read?: unknown } | null;
      if (typeof body?.is_read !== "boolean") {
        return failure(400, "validation_error", "Gib an, ob die Nachricht gelesen ist.");
      }
      message.is_read = body.is_read;
      return HttpResponse.json({ success: true, message, unread_count: unread() });
    }),

    http.delete(`${base}/api/v1/inbox/:messageId/`, ({ request, params }) => {
      if (!isAuthorized(request)) return unauthorized();
      const index = messages.findIndex((message) => message.id === String(params.messageId));
      if (index < 0) return notFound();
      messages.splice(index, 1);
      return HttpResponse.json({ success: true, unread_count: unread() });
    }),
  ];
}
