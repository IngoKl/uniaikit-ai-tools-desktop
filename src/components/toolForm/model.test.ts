// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { Tool } from "@/api/types";
import { tools } from "@/mocks/fixtures";
import { fieldKind, initialDraft, initialValues, validateDraft } from "./model";

function tool(id: string): Tool {
  const found = tools.find((t) => t.id === id);
  if (!found) throw new Error(`fixture ${id} missing`);
  return found;
}

const summary = tool("summary-v1");
const altText = tool("alt-text-v1");
const quiz = tool("quiz-v1");

describe("fieldKind", () => {
  it("treats unknown field types as text (open set)", () => {
    expect(fieldKind({ name: "x", type: "color_picker", label: "X", required: false })).toBe(
      "text",
    );
    expect(fieldKind({ name: "x", type: "select", label: "X", required: false })).toBe("select");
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
    expect(validateDraft(summary, { ...initialDraft(summary), files: [pdf] })).toEqual([]);
    expect(validateDraft(altText, { ...initialDraft(altText), files: [exe] })).toContainEqual({
      kind: "file_type",
      file: "setup.exe",
    });
  });

  it("limits file count and size", () => {
    const a = new File(["12345"], "a.pdf");
    const b = new File(["1"], "b.pdf");
    const problems = validateDraft(
      summary,
      { ...initialDraft(summary), files: [a, b] },
      { maxFileBytes: 4 },
    );
    expect(problems).toContainEqual({ kind: "too_many_files", max: 1 });
    expect(problems).toContainEqual({ kind: "file_too_large", file: "a.pdf", maxBytes: 4 });
  });

  it("requires required fields", () => {
    const draft = { ...initialDraft(quiz), text: "Text", values: { count: null, audience: "" } };
    expect(validateDraft(quiz, draft)).toEqual([{ kind: "required", field: "count" }]);
  });
});
