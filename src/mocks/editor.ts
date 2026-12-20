/**
 * Mock of the editor's operations (tag `editor`): the
 * writing help (the Schreibassistenz with its real form), the person's
 * folders with a stale-save check (`file_changed`), and the suggestion a
 * writing run streams, which depends on the task so a test can tell them
 * apart. Spread into `createHandlers` (`handlers.ts`), which also routes a
 * run of `writingTool` to `writingFrames`.
 */
import { HttpResponse, http } from "msw";
import type { FolderEntry, PlatformFolder, Tool, WritingHelp } from "@/api/types";

export const writingTool: Tool = {
  id: "schreibassistenz-v1",
  name: "Schreibassistenz",
  description:
    "Ich möchte markierten Text umformulieren, kürzen, ausführen, korrigieren oder weiterschreiben lassen",
  category: "tools",
  activity: "schreiben",
  tags: ["Schreiben"],
  icon: { kind: "emoji", value: "✍️" },
  accepts: { text: true, files: { extensions: [], max_count: 0 } },
  fields: [
    {
      name: "aktion",
      type: "select",
      label: "Aufgabe",
      required: false,
      default: "umformulieren",
      options: [
        { value: "umformulieren", label: "Umformulieren" },
        { value: "kuerzen", label: "Kürzen" },
        { value: "ausfuehren", label: "Ausführen" },
        { value: "korrigieren", label: "Rechtschreibung und Grammatik korrigieren" },
        { value: "vereinfachen", label: "Vereinfachen" },
        { value: "tonfall", label: "Tonfall ändern" },
        { value: "weiterschreiben", label: "Weiterschreiben" },
        { value: "eigene", label: "Eigene Anweisung" },
      ],
    },
    {
      name: "tonfall",
      type: "select",
      label: "Tonfall",
      required: false,
      default: "sachlich",
      options: [
        { value: "sachlich", label: "Sachlich" },
        { value: "locker", label: "Locker" },
        { value: "foermlich", label: "Förmlich" },
        { value: "freundlich", label: "Freundlich" },
      ],
    },
    {
      name: "anweisung",
      type: "textarea",
      label: "Eigene Anweisung",
      required: false,
      default: "",
      placeholder: "z. B.: Mach daraus eine Aufzählung",
    },
    { name: "text_davor", type: "textarea", label: "Text davor (optional)", required: false },
    { name: "text_danach", type: "textarea", label: "Text danach (optional)", required: false },
    {
      name: "bisheriger_vorschlag",
      type: "textarea",
      label: "Bisheriger Vorschlag (optional)",
      required: false,
    },
  ],
  web_url: "https://platform.mock/tools/schreibassistenz/",
};

export const writingHelp: WritingHelp = {
  tool: writingTool,
  max_selection_chars: 8000,
  context_chars: 2000,
  info_url: "https://platform.mock/tools/schreibassistenz/",
};

/** What a writing run was asked, as the mock keeps it until its stream is read. */
export interface WritingInput {
  text: string;
  fields: Record<string, unknown>;
}

/** A suggestion per task, made from the text so a test can predict it. */
export function writingSuggestion({ text, fields }: WritingInput): string {
  const task = String(fields.aktion ?? "umformulieren");
  const again = String(fields.bisheriger_vorschlag ?? "") !== "";
  switch (task) {
    case "korrigieren":
      return text
        .replace(/\bTeh\b/g, "The")
        .replace(/\bmonday\b/g, "Monday")
        .replace(/\bdiscused\b/g, "discussed");
    case "kuerzen":
      return `${text.split(/(?<=[.!?])\s/)[0] ?? text}`;
    case "weiterschreiben":
      return "Am Ende des Semesters werten wir die Erfahrungen gemeinsam aus.";
    case "tonfall":
      return `(${String(fields.tonfall ?? "sachlich")}) ${text}`;
    case "eigene":
      return `- ${text.split(/(?<=[.!?])\s/).join("\n- ")}`;
    default:
      return again ? `Noch einmal anders: ${text}` : `Neu formuliert: ${text}`;
  }
}

/** The frames of a writing run: deltas of the suggestion, the result, done. */
export function writingFrames(input: WritingInput): [string, Record<string, unknown>][] {
  const suggestion = writingSuggestion(input);
  const words = suggestion.split(/(?<=\s)/);
  const half = Math.ceil(words.length / 2);
  const parts = [words.slice(0, half).join(""), words.slice(half).join("")].filter(Boolean);
  const result = { markdown: suggestion, files: [] };
  return [
    ["status", { status: "running", phase: "thinking", filename: null }],
    ...parts.map((text): [string, Record<string, unknown>] => ["delta", { text }]),
    ["result", { result }],
    ["done", { status: "succeeded", credits_charged: "0.50", credit_balance: "119.50" }],
  ];
}

interface MockFile {
  content: string | null;
  updatedAt: string;
}

export const mockFolders: PlatformFolder[] = [
  {
    id: "f-seminar",
    name: "Seminar Medienbildung",
    owner_name: "Ingo",
    shared: false,
    can_edit: true,
    writing_help: true,
    updated_at: "2026-12-12T10:00:00Z",
    web_url: "https://platform.mock/user/content/folders/f-seminar/",
  },
  {
    id: "f-team",
    name: "Team-Handbuch",
    owner_name: "Sam Muster",
    shared: true,
    can_edit: false,
    writing_help: false,
    updated_at: "2026-12-01T08:00:00Z",
    web_url: "https://platform.mock/user/content/folders/f-team/",
  },
];

function initialFiles(): Map<string, Map<string, MockFile>> {
  const stamp = "2026-12-12T10:00:00+00:00";
  return new Map([
    [
      "f-seminar",
      new Map<string, MockFile>([
        [
          "Ablaufplan.md",
          {
            content:
              "# Ablaufplan\n\nIn der ersten Sitzung lernen sich die Teilnehmenden kennen und klären ihre Erwartungen.\n",
            updatedAt: stamp,
          },
        ],
        [
          "Entwürfe/Aufgabe 1.md",
          { content: "Beschreibe ein Lernvideo, das dir geholfen hat.\n", updatedAt: stamp },
        ],
        ["Bilder/Tafel.png", { content: null, updatedAt: stamp }],
      ]),
    ],
    [
      "f-team",
      new Map<string, MockFile>([
        [
          "Willkommen.md",
          { content: "# Willkommen im Team\n", updatedAt: "2026-12-01T08:00:00+00:00" },
        ],
      ]),
    ],
  ]);
}

function error(status: number, code: string, detail: string) {
  return HttpResponse.json({ success: false, error: code, detail }, { status });
}

function entriesOf(files: Map<string, MockFile>): FolderEntry[] {
  const directories = new Set<string>();
  for (const path of files.keys()) {
    const parts = path.split("/");
    for (let i = 1; i < parts.length; i += 1) directories.add(parts.slice(0, i).join("/"));
  }
  const entries: FolderEntry[] = [
    ...[...directories].map((path) => ({ path, kind: "directory", size: 0, updated_at: null })),
    ...[...files].map(([path, file]) => ({
      path,
      kind: file.content === null ? "image" : "text",
      size: file.content?.length ?? 2048,
      updated_at: file.updatedAt,
    })),
  ];
  return entries.sort((a, b) => a.path.localeCompare(b.path));
}

export function editorHandlers(
  base: string,
  isAuthorized: (request: Request) => boolean,
  unauthorized: () => Response,
) {
  const files = initialFiles();
  let clock = Date.parse("2026-12-14T09:00:00Z");
  const nextStamp = () => {
    clock += 1000;
    return new Date(clock).toISOString().replace("Z", "+00:00");
  };
  const folderOf = (id: string) => mockFolders.find((folder) => folder.id === id);

  return [
    http.get(`${base}/api/v1/writing-help/`, ({ request }) =>
      isAuthorized(request)
        ? HttpResponse.json({ success: true, writing_help: writingHelp })
        : unauthorized(),
    ),
    http.get(`${base}/api/v1/folders/`, ({ request }) => {
      if (!isAuthorized(request)) return unauthorized();
      const q = (new URL(request.url).searchParams.get("q") ?? "").toLocaleLowerCase("de");
      const matching = mockFolders.filter((folder) =>
        q.split(/\s+/).every((word) => folder.name.toLocaleLowerCase("de").includes(word)),
      );
      return HttpResponse.json({
        success: true,
        total: matching.length,
        count: matching.length,
        limit: 50,
        offset: 0,
        folders: matching,
      });
    }),
    http.get(`${base}/api/v1/folders/:folderId/`, ({ request, params }) => {
      if (!isAuthorized(request)) return unauthorized();
      const folder = folderOf(String(params.folderId));
      const folderFiles = files.get(String(params.folderId));
      if (folder === undefined || folderFiles === undefined) {
        return error(404, "not_found", "Ordner nicht gefunden.");
      }
      return HttpResponse.json({
        success: true,
        folder,
        entries: entriesOf(folderFiles),
        max_file_bytes: 1024 * 1024,
      });
    }),
    http.get(`${base}/api/v1/folders/:folderId/files/`, ({ request, params }) => {
      if (!isAuthorized(request)) return unauthorized();
      const path = new URL(request.url).searchParams.get("path") ?? "";
      const file = files.get(String(params.folderId))?.get(path);
      if (file === undefined) return error(404, "not_found", `Datei nicht gefunden: ${path}`);
      if (file.content === null) return error(409, "not_text", "Das ist keine Textdatei.");
      return HttpResponse.json({
        success: true,
        file: { path, content: file.content, updated_at: file.updatedAt },
      });
    }),
    http.put(`${base}/api/v1/folders/:folderId/files/`, async ({ request, params }) => {
      if (!isAuthorized(request)) return unauthorized();
      const folder = folderOf(String(params.folderId));
      const folderFiles = files.get(String(params.folderId));
      if (folder === undefined || folderFiles === undefined) {
        return error(404, "not_found", "Ordner nicht gefunden.");
      }
      if (!folder.can_edit) return error(403, "forbidden", "Keine Berechtigung.");
      const path = new URL(request.url).searchParams.get("path") ?? "";
      const body = (await request.json()) as {
        content: string;
        expected_updated_at?: string | null;
        create_only?: boolean;
      };
      const existing = folderFiles.get(path);
      if (body.create_only && existing !== undefined) {
        return error(409, "file_exists", `Die Datei „${path}“ gibt es schon.`);
      }
      if (existing?.content === null) return error(409, "not_text", "Das ist keine Textdatei.");
      if (
        body.expected_updated_at != null &&
        (existing === undefined || existing.updatedAt !== body.expected_updated_at)
      ) {
        return error(409, "file_changed", "Die Datei wurde inzwischen geändert.");
      }
      const updatedAt = nextStamp();
      folderFiles.set(path, { content: body.content, updatedAt });
      return HttpResponse.json({
        success: true,
        file: {
          path,
          size: body.content.length,
          created: existing === undefined,
          updated_at: updatedAt,
        },
      });
    }),
  ];
}
