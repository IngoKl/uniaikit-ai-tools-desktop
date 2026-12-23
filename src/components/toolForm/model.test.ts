// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { Tool } from "@/api/types";
import { tools } from "@/mocks/fixtures";
import { compareTool, multiFileTools } from "@/mocks/multiFileTools";
import {
  fieldKind,
  fileZones,
  initialDraft,
  initialValues,
  validateDraft,
  withZoneFiles,
  zoneFiles,
} from "./model";

function tool(id: string): Tool {
  const found = [...tools, ...multiFileTools].find((t) => t.id === id);
  if (!found) throw new Error(`fixture ${id} missing`);
  return found;
}

const summary = tool("summary-v1");
const altText = tool("alt-text-v1");
const quiz = tool("quiz-v1");
const logs = tool("webserver-log-analyzer-v1");

/** Files as a tool without slots takes them. */
const plain = (...files: File[]) => files.map((file) => ({ slot: null, file }));

describe("fieldKind", () => {
  it("treats unknown field types as text (open set)", () => {
    expect(fieldKind({ name: "x", type: "color_picker", label: "X", required: false })).toBe(
      "text",
    );
    expect(fieldKind({ name: "x", type: "select", label: "X", required: false })).toBe("select");
    expect(fieldKind({ name: "x", type: "date", label: "X", required: false })).toBe("date");
  });
});

describe("initialValues", () => {
  it("uses server defaults and empty values per type", () => {
    expect(initialValues(summary.fields)).toEqual({ length: "medium", bullet_points: false });
    expect(initialValues(quiz.fields)).toEqual({ count: 5, audience: "" });
  });

  it("lets previous values (rerun) override defaults", () => {
    expect(initialDraft(summary, { length: "short" }).values).toEqual({
      length: "short",
      bullet_points: false,
    });
  });
});

describe("fileZones", () => {
  it("is empty for a tool without files", () => {
    expect(fileZones(tool("proofread-v1"))).toEqual([]);
  });

  it("is one zone for every file without slots and with a single repeated slot", () => {
    expect(fileZones(summary)).toEqual([
      {
        slot: null,
        label: null,
        required: false,
        extensions: [".pdf", ".docx", ".txt"],
        maxCount: 1,
      },
    ]);
    expect(fileZones(logs)).toEqual([
      {
        slot: "file_upload",
        label: null,
        required: false,
        extensions: [".log", ".txt", ".gz", ".csv"],
        maxCount: 20,
      },
    ]);
  });

  it("is one zone per document, for one file of the tool's types each", () => {
    expect(fileZones(compareTool).map(({ slot, required, maxCount }) => [slot, required, maxCount]))
      // biome-ignore format: one line per document
      .toEqual([
      ["document_a", true, 1],
      ["document_b", true, 1],
    ]);
  });

  it("takes the tool's types for a slot that names none, as the platform checks it", () => {
    const { files } = compareTool.accepts;
    const slots = (files.slots ?? []).map((slot, index) =>
      index === 0 ? { ...slot, extensions: [] } : { ...slot, extensions: [".md"] },
    );
    const zones = fileZones({
      ...compareTool,
      accepts: { text: false, files: { ...files, slots } },
    });
    expect(zones.map((zone) => zone.extensions)).toEqual([files.extensions, [".md"]]);
  });

  it("keeps the files of the other zones when one changes", () => {
    const [first, second] = fileZones(compareTool);
    if (first === undefined || second === undefined) throw new Error("two documents expected");
    const a = new File(["a"], "a.pdf");
    const b = new File(["b"], "b.pdf");
    const both = withZoneFiles(withZoneFiles([], first, [a]), second, [b]);
    expect(zoneFiles(both, first)).toEqual([a]);
    expect(zoneFiles(withZoneFiles(both, first, []), first)).toEqual([]);
    expect(zoneFiles(withZoneFiles(both, first, []), second)).toEqual([b]);
  });
});

describe("validateDraft", () => {
  it("asks for text or a file", () => {
    expect(validateDraft(summary, initialDraft(summary))).toEqual([{ kind: "missing_input" }]);
  });

  it("accepts text alone", () => {
    expect(validateDraft(summary, { ...initialDraft(summary), text: "Ein Text" })).toEqual([]);
  });

  it("accepts an allowed file and rejects others", () => {
    const pdf = new File(["x"], "Bericht.PDF");
    const exe = new File(["x"], "setup.exe");
    expect(validateDraft(summary, { ...initialDraft(summary), files: plain(pdf) })).toEqual([]);
    expect(validateDraft(altText, { ...initialDraft(altText), files: plain(exe) })).toContainEqual({
      kind: "file_type",
      file: "setup.exe",
    });
  });

  it("limits file count and size", () => {
    const a = new File(["12345"], "a.pdf");
    const b = new File(["1"], "b.pdf");
    const problems = validateDraft(
      summary,
      { ...initialDraft(summary), files: plain(a, b) },
      { maxFileBytes: 4 },
    );
    expect(problems).toContainEqual({ kind: "too_many_files", max: 1 });
    expect(problems).toContainEqual({ kind: "file_too_large", file: "a.pdf", maxBytes: 4 });
  });

  it("names each required document that is missing", () => {
    const draft = initialDraft(compareTool);
    expect(validateDraft(compareTool, draft)).toEqual([
      { kind: "missing_file", slot: "document_a" },
      { kind: "missing_file", slot: "document_b" },
    ]);
    const original = { slot: "document_a", file: new File(["a"], "a.pdf") };
    expect(validateDraft(compareTool, { ...draft, files: [original] })).toEqual([
      { kind: "missing_file", slot: "document_b" },
    ]);
  });

  it("asks a tool with one repeated upload for any file", () => {
    expect(validateDraft(logs, initialDraft(logs))).toEqual([{ kind: "missing_input" }]);
    expect(validateDraft(logs, initialDraft(logs), { extraFiles: 3 })).toEqual([]);
  });

  it("requires required fields", () => {
    const draft = { ...initialDraft(quiz), text: "Text", values: { count: null, audience: "" } };
    expect(validateDraft(quiz, draft)).toEqual([{ kind: "required", field: "count" }]);
  });
});
