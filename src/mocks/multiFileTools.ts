/**
 * The platform's tools that take several files, with the slots and fields its
 * catalog sends for them. The mock catalog offers the document comparison;
 * the form is tested with all of them.
 */
import type { Tool } from "@/api/types";

const DOCUMENTS = [".pdf", ".txt", ".md", ".docx", ".epub"];

/** Two different documents, each in its own slot. */
export const compareTool: Tool = {
  id: "documentcomparison-v1",
  name: "Dokumentenvergleich",
  description:
    "Ich möchte zwei Dokumente inhaltlich vergleichen und Unterschiede analysieren lassen",
  category: "tools",
  activity: "auswerten",
  tags: ["Auswerten"],
  icon: { kind: "emoji", value: "📄" },
  accepts: {
    text: false,
    files: {
      extensions: DOCUMENTS,
      max_count: 2,
      slots: [
        {
          name: "document_a",
          label: "Dokument A (Original / Ausgangsdokument)",
          required: true,
          extensions: DOCUMENTS,
        },
        {
          name: "document_b",
          label: "Dokument B (Vergleichsdokument)",
          required: true,
          extensions: DOCUMENTS,
        },
      ],
    },
  },
  fields: [],
  web_url: null,
};

export const multiFileTools: Tool[] = [
  compareTool,
  {
    id: "referenceapplication-v1",
    name: "Bewerbungsvergleich",
    description: "Ich möchte zwei Bewerbungen (PDF) auf Ähnlichkeiten und Unterschiede vergleichen",
    category: "tools",
    activity: "auswerten",
    tags: ["Auswerten", "HR"],
    icon: { kind: "emoji", value: "🔀" },
    accepts: {
      text: false,
      files: {
        extensions: [".pdf"],
        max_count: 2,
        slots: [
          {
            name: "reference_application",
            label: "Referenzbewerbung",
            required: true,
            extensions: [".pdf"],
          },
          {
            name: "comparison_application",
            label: "Zu vergleichende Bewerbung",
            required: true,
            extensions: [".pdf"],
          },
        ],
      },
    },
    fields: [],
    web_url: null,
  },
  {
    id: "denyapplication-v1",
    name: "Absagetext-Generator",
    description:
      "Ich möchte eine begründete Absage zu einer Bewerbung anhand der Stellenausschreibung erstellen",
    category: "tools",
    activity: "schreiben",
    tags: ["Schreiben", "HR"],
    icon: { kind: "emoji", value: "❌" },
    accepts: {
      text: false,
      files: {
        extensions: [".pdf"],
        max_count: 2,
        slots: [
          {
            name: "application_file",
            label: "Bewerbungsunterlagen",
            required: true,
            extensions: [".pdf"],
          },
          { name: "job_file", label: "Stellenausschreibung", required: true, extensions: [".pdf"] },
        ],
      },
    },
    fields: [],
    web_url: null,
  },
  {
    id: "okfgenerator-v1",
    name: "OKF-Generator",
    description: "Ich möchte aus meinen Dokumenten eine OKF-Wissensstruktur erstellen",
    category: "tools",
    activity: "auswerten",
    tags: ["Auswerten"],
    icon: { kind: "emoji", value: "🧩" },
    accepts: {
      text: false,
      files: {
        extensions: DOCUMENTS,
        max_count: 4,
        slots: [
          { name: "document_1", label: "Dokument 1", required: true, extensions: DOCUMENTS },
          {
            name: "document_2",
            label: "Dokument 2 (optional)",
            required: false,
            extensions: DOCUMENTS,
          },
          {
            name: "document_3",
            label: "Dokument 3 (optional)",
            required: false,
            extensions: DOCUMENTS,
          },
          {
            name: "document_4",
            label: "Dokument 4 (optional)",
            required: false,
            extensions: DOCUMENTS,
          },
        ],
      },
    },
    fields: [
      {
        name: "topic",
        type: "text",
        label: "Themenschwerpunkt (optional)",
        required: false,
        default: "",
        placeholder: "z. B. Didaktik, Klimapolitik …",
        max_length: 200,
      },
      {
        name: "notes",
        type: "textarea",
        label: "Zusätzliche Hinweise (optional)",
        required: false,
        default: "",
        placeholder: "z. B. gewünschte Gliederung oder Fokus",
      },
    ],
    web_url: null,
  },
  {
    id: "kursfeedback-v1",
    name: "Kursfeedback-Auswertung",
    description: "Ich möchte Freitext-Evaluationen zu Themen clustern und Verbesserungen ableiten",
    category: "tools",
    activity: "lehren",
    tags: ["Lehren", "Befragung"],
    icon: { kind: "emoji", value: "📊" },
    accepts: {
      text: false,
      files: {
        extensions: [".txt", ".csv", ".pdf", ".md", ".docx"],
        max_count: 20,
        slots: [
          {
            name: "file_upload",
            label: "Rückmeldungen",
            required: true,
            extensions: [".txt", ".csv", ".pdf", ".md", ".docx"],
          },
        ],
      },
    },
    fields: [],
    web_url: null,
  },
  {
    id: "literature-rename-v1",
    name: "Literatur-Umbenenner",
    description:
      "Ich möchte Bücher, Aufsätze und andere Literaturdateien nach einem festen Namensmuster umbenennen",
    category: "tools",
    activity: "auswerten",
    tags: ["Auswerten", "Wissenschaft"],
    icon: { kind: "emoji", value: "🏷️" },
    accepts: {
      text: false,
      files: {
        extensions: [".pdf", ".docx", ".epub"],
        max_count: 20,
        slots: [
          {
            name: "file_upload",
            label: "Literatur",
            required: true,
            extensions: [".pdf", ".docx", ".epub"],
          },
        ],
      },
    },
    fields: [
      {
        name: "name_format",
        type: "select",
        label: "Namensformat",
        help_text: "Wähle eine Vorlage oder „Eigenes Muster“.",
        required: false,
        default: "surname_year_title",
        options: [
          { value: "surname_year_title", label: "Nachname JJJJ - Titel" },
          { value: "surname_paren_year_title", label: "Nachname (JJJJ) - Titel" },
          { value: "year_surname_title", label: "JJJJ - Nachname - Titel" },
          { value: "custom", label: "Eigenes Muster" },
        ],
      },
      {
        name: "custom_pattern",
        type: "text",
        label: "Eigenes Muster",
        help_text: "Nur bei „Eigenes Muster“. Platzhalter: {Nachname} {Jahr} {Titel} {Untertitel}.",
        required: false,
        default: "",
        placeholder: "{Nachname} ({Jahr}) {Titel}",
      },
      {
        name: "author_count",
        type: "select",
        label: "Autor*innen im Namen",
        help_text: "Beispiele: „Müller“, „Müller & Schmidt“, „Müller et al.“.",
        required: false,
        default: "two",
        options: [
          { value: "two", label: "Bis zu zwei, ab drei „et al.“" },
          { value: "first", label: "Nur die erste Person" },
          { value: "all", label: "Alle Personen" },
        ],
      },
      {
        name: "include_subtitle",
        type: "boolean",
        label: "Untertitel anhängen",
        help_text:
          "Hängt den Untertitel an den Titel an. Ohne Wirkung, wenn dein Muster {Untertitel} selbst enthält.",
        required: false,
        default: false,
      },
      {
        name: "max_length",
        type: "number",
        label: "Maximale Länge des Namens",
        help_text: "Zeichen ohne Dateiendung. Ein längerer Titel wird gekürzt.",
        required: false,
        default: 120,
        min: 30,
        max: 200,
      },
    ],
    web_url: null,
  },
  {
    id: "webserver-log-analyzer-v1",
    name: "Webserver-Log-Analyse",
    description:
      "Ich möchte Webserver-Logfiles auf Traffic, Fehler, Sicherheitsindikatoren und Performance hin auswerten",
    category: "tools",
    activity: "auswerten",
    tags: ["Programmieren", "Daten"],
    icon: { kind: "emoji", value: "📊" },
    accepts: {
      text: false,
      files: {
        extensions: [".log", ".txt", ".gz", ".csv"],
        max_count: 20,
        slots: [
          {
            name: "file_upload",
            label: "Logdateien",
            required: true,
            extensions: [".log", ".txt", ".gz", ".csv"],
          },
        ],
      },
    },
    fields: [],
    web_url: null,
  },
];
