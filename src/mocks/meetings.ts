/**
 * Mock of `getMeetingRecorder`: a transcription tool, the
 * part limits and two analysis tools, the minutes with their „Vorlage“ and
 * the summary. The recordings themselves live in the browser stand-in
 * (`src/platform/fakeMeetings.ts`). Spread into `createHandlers`
 * (`handlers.ts`).
 *
 * The shared meetings are kept in a `MeetingStore`, with
 * one meeting recorded on the web to start with. It follows the platform
 * where the UI can tell: `createMeeting` of a known id is `409
 * meeting_exists`, `updateMeeting` on an old revision is `409
 * meeting_conflict` with `current`, a save raises the revision by one.
 * `listMeetings?q=` searches title, speakers, transcript and notes as the
 * platform does, each hit with its `match`.
 */
import { HttpResponse, http } from "msw";
import type { components } from "@/api/generated/schema";
import type { MeetingRecorder, Tool } from "@/api/types";
import { excerpt, searchWords } from "@/features/meetings/search";
import { MOCK_PLATFORM_URL } from "@/platform/browser";
import { tools } from "./fixtures";

type MeetingDocument = components["schemas"]["MeetingDocument"];
type MeetingSummary = components["schemas"]["MeetingSummary"];
type MeetingMatch = components["schemas"]["MeetingMatch"];

export const transcriptionTool: Tool = {
  id: "transcription-v1",
  name: "Transkription",
  description: "Verschriftlicht Audioaufnahmen.",
  category: "audio",
  activity: "schreiben",
  tags: ["Schreiben", "Audio", "Barrierefreiheit"],
  icon: { kind: "emoji", value: "🎙️" },
  accepts: { text: false, files: { extensions: [".wav", ".mp3"], max_count: 1 } },
  fields: [],
  owned: false,
  web_url: "https://platform.mock/tools/transcription/",
};

export const minutesTool: Tool = {
  id: "meetingminutes-v1",
  name: "Protokoll-Generator",
  description: "Erstellt aus Notizen oder einem Transkript ein strukturiertes Protokoll.",
  category: "tools",
  activity: "schreiben",
  tags: ["Schreiben", "Büro"],
  icon: { kind: "emoji", value: "📝" },
  accepts: { text: true, files: { extensions: [], max_count: 0 } },
  fields: [
    {
      name: "meeting_type",
      type: "select",
      label: "Vorlage",
      required: false,
      default: "general",
      options: [
        { value: "general", label: "Allgemeines Meeting" },
        { value: "team", label: "Team-Meeting / Jour fixe" },
        { value: "decision", label: "Entscheidungsrunde" },
        { value: "brief", label: "Kurznotiz" },
      ],
    },
  ],
  owned: false,
  web_url: "https://platform.mock/tools/meeting-minutes/",
};

const summary = tools.find((tool) => tool.id === "summary-v1");

export const meetingRecorder: MeetingRecorder = {
  transcription: transcriptionTool,
  transcription_fields: { processing_level: "light" },
  max_part_bytes: 25 * 1024 * 1024,
  max_part_seconds: 600,
  analyses: summary ? [minutesTool, summary] : [minutesTool],
  info_url: null,
};

/** Tools the mock's `createRun` accepts besides the catalog's. */
export const meetingToolIds: readonly string[] = [transcriptionTool.id, minutesTool.id];

/** A meeting recorded in the web app, with two named speakers and minutes. */
export function webMeeting(): MeetingDocument {
  return {
    header: {
      format: "uniaikit.meeting",
      version: 1,
      id: "7f0c9a52-3c1e-4c6b-9a57-1f3d2b8e4a10",
      revision: 2,
      title: "Projektabstimmung",
      created_at: "2026-12-15T13:00:00+00:00",
      updated_at: "2026-12-15T13:40:00+00:00",
      recorded_at: "2026-12-15T13:00:00+00:00",
      duration_seconds: 1260,
      language: "de",
      origin: { app: "web", client_version: "" },
      transcription: { engine: "platform", tool_id: "meeting-audio-v1", model: "" },
      diarization: { method: "manual" },
      audio: { kept_on: "none" },
    },
    speakers: [
      { id: "s1", label: "Anna" },
      { id: "s2", label: "Ben" },
    ],
    transcript: {
      turns: [
        {
          id: "t1",
          start: 0,
          end: 12.5,
          speaker: "s1",
          text: "Lass uns mit dem Zeitplan anfangen.",
        },
        {
          id: "t2",
          start: 12.5,
          end: 30,
          speaker: "s2",
          text: "Der Entwurf ist bis Freitag fertig.",
        },
        {
          id: "t3",
          start: 30,
          end: 41,
          speaker: null,
          text: "Dann treffen wir uns Montag wieder.",
        },
      ],
    },
    notes: [
      {
        id: "n1",
        title: "Protokoll",
        tool_id: "meeting-audio-v1",
        created_at: "2026-12-15T13:40:00+00:00",
        markdown: "## Beschlüsse\n\n- Entwurf bis Freitag (Ben)\n- Nächstes Treffen am Montag",
      },
    ],
  };
}

/** The platform's meetings by id. */
export type MeetingStore = Map<string, MeetingDocument>;

export function createMeetingStore(
  meetings: readonly MeetingDocument[] = [webMeeting()],
): MeetingStore {
  return new Map(meetings.map((meeting) => [meeting.header.id, structuredClone(meeting)]));
}

function webUrl(base: string, id: string): string {
  return `${base}/meetings/${id}/`;
}

function meetingSummary(meeting: MeetingDocument): MeetingSummary {
  const { header } = meeting;
  return {
    id: header.id,
    title: header.title,
    revision: header.revision,
    created_at: header.created_at,
    updated_at: header.updated_at,
    recorded_at: header.recorded_at ?? null,
    duration_seconds: header.duration_seconds ?? null,
    origin_app: header.origin?.app ?? "web",
    audio_kept_on: header.audio?.kept_on ?? "none",
    turn_count: meeting.transcript.turns.length,
    note_count: meeting.notes.length,
    web_url: webUrl(MOCK_PLATFORM_URL, header.id),
  };
}

/** The platform's search over one meeting (`meetings/search.py`), or `null`. */
function meetingMatch(meeting: MeetingDocument, words: readonly string[]): MeetingMatch | null {
  const label = (id: string | null | undefined) =>
    meeting.speakers.find((speaker) => speaker.id === id)?.label ?? "";
  const parts: [string, string][] = [
    ["title", meeting.header.title],
    ...meeting.speakers.map((speaker): [string, string] => ["speaker", speaker.label]),
    ...meeting.transcript.turns.map((turn): [string, string] => {
      const name = label(turn.speaker);
      return ["transcript", name ? `${name}: ${turn.text}` : turn.text];
    }),
    ...meeting.notes.map((note): [string, string] => [
      "note",
      note.title ? `${note.title}\n${note.markdown}` : note.markdown,
    ]),
  ];
  const count = (text: string) => {
    const lower = text.normalize("NFC").toLocaleLowerCase();
    return words.filter((word) => lower.includes(word)).length;
  };
  if (count(parts.map(([, text]) => text).join(" ")) < words.length) return null;
  let best: [string, string, number] = ["title", meeting.header.title, -1];
  for (const [where, text] of parts) {
    const found = count(text);
    if (found > best[2]) best = [where, text, found];
    if (found === words.length) break;
  }
  return { in: best[0], excerpt: excerpt(best[1], words) };
}

function meetingError(status: number, error: string, extra: Record<string, unknown> = {}) {
  return HttpResponse.json({ success: false, error, detail: "", ...extra }, { status });
}

/** The routes of the shared meetings over `store`; a test passes its own to look inside. */
export function meetingSyncHandlers(
  base: string,
  isAuthorized: (request: Request) => boolean,
  unauthorized: () => Response,
  store: MeetingStore = createMeetingStore(),
) {
  const envelope = (meeting: MeetingDocument, status = 200) =>
    HttpResponse.json(
      { success: true, meeting, web_url: webUrl(MOCK_PLATFORM_URL, meeting.header.id) },
      { status },
    );
  const saved = (meeting: MeetingDocument, revision: number): MeetingDocument => {
    const copy = structuredClone(meeting);
    copy.header.revision = revision;
    copy.header.updated_at = new Date().toISOString();
    store.set(copy.header.id, copy);
    return copy;
  };
  return [
    http.get(`${base}/api/v1/meetings/`, ({ request }) => {
      if (!isAuthorized(request)) return unauthorized();
      const sorted = [...store.values()].sort((a, b) =>
        b.header.created_at.localeCompare(a.header.created_at),
      );
      const words = searchWords(new URL(request.url).searchParams.get("q") ?? "");
      const meetings =
        words.length === 0
          ? sorted.map(meetingSummary)
          : sorted.flatMap((meeting) => {
              const match = meetingMatch(meeting, words);
              return match === null ? [] : [{ ...meetingSummary(meeting), match }];
            });
      return HttpResponse.json({ success: true, meetings });
    }),
    http.post(`${base}/api/v1/meetings/`, async ({ request }) => {
      if (!isAuthorized(request)) return unauthorized();
      const body = (await request.json()) as { meeting: MeetingDocument };
      if (store.has(body.meeting.header.id)) return meetingError(409, "meeting_exists");
      const meeting = saved(body.meeting, 1);
      if (meeting.header.origin) meeting.header.origin.app = "desktop";
      return envelope(meeting, 201);
    }),
    http.get(`${base}/api/v1/meetings/:id/`, ({ request, params }) => {
      if (!isAuthorized(request)) return unauthorized();
      const meeting = store.get(String(params.id));
      return meeting ? envelope(meeting) : meetingError(404, "meeting_not_found");
    }),
    http.put(`${base}/api/v1/meetings/:id/`, async ({ request, params }) => {
      if (!isAuthorized(request)) return unauthorized();
      const current = store.get(String(params.id));
      if (!current) return meetingError(404, "meeting_not_found");
      const body = (await request.json()) as { revision: number; meeting: MeetingDocument };
      if (body.revision !== current.header.revision) {
        return meetingError(409, "meeting_conflict", { current });
      }
      return envelope(saved(body.meeting, current.header.revision + 1));
    }),
    http.delete(`${base}/api/v1/meetings/:id/`, ({ request, params }) => {
      if (!isAuthorized(request)) return unauthorized();
      const id = String(params.id);
      if (!store.delete(id)) return meetingError(404, "meeting_not_found");
      return HttpResponse.json({ success: true, id });
    }),
  ];
}

export function meetingHandlers(
  base: string,
  isAuthorized: (request: Request) => boolean,
  unauthorized: () => Response,
) {
  return [
    http.get(`${base}/api/v1/meeting-recorder/`, ({ request }) => {
      if (!isAuthorized(request)) return unauthorized();
      return HttpResponse.json({ success: true, meeting_recorder: meetingRecorder });
    }),
    ...meetingSyncHandlers(base, isAuthorized, unauthorized),
  ];
}
