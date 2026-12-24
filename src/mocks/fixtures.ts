/**
 * Sample platform data, typed against the contract so it cannot drift from
 * it unnoticed. Used by the mock server in dev (`npm run dev:mock`) and tests.
 */
import type {
  Activity,
  Category,
  Chatbot,
  ClientConfig,
  Conversation,
  Me,
  Message,
  ResultFile,
  Run,
  Tool,
} from "@/api/types";
import { multiFileTools } from "./multiFileTools";

export const clientConfig: ClientConfig = {
  success: true,
  platform_name: "UniAiKit (Mock)",
  min_client_version: "1.0.0",
  latest_client_version: "1.0.0",
  default_locale: "de",
  features: {
    desktop_enabled: true,
    chats: true,
    watched_folders: true,
    quick_bar: true,
    credits: true,
    local_folders: true,
    inbox: true,
    nib: true,
    learning_assistant: true,
    apps: true,
    flashcards: true,
    courses: true,
    dictation: true,
    dictation_server: true,
    dictation_cleanup: true,
    editor: true,
    meeting_recorder: true,
    computer_use: true,
    telemetry: true,
  },
  upload: {
    max_file_bytes: 25 * 1024 * 1024,
    max_request_bytes: 30 * 1024 * 1024,
    max_files_per_run: 5,
    max_chat_attachments: 10,
  },
  web_url: "https://platform.mock",
  // The stock azure, as a platform that has not picked a color sends it.
  theme: { primary: null },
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

/** The technical types, as `utilities/categories.py` names them. */
export const categories: Category[] = [
  { id: "tools", label: "Werkzeuge", icon: { kind: "emoji", value: "🛠️" } },
  { id: "vision", label: "Bildverarbeitung", icon: { kind: "emoji", value: "👁️" } },
];

/** The types of the two tools a platform with image generation and research adds. */
export const extraCategories: Category[] = [
  { id: "image_generation", label: "Bildgenerierung", icon: { kind: "emoji", value: "🎨" } },
  { id: "agentic", label: "Recherche", icon: { kind: "emoji", value: "🔎" } },
];

/** The web catalog's activities the tools below fall into, in its order. */
export const activities: Activity[] = [
  { id: "lehren", label: "Lehren" },
  { id: "auswerten", label: "Auswerten" },
  { id: "schreiben", label: "Schreiben" },
];

/** The image tool: one picture per run, saved by the person. */
export const imageTool: Tool = {
  id: "imagegenerator-v1",
  name: "Bildgenerator",
  description: "Erzeugt ein Bild aus deiner Beschreibung.",
  category: "image_generation",
  activity: "schreiben",
  tags: ["Schreiben", "Bild"],
  icon: { kind: "emoji", value: "🎨" },
  accepts: { text: true, files: { extensions: [], max_count: 0 } },
  fields: [
    {
      name: "style",
      type: "select",
      label: "Stil",
      required: false,
      default: "illustration",
      options: [
        { value: "illustration", label: "Illustration" },
        { value: "photo", label: "Foto" },
      ],
    },
  ],
  web_url: null,
};

/**
 * A tool that takes several files in one repeated slot and returns each under
 * a new name (`RunResult.files`), like the platform's literature renamer. It
 * takes at most three files per run, so a folder of more needs parts.
 */
export const renameTool: Tool = {
  id: "rename-literature-v1",
  name: "Literatur umbenennen",
  description: "Benennt Aufsätze und Bücher nach einem Muster um.",
  category: "tools",
  activity: "auswerten",
  tags: ["Auswerten", "Dateien"],
  icon: { kind: "emoji", value: "🗂️" },
  accepts: {
    text: false,
    files: {
      extensions: [".pdf"],
      max_count: 3,
      slots: [{ name: "file_upload", label: "Literatur", required: true, extensions: [".pdf"] }],
    },
  },
  fields: [
    {
      name: "pattern",
      type: "select",
      label: "Format",
      required: true,
      default: "author_year_title",
      options: [{ value: "author_year_title", label: "Name JJJJ - Titel" }],
    },
  ],
  web_url: null,
};

/** An agentic tool: it researches on the platform and answers like any other tool. */
export const agenticTool: Tool = {
  id: "websearch-v1",
  name: "Websuche",
  description: "Recherchiert im Web und fasst die Quellen für dich zusammen.",
  category: "agentic",
  activity: "auswerten",
  tags: ["Auswerten", "Recherche"],
  icon: { kind: "emoji", value: "🔎" },
  accepts: { text: true, files: { extensions: [], max_count: 0 } },
  fields: [],
  web_url: null,
};

/** The tools every test of the catalog knows; the mock offers a few more on top. */
export const tools: Tool[] = [
  {
    id: "summary-v1",
    name: "Zusammenfassung",
    description: "Fasst Texte und Dokumente in wenigen Absätzen zusammen.",
    category: "tools",
    activity: "auswerten",
    tags: ["Auswerten"],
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
    risk: [
      {
        kind: "ai_act",
        label: "KI-Verordnung: Begrenzt",
        level: "limited",
        text: "KI-Systeme mit begrenztem Risiko, die Transparenzpflichten unterliegen (z. B. Chatbots, Erstellung von Inhalten).",
      },
      {
        kind: "data_protection",
        label: "Datenschutz: Mittel",
        level: "medium",
        text: "Verarbeitung personenbezogener Daten mit moderatem Risiko (z. B. Textverarbeitung mit potenziell persönlichen Inhalten, temporäre Speicherung).",
      },
      {
        kind: "provider",
        label: "KI-Anbieter*in: Niedrig (KI:connect.nrw)",
        level: "low",
        text: "Eingaben werden von Anbieter*innen mit geringem Datenschutzrisiko verarbeitet (z. B. Verarbeitung innerhalb der EU/des EWR oder rein lokale Verarbeitung ohne Datenweitergabe).",
      },
    ],
  },
  {
    id: "proofread-v1",
    name: "Korrekturlesen",
    description: "Findet Rechtschreib-, Grammatik- und Stilfehler.",
    category: "tools",
    activity: "schreiben",
    tags: ["Schreiben"],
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
    activity: "schreiben",
    tags: ["Schreiben", "Barrierefreiheit", "Bild"],
    icon: { kind: "emoji", value: "🖼️" },
    accepts: { text: false, files: { extensions: [".png", ".jpg", ".jpeg"], max_count: 1 } },
    fields: [],
    web_url: null,
  },
  {
    id: "quiz-v1",
    name: "Quiz erstellen",
    description: "Erstellt Quizfragen zu einem Text.",
    category: "tools",
    activity: "lehren",
    tags: ["Lehren", "Prüfungen"],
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
  const tool = [...tools, imageTool, agenticTool, renameTool, ...multiFileTools].find(
    (t) => t.id === toolId,
  );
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

export const chatbots: Chatbot[] = [
  {
    id: "general",
    name: "Allgemeiner Assistent",
    description: "Beantwortet Fragen und hilft beim Schreiben.",
    kind: "platform",
    icon: { kind: "emoji", value: "💬" },
    accepts_files: [".pdf", ".docx", ".txt", ".png", ".jpg"],
  },
  {
    id: "didactics",
    name: "Didaktik-Coach",
    description: "Plant Lehrveranstaltungen und schlägt Methoden vor.",
    kind: "platform",
    icon: { kind: "emoji", value: "🎓" },
    accepts_files: [],
  },
  {
    // Starts from one document, as the platform's tutor does.
    id: "tutor-v1",
    name: "Tutor",
    description: "Erklärt dir den Stoff eines Dokuments und fragt dich ab.",
    kind: "platform",
    icon: { kind: "emoji", value: "🧑‍🏫" },
    accepts_files: [],
    material: {
      slots: [
        {
          name: "material",
          label: "Lernmaterial",
          required: true,
          help_text: "Skript, Folien oder Text, mit dem du lernen möchtest.",
        },
      ],
      extensions: [".pdf", ".docx", ".txt"],
      max_file_bytes: 10 * 1024 * 1024,
      max_chars: 60_000,
      fields: [
        {
          name: "level",
          type: "select",
          label: "Niveau",
          required: true,
          default: "beginner",
          options: [
            { value: "beginner", label: "Einsteiger" },
            { value: "advanced", label: "Fortgeschritten" },
          ],
        },
      ],
      submit_label: "Lernen starten",
    },
  },
  {
    // Starts from two documents and a setting; its own name for starting.
    id: "interviewtrainer-v1",
    name: "Interviewtrainer",
    description: "Übt mit dir ein Vorstellungsgespräch.",
    kind: "platform",
    icon: { kind: "emoji", value: "🎤" },
    accepts_files: [],
    material: {
      slots: [
        { name: "application", label: "Bewerbungsunterlagen", required: true, help_text: null },
        { name: "job_posting", label: "Stellenanzeige", required: false, help_text: null },
      ],
      extensions: [".pdf", ".docx", ".txt"],
      max_file_bytes: 10 * 1024 * 1024,
      max_chars: 30_000,
      fields: [
        {
          name: "role",
          type: "select",
          label: "Rolle",
          required: true,
          default: "friendly",
          options: [
            { value: "friendly", label: "Freundlich" },
            { value: "strict", label: "Streng" },
          ],
        },
      ],
      submit_label: "Interview starten",
    },
  },
  {
    // The KI-Chat: the chatbot that works on folders on this PC.
    id: "generalchat-v1",
    name: "KI-Chat",
    description: "Antwortet, recherchiert und arbeitet mit deinen Ordnern.",
    kind: "platform",
    icon: { kind: "emoji", value: "✨" },
    accepts_files: [],
  },
  {
    id: "custom-7",
    name: "Mein Seminar-Bot",
    description: "Kennt die Unterlagen meines Seminars.",
    kind: "custom",
    icon: null,
    accepts_files: [".pdf"],
  },
];

export const chatAnswer = [
  "Gern! Hier sind drei Ideen:\n\n",
  "1. **Think-Pair-Share** zum Einstieg\n",
  "2. Ein kurzes Quiz zur Wiederholung\n",
  "3. Gruppenarbeit mit Präsentation\n",
];

export interface StoredConversation {
  conversation: Conversation;
  messages: Message[];
}

function chatbotRef(id: string): Conversation["chatbot"] {
  const bot = chatbots.find((candidate) => candidate.id === id);
  return { id, name: bot?.name ?? id, kind: bot?.kind ?? "platform" };
}

export function newConversation(
  id: string,
  chatbotId: string,
  title: string,
  material?: Conversation["material"],
): Conversation {
  const now = new Date().toISOString();
  return {
    id,
    title,
    chatbot: chatbotRef(chatbotId),
    created_at: now,
    updated_at: now,
    web_url: `https://platform.mock/chat/${id}/`,
    ...(material !== undefined && { material }),
  };
}

/** Stored conversations the mock starts with, newest first. */
export function storedConversations(): StoredConversation[] {
  const at = (iso: string) => ({ created_at: iso, updated_at: iso });
  return [
    {
      conversation: {
        ...newConversation("conv-3", "didactics", "Methoden für die erste Sitzung"),
        ...at("2026-12-05T16:40:00Z"),
      },
      messages: [
        {
          id: "m3-1",
          role: "user",
          markdown: "Wie starte ich ein Seminar mit 30 Studierenden?",
          created_at: "2026-12-05T16:39:00Z",
          attachments: [],
          status: "done",
        },
        {
          id: "m3-2",
          role: "assistant",
          markdown: chatAnswer.join(""),
          created_at: "2026-12-05T16:40:00Z",
          attachments: [],
          status: "done",
          run_id: "chat-run-3",
        },
      ],
    },
    {
      conversation: {
        ...newConversation("conv-2", "general", "Gliederung Projektbericht"),
        ...at("2026-12-03T11:15:00Z"),
      },
      messages: [
        {
          id: "m2-1",
          role: "user",
          markdown: "Schlag mir eine Gliederung für den Bericht vor.",
          created_at: "2026-12-03T11:14:00Z",
          attachments: [{ filename: "Projektbericht.pdf", size: 482_133 }],
          status: "done",
        },
        {
          id: "m2-2",
          role: "assistant",
          markdown: "1. Ausgangslage\n2. Vorgehen\n3. Ergebnisse\n4. Ausblick\n",
          created_at: "2026-12-03T11:15:00Z",
          attachments: [],
          status: "done",
          run_id: "chat-run-2",
        },
      ],
    },
    {
      conversation: {
        ...newConversation("conv-1", "custom-7", "Fragen zu Sitzung 4"),
        ...at("2026-11-28T09:02:00Z"),
      },
      messages: [
        {
          id: "m1-1",
          role: "user",
          markdown: "Worum ging es in Sitzung 4?",
          created_at: "2026-11-28T09:01:00Z",
          attachments: [],
          status: "done",
        },
        {
          id: "m1-2",
          role: "assistant",
          markdown: "Um **Feedback-Methoden** und ihre Wirkung.",
          created_at: "2026-11-28T09:02:00Z",
          attachments: [],
          status: "done",
          run_id: "chat-run-1",
        },
      ],
    },
    {
      // A KI-Chat conversation: it opens in the KI-Chat view, not in Chats.
      conversation: {
        ...newConversation("conv-ki-1", "generalchat-v1", "Literaturliste ordnen"),
        ...at("2026-11-20T14:30:00Z"),
      },
      messages: [
        {
          id: "mk-1",
          role: "user",
          markdown: "Wie ordne ich meine Literaturliste am besten?",
          created_at: "2026-11-20T14:29:00Z",
          attachments: [],
          status: "done",
        },
        {
          id: "mk-2",
          role: "assistant",
          markdown: "Nach Themen, und innerhalb der Themen nach Jahr.",
          created_at: "2026-11-20T14:30:00Z",
          attachments: [],
          status: "done",
          run_id: "chat-run-ki-1",
        },
      ],
    },
  ];
}

/** Finished runs the mock starts with, newest first, so Verlauf is not empty in dev. */
const RESULT_FILE_TYPES: Record<string, string> = {
  md: "text/markdown",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pdf: "application/pdf",
};

/** The files the platform lists for a succeeded run, as `rest_api/runs/service.py` builds them. */
export function resultFiles(runId: string, name: string, markdown: string): ResultFile[] {
  return Object.entries(RESULT_FILE_TYPES).map(([id, contentType]) => ({
    id,
    filename: `${name}.${id}`,
    content_type: contentType,
    size: id === "md" ? new TextEncoder().encode(markdown).length : null,
    url: `/api/v1/runs/${runId}/files/${id}/`,
  }));
}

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
        files: resultFiles("hist-3", "Projektbericht – Zusammenfassung", sampleAnswer.join("")),
      },
      rerun: { fields: { length: "short", bullet_points: true } },
    }),
    finished("hist-2", "proofread-v1", "2026-12-04T10:30:00Z", {
      status: "failed",
      credits_charged: null,
      error: {
        code: "no_response",
        message: "Das Modell hat nicht geantwortet. Bitte versuche es erneut.",
      },
      rerun: { fields: {} },
    }),
    finished("hist-1", "quiz-v1", "2026-12-02T08:05:00Z", {
      status: "canceled",
      input_filenames: ["Kapitel 3.docx"],
      error: { code: "canceled", message: "" },
      rerun: { fields: { count: 5, audience: "Klasse 8" } },
    }),
  ];
}
