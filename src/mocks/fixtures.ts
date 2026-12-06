/**
 * Sample platform data, typed against the contract so it cannot drift from
 * it unnoticed. Used by the mock server in dev (`npm run dev:mock`) and tests.
 */
import type { Category, ClientConfig, Me, Run, Tool } from "@/api/types";

export const clientConfig: ClientConfig = {
  success: true,
  platform_name: "UniAiKit (Mock)",
  min_client_version: "0.1.0",
  latest_client_version: "0.1.0",
  default_locale: "de",
  features: {
    desktop_enabled: true,
    chats: true,
    watched_folders: true,
    quick_bar: true,
    credits: true,
  },
  upload: { max_file_bytes: 25 * 1024 * 1024, max_files_per_run: 5 },
  web_url: "https://platform.mock",
};

export const me: Me = {
  success: true,
  user: {
    id: "u1",
    display_name: "Ingo",
    email: null,
    locale: "de",
    credits: { balance: "120.00" },
  },
  device: {
    id: "d1",
    name: "LAPTOP-TEST",
    created_at: "2026-12-01T09:00:00Z",
    last_used_at: "2026-12-06T08:00:00Z",
  },
};

export const categories: Category[] = [
  { id: "text", label: "Text", icon: { kind: "emoji", value: "📝" } },
  { id: "teaching", label: "Lehren", icon: { kind: "emoji", value: "🎓" } },
  { id: "vision", label: "Bild", icon: { kind: "emoji", value: "👁️" } },
  { id: "audio", label: "Audio", icon: { kind: "emoji", value: "🎧" } },
];

export const tools: Tool[] = [
  {
    id: "summary-v1",
    name: "Zusammenfassung",
    description: "Fasst Texte und Dokumente in wenigen Absätzen zusammen.",
    category: "text",
    tags: ["Text", "Dokumente"],
    icon: { kind: "emoji", value: "📄" },
    accepts: { text: true, files: { extensions: [".pdf", ".docx", ".txt"], max_count: 1 } },
    fields: [
      {
        name: "length",
        type: "select",
        label: "Länge",
        required: true,
        default: "medium",
        options: [
          { value: "short", label: "Kurz" },
          { value: "medium", label: "Mittel" },
          { value: "long", label: "Ausführlich" },
        ],
      },
      {
        name: "bullet_points",
        type: "boolean",
        label: "Als Stichpunkte",
        required: false,
        default: false,
      },
    ],
    owned: false,
    web_url: "https://platform.mock/tools/summary-v1/",
  },
  {
    id: "proofread-v1",
    name: "Korrekturlesen",
    description: "Findet Rechtschreib-, Grammatik- und Stilfehler.",
    category: "text",
    tags: ["Text"],
    icon: { kind: "emoji", value: "✍️" },
    accepts: { text: true, files: { extensions: [], max_count: 0 } },
    fields: [],
    web_url: null,
  },
  {
    id: "alt-text-v1",
    name: "Alt-Text schreiben",
    description: "Beschreibt Bilder für Screenreader.",
    category: "vision",
    tags: ["Barrierefreiheit"],
    icon: { kind: "emoji", value: "🖼️" },
    accepts: { text: false, files: { extensions: [".png", ".jpg", ".jpeg"], max_count: 1 } },
    fields: [],
    web_url: null,
  },
  {
    id: "quiz-v1",
    name: "Quiz erstellen",
    description: "Erstellt Quizfragen zu einem Text.",
    category: "teaching",
    tags: ["Lehren"],
    icon: { kind: "emoji", value: "❓" },
    accepts: { text: true, files: { extensions: [".pdf", ".docx"], max_count: 1 } },
    fields: [
      {
        name: "count",
        type: "number",
        label: "Anzahl Fragen",
        required: true,
        default: 5,
        min: 1,
        max: 20,
      },
      {
        name: "audience",
        type: "text",
        label: "Zielgruppe",
        required: false,
        placeholder: "z. B. Klasse 8",
      },
    ],
    web_url: null,
  },
];

export const sampleAnswer = [
  "## Zusammenfassung\n\n",
  "Der Bericht beschreibt die ",
  "**wichtigsten Ergebnisse** des Projekts:\n\n",
  "- Ziel erreicht\n",
  "- Budget eingehalten\n",
  "- Nächste Schritte geplant\n",
];

export function sampleRun(id: string, toolId: string): Run {
  const tool = tools.find((t) => t.id === toolId);
  return {
    id,
    kind: "tool",
    status: "queued",
    tool: tool ? { id: tool.id, name: tool.name, icon: tool.icon } : null,
    conversation_id: null,
    input_filenames: [],
    created_at: new Date().toISOString(),
    finished_at: null,
    credits_charged: null,
    events_url: `/api/v1/runs/${id}/events/`,
    result: null,
    error: null,
    rerun: null,
  };
}

/** Finished runs the mock starts with, newest first, so Verlauf is not empty in dev. */
export function historyRuns(): Run[] {
  const finished = (id: string, toolId: string, createdAt: string, rest: Partial<Run>): Run => ({
    ...sampleRun(id, toolId),
    created_at: createdAt,
    finished_at: createdAt,
    ...rest,
  });
  return [
    finished("hist-3", "summary-v1", "2026-12-05T14:12:00Z", {
      status: "succeeded",
      input_filenames: ["Projektbericht.pdf"],
      credits_charged: "1.50",
      result: {
        markdown: sampleAnswer.join(""),
        suggested_filename: "Projektbericht – Zusammenfassung",
        files: [
          {
            id: "f1",
            filename: "Projektbericht – Zusammenfassung.docx",
            content_type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            size: null,
            url: "/api/v1/runs/hist-3/files/f1/",
          },
        ],
      },
      rerun: { fields: { length: "short", bullet_points: true } },
    }),
    finished("hist-2", "proofread-v1", "2026-12-04T10:30:00Z", {
      status: "failed",
      credits_charged: null,
      error: {
        code: "no_response",
        message: "Die KI hat nicht geantwortet. Bitte versuche es erneut.",
      },
      rerun: { fields: {} },
    }),
    finished("hist-1", "quiz-v1", "2026-12-02T08:05:00Z", {
      status: "cancelled",
      input_filenames: ["Kapitel 3.docx"],
      error: { code: "cancelled", message: "" },
      rerun: { fields: { count: 5, audience: "Klasse 8" } },
    }),
  ];
}
