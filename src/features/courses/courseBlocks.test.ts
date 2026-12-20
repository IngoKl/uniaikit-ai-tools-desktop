import { describe, expect, it } from "vitest";
import {
  assetIdFromUrl,
  clozeParts,
  formatShare,
  hasAnswer,
  parseChoice,
  parseEssay,
  parseQuiz,
  readPending,
  readVerdict,
  storedQuizAnswer,
  wordCount,
} from "./courseBlocks";

describe("parseQuiz", () => {
  it("reads each subtype the platform sends", () => {
    const options = [
      { id: "a", text: "A" },
      { id: "b", text: "B" },
    ];
    expect(parseQuiz({ subtype: "single", prompt: "Frage", options, max_attempts: 2 })).toEqual({
      subtype: "single",
      prompt: "Frage",
      options,
      maxAttempts: 2,
    });
    expect(parseQuiz({ subtype: "multiple", prompt: "", options })).toMatchObject({
      subtype: "multiple",
      maxAttempts: 0,
    });
    expect(parseQuiz({ subtype: "true_false", prompt: "x" })).toMatchObject({
      subtype: "true_false",
    });
    expect(parseQuiz({ subtype: "text_entry", prompt: "x" })).toMatchObject({
      subtype: "text_entry",
    });
    expect(parseQuiz({ subtype: "ordering", prompt: "x", items: options })).toMatchObject({
      subtype: "ordering",
      items: options,
    });
    expect(
      parseQuiz({ subtype: "cloze", prompt: "", text: "Ein {{g-1}}.", gaps: [{ id: "g-1" }] }),
    ).toMatchObject({ subtype: "cloze" });
  });

  it("returns null for what the app cannot show", () => {
    expect(parseQuiz({ subtype: "hotspot", prompt: "x" })).toBeNull();
    expect(parseQuiz({ subtype: "single", prompt: "x", options: [] })).toBeNull();
    expect(parseQuiz({ subtype: "ordering", prompt: "x", items: "no" })).toBeNull();
    expect(parseQuiz({ subtype: "cloze", prompt: "x", text: "no gap", gaps: [] })).toBeNull();
    expect(parseQuiz({})).toBeNull();
  });

  it("drops entries without an id", () => {
    const model = parseQuiz({
      subtype: "single",
      prompt: "x",
      options: [{ id: "a", text: "A" }, { text: "no id" }, null, { id: 3 }],
    });
    expect(model).toMatchObject({ options: [{ id: "a", text: "A" }] });
  });
});

describe("clozeParts", () => {
  it("cuts the text at its gaps and numbers them", () => {
    const parts = clozeParts("Ein {{a-1}} und {{b_2}}.", [
      { id: "a-1", options: ["x", "y", 3] },
      { id: "b_2" },
    ]);
    expect(parts).toEqual([
      { kind: "text", text: "Ein " },
      { kind: "gap", id: "a-1", options: ["x", "y"], number: 1 },
      { kind: "text", text: " und " },
      { kind: "gap", id: "b_2", options: [], number: 2 },
      { kind: "text", text: "." },
    ]);
  });

  it("leaves a text without gaps whole", () => {
    expect(clozeParts("nichts", [])).toEqual([{ kind: "text", text: "nichts" }]);
  });
});

describe("hasAnswer", () => {
  const options = [{ id: "a", text: "A" }];
  it("asks only that something was answered; the server grades", () => {
    const single = parseQuiz({ subtype: "single", prompt: "", options });
    const multiple = parseQuiz({ subtype: "multiple", prompt: "", options });
    const trueFalse = parseQuiz({ subtype: "true_false", prompt: "" });
    const text = parseQuiz({ subtype: "text_entry", prompt: "" });
    if (!single || !multiple || !trueFalse || !text) throw new Error("model");
    expect(hasAnswer(single, undefined)).toBe(false);
    expect(hasAnswer(single, "a")).toBe(true);
    expect(hasAnswer(multiple, [])).toBe(false);
    expect(hasAnswer(multiple, ["a"])).toBe(true);
    expect(hasAnswer(trueFalse, false)).toBe(true);
    expect(hasAnswer(trueFalse, undefined)).toBe(false);
    expect(hasAnswer(text, "  ")).toBe(false);
    expect(hasAnswer(text, "x")).toBe(true);
  });

  it("wants every entry of an ordering and one filled gap", () => {
    const ordering = parseQuiz({
      subtype: "ordering",
      prompt: "",
      items: [
        { id: "a", text: "A" },
        { id: "b", text: "B" },
      ],
    });
    const cloze = parseQuiz({ subtype: "cloze", prompt: "", text: "{{g}}", gaps: [{ id: "g" }] });
    if (!ordering || !cloze) throw new Error("model");
    expect(hasAnswer(ordering, ["a"])).toBe(false);
    expect(hasAnswer(ordering, ["b", "a"])).toBe(true);
    expect(hasAnswer(cloze, {})).toBe(false);
    expect(hasAnswer(cloze, { g: " " })).toBe(false);
    expect(hasAnswer(cloze, { g: "x" })).toBe(true);
  });
});

describe("storedQuizAnswer", () => {
  it("takes the stored answer only in the shape the subtype sends", () => {
    const single = parseQuiz({ subtype: "single", prompt: "", options: [{ id: "a", text: "A" }] });
    const multiple = parseQuiz({
      subtype: "multiple",
      prompt: "",
      options: [{ id: "a", text: "A" }],
    });
    const cloze = parseQuiz({ subtype: "cloze", prompt: "", text: "{{g}}", gaps: [{ id: "g" }] });
    if (!single || !multiple || !cloze) throw new Error("model");
    expect(storedQuizAnswer(single, "a")).toBe("a");
    expect(storedQuizAnswer(single, ["a"])).toBeUndefined();
    expect(storedQuizAnswer(multiple, ["a"])).toEqual(["a"]);
    expect(storedQuizAnswer(multiple, [1])).toBeUndefined();
    expect(storedQuizAnswer(cloze, { g: "x", h: 3 })).toEqual({ g: "x" });
    expect(storedQuizAnswer(cloze, "x")).toBeUndefined();
  });
});

describe("parseChoice and parseEssay", () => {
  it("reads a choice's options and an essay's limits", () => {
    expect(
      parseChoice({ prompt: "Weg?", options: [{ id: "a", label: "A", description: "d" }] }),
    ).toEqual({ prompt: "Weg?", options: [{ id: "a", label: "A", description: "d" }] });
    expect(parseChoice({ prompt: "x", options: [] })).toBeNull();
    expect(parseEssay({ prompt: "p", min_words: 5, max_words: "no" })).toEqual({
      prompt: "p",
      minWords: 5,
      maxWords: 0,
      rubric: "",
    });
  });
});

describe("wordCount", () => {
  it("counts words, not spaces", () => {
    expect(wordCount("")).toBe(0);
    expect(wordCount("  ")).toBe(0);
    expect(wordCount("ein  Wort\nund noch eins")).toBe(5);
  });
});

describe("assetIdFromUrl", () => {
  const id = "a0a0a0a0-0001-4a00-8000-00000000a001";
  it("takes the file id off a media_url", () => {
    expect(assetIdFromUrl(`https://p.example/api/v1/courses/c/media/${id}`)).toBe(id);
    expect(assetIdFromUrl(`https://p.example/kit/api/v1/courses/c/media/${id}/`)).toBe(id);
  });
  it("is null for anything else", () => {
    expect(assetIdFromUrl(null)).toBeNull();
    expect(assetIdFromUrl("not a url")).toBeNull();
    expect(assetIdFromUrl("https://p.example/media/abc")).toBeNull();
  });
});

describe("readVerdict", () => {
  it("reads a quiz verdict's open extras", () => {
    const view = readVerdict({
      score: 1,
      max_score: 2,
      passed: false,
      feedback: "f",
      correct: false,
      explanation: "e",
      solution: ["x", 3],
      option_feedback: { a: "gut", b: " " },
      gaps: { g: true, h: "no" },
      attempts: 1,
      attempts_left: 0,
    } as never);
    expect(view).toMatchObject({
      score: 1,
      maxScore: 2,
      passed: false,
      correct: false,
      explanation: "e",
      solution: ["x"],
      optionFeedback: { a: "gut" },
      gaps: { g: true },
      attempts: 1,
      attemptsLeft: 0,
      stored: true,
    });
  });

  it("reads an essay verdict that waits for Lehrende", () => {
    const view = readVerdict({
      score: null,
      max_score: null,
      passed: null,
      feedback: "",
      status: "pending",
      status_label: "Wartet",
      criteria: [{ label: "K", level_label: "gut", justification: "weil" }, 7],
      stored: false,
    } as never);
    expect(view).toMatchObject({
      score: null,
      passed: null,
      status: "pending",
      statusLabel: "Wartet",
      criteria: [{ label: "K", levelLabel: "gut", justification: "weil" }],
      stored: false,
    });
  });
});

describe("readPending", () => {
  it("reads the ids a refused Weiter names", () => {
    const pending = readPending({ pending: ["a", "b"], failed: ["b"], waiting: "no" });
    expect([...pending.pending]).toEqual(["a", "b"]);
    expect([...pending.failed]).toEqual(["b"]);
    expect(pending.waiting.size).toBe(0);
  });
});

describe("formatShare", () => {
  it("writes a share as a percentage", () => {
    expect(formatShare(0.756, "de")).toMatch(/76\s?%/);
    expect(formatShare(1, "en")).toBe("100%");
  });
});
