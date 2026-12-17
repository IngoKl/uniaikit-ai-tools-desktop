/**
 * Mock of `getMeetingRecorder` (contract 1.4.0): a transcription tool, the
 * part limits and two analysis tools, the minutes with their „Vorlage“ and
 * the summary. The recordings themselves live in the browser stand-in
 * (`src/platform/fakeMeetings.ts`). Spread into `createHandlers`
 * (`handlers.ts`).
 */
import { HttpResponse, http } from "msw";
import type { MeetingRecorder, Tool } from "@/api/types";
import { tools } from "./fixtures";

export const transcriptionTool: Tool = {
  id: "transcription-v1",
  name: "Transkription",
  description: "Verschriftlicht Audioaufnahmen.",
  category: "audio",
  tags: ["Audio"],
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
  category: "text",
  tags: ["Text"],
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

/** Tools the mock's `createRun` accepts besides the catalogue's. */
export const meetingToolIds: readonly string[] = [transcriptionTool.id, minutesTool.id];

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
  ];
}
