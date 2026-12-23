// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { Field, Tool } from "@/api/types";
import { tools } from "@/mocks/fixtures";
import { compareTool, multiFileTools } from "@/mocks/multiFileTools";
import {
  fieldKind,
  fileZones,
  fitDraft,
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

describe("a form that has changed since", () => {
  const field = (name: string, type: string, more: Partial<Field> = {}): Field => ({
    name,
    type,
    label: name,
    required: false,
    ...more,
  });
  const choices = (...values: string[]) => ({
    options: values.map((value) => ({ value, label: value })),
  });

  it("keeps what is still offered and takes the defaults for the rest", () => {
    const fields = [
      field("length", "select", {
        required: true,
        default: "medium",
        ...choices("medium", "long"),
      }),
      field("tone", "select", { default: "neutral", ...choices("neutral", "warm") }),
      field("parts", "multiselect", choices("intro", "end")),
      field("count", "number", { default: 5 }),
      field("audience", "text"),
      field("added", "boolean", { default: true }),
    ];
    const earlier = {
      length: "short",
      tone: "",
      parts: ["intro", "middle"],
      count: null,
      audience: "Erstsemester",
      removed: "x",
    };
    expect(initialValues(fields, earlier)).toEqual({
      length: "medium",
      tone: "",
      parts: ["intro"],
      count: null,
      audience: "Erstsemester",
      added: true,
    });
  });

  it("keeps the text and the files that still have a place", () => {
    const [first, second] = fileZones(compareTool);
    if (first === undefined || second === undefined) throw new Error("fixture");
    const draft = {
      ...initialDraft(compareTool),
      text: "Mein Text",
      files: [
        { slot: first.slot, file: new File(["a"], "a.pdf") },
        { slot: second.slot, file: new File(["b"], "b.pdf") },
      ],
    };
    const { files } = compareTool.accepts;
    const changed: Tool = {
      ...compareTool,
      accepts: {
        ...compareTool.accepts,
        files: { ...files, slots: (files.slots ?? []).filter((slot) => slot.name === first.slot) },
      },
    };
    const fitted = fitDraft(changed, draft);
    expect(fitted.text).toBe("Mein Text");
    expect(fitted.files).toEqual([draft.files[0]]);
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

  it("limits files and text together", () => {
    const pair = plain(new File(["1234"], "a.pdf"), new File(["1234"], "b.pdf"));
    const total = (tool: Tool, text: string, maxContentBytes?: number) =>
      validateDraft(tool, { ...initialDraft(tool), files: pair, text }, { maxContentBytes }).find(
        (problem) => problem.kind === "total_too_large",
      );
    expect(total(summary, "", 8)).toBeUndefined();
    expect(total(summary, "", 7)).toEqual({
      kind: "total_too_large",
      maxBytes: 7,
      withText: false,
    });
    // „ä“ takes two bytes.
    expect(total(summary, "ä", 10)).toBeUndefined();
    expect(total(summary, "ä", 9)).toEqual({
      kind: "total_too_large",
      maxBytes: 9,
      withText: true,
    });
    expect(total(summary, "ä")).toBeUndefined();
    // The tool's own limit counts its files only.
    const files = { ...summary.accepts.files, max_total_bytes: 7 };
    const strict = { ...summary, accepts: { ...summary.accepts, files } };
    expect(total(strict, "ä", 100)).toEqual({
      kind: "total_too_large",
      maxBytes: 7,
      withText: false,
    });
  });

  it("wants a required checkbox ticked", () => {
    const consent = { name: "consent", type: "boolean", label: "Einverstanden", required: true };
    const tool: Tool = { ...summary, fields: [consent] };
    const draft = { ...initialDraft(tool), text: "Text" };
    expect(validateDraft(tool, { ...draft, values: { consent: false } })).toEqual([
      { kind: "required", field: "consent" },
    ]);
    expect(validateDraft(tool, { ...draft, values: { consent: true } })).toEqual([]);
  });

  it("requires required fields", () => {
    const draft = { ...initialDraft(quiz), text: "Text", values: { count: null, audience: "" } };
    expect(validateDraft(quiz, draft)).toEqual([{ kind: "required", field: "count" }]);
  });
});
