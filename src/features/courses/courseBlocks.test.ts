import { describe, expect, it } from "vitest";
import type {
  CourseAnswer,
  CourseBlock,
  CourseQuizData,
  CourseQuizGap,
  CourseQuizOption,
} from "@/api/types";
import {
  assetIdFromUrl,
  calloutTone,
  clozeParts,
  formatShare,
  hasAnswer,
  isBlockKind,
  parseQuiz,
  readPending,
  readVerdict,
  storedQuizAnswer,
  wordCount,
} from "./courseBlocks";

const OPTIONS: CourseQuizOption[] = [
  { id: "a", text: "A" },
  { id: "b", text: "B" },
];

/** The fields every quiz carries, typed against the contract. */
const COMMON = { prompt: "Frage", points: 1, shuffle: false, max_attempts: 0 };

const single: CourseQuizData = { ...COMMON, subtype: "single", options: OPTIONS };
const multiple: CourseQuizData = { ...COMMON, subtype: "multiple", options: OPTIONS };
const trueFalse: CourseQuizData = { ...COMMON, subtype: "true_false" };
const textEntry: CourseQuizData = { ...COMMON, subtype: "text_entry" };
const ordering: CourseQuizData = { ...COMMON, subtype: "ordering", items: OPTIONS };
const GAPS: CourseQuizGap[] = [{ id: "g-1", options: [] }];
const cloze: CourseQuizData = { ...COMMON, subtype: "cloze", text: "Ein {{g-1}}.", gaps: GAPS };

function must<T>(value: T | null): T {
  if (value === null) throw new Error("model");
  return value;
}

/** A block of any kind, as the contract's open fallback holds it. */
function block(kind: string, data: Record<string, unknown>): CourseBlock {
  return {
    id: "b",
    kind,
    label: "",
    data,
    media_url: null,
    required: false,
    must_pass: false,
    supported: true,
    policy: null,
    notice: null,
    state: null,
  };
}

describe("isBlockKind", () => {
  it("narrows a block to its kind's data", () => {
    const text = block("text", { markdown: "Hallo" });
    if (!isBlockKind(text, "text")) throw new Error("kind");
    // `markdown` is typed on `CourseTextData`; no cast is needed to read it.
    expect(text.data.markdown).toBe("Hallo");

    const video = block("video", { captions: [], caption_tracks: [] });
    if (!isBlockKind(video, "video")) throw new Error("kind");
    expect(video.data.caption_tracks).toEqual([]);

    const cards = block("flashcards", { deck_key: "d" });
    if (!isBlockKind(cards, "flashcards")) throw new Error("kind");
    expect(cards.data.deck_key).toBe("d");
  });

  it("holds a kind the contract does not describe as the fallback", () => {
    const interview = block("interview", {});
    for (const kind of [
      "text",
      "image",
      "video",
      "callout",
      "quiz",
      "choice",
      "essay",
      "flashcards",
    ] as const) {
      expect(isBlockKind(interview, kind)).toBe(false);
    }
    // A later platform's kind is no different.
    expect(isBlockKind(block("whiteboard", { x: 1 }), "text")).toBe(false);
  });
});

describe("parseQuiz", () => {
  it("narrows each subtype the contract describes", () => {
    expect(parseQuiz({ ...single, max_attempts: 2 })).toEqual({
      subtype: "single",
      prompt: "Frage",
      options: OPTIONS,
      maxAttempts: 2,
    });
    expect(parseQuiz(multiple)).toMatchObject({ subtype: "multiple", options: OPTIONS });
    expect(parseQuiz(trueFalse)).toMatchObject({ subtype: "true_false" });
    expect(parseQuiz(textEntry)).toMatchObject({ subtype: "text_entry" });
    expect(parseQuiz(ordering)).toMatchObject({ subtype: "ordering", items: OPTIONS });
    expect(parseQuiz(cloze)).toMatchObject({ subtype: "cloze", maxAttempts: 0 });
  });

  it("falls back for a subtype the contract does not describe", () => {
    const hotspot: CourseQuizData = { ...COMMON, subtype: "hotspot" };
    expect(parseQuiz(hotspot)).toBeNull();
  });

  it("falls back for a question that cannot be answered", () => {
    expect(parseQuiz({ ...single, options: [] })).toBeNull();
    expect(parseQuiz({ ...ordering, items: [] } as CourseQuizData)).toBeNull();
    expect(parseQuiz({ ...cloze, text: "no gap", gaps: [] } as CourseQuizData)).toBeNull();
  });
});

describe("clozeParts", () => {
  it("cuts the text at its gaps and numbers them", () => {
    const parts = clozeParts("Ein {{a-1}} und {{b_2}}.", [
      { id: "a-1", options: ["x", "y"] },
      { id: "b_2", options: [] },
    ]);
    expect(parts).toEqual([
      { kind: "text", text: "Ein " },
      { kind: "gap", id: "a-1", options: ["x", "y"], number: 1 },
      { kind: "text", text: " und " },
      { kind: "gap", id: "b_2", options: [], number: 2 },
      { kind: "text", text: "." },
    ]);
  });

  it("leaves a gap the payload does not list without choices", () => {
    expect(clozeParts("{{x}}", [])).toEqual([{ kind: "gap", id: "x", options: [], number: 1 }]);
  });

  it("leaves a text without gaps whole", () => {
    expect(clozeParts("nichts", [])).toEqual([{ kind: "text", text: "nichts" }]);
  });
});

describe("hasAnswer", () => {
  it("asks only that something was answered; the server grades", () => {
    const model = {
      single: must(parseQuiz(single)),
      multiple: must(parseQuiz(multiple)),
      trueFalse: must(parseQuiz(trueFalse)),
      text: must(parseQuiz(textEntry)),
    };
    expect(hasAnswer(model.single, undefined)).toBe(false);
    expect(hasAnswer(model.single, "a")).toBe(true);
    expect(hasAnswer(model.multiple, [])).toBe(false);
    expect(hasAnswer(model.multiple, ["a"])).toBe(true);
    expect(hasAnswer(model.trueFalse, false)).toBe(true);
    expect(hasAnswer(model.trueFalse, undefined)).toBe(false);
    expect(hasAnswer(model.text, "  ")).toBe(false);
    expect(hasAnswer(model.text, "x")).toBe(true);
  });

  it("wants every entry of an ordering and one filled gap", () => {
    const order = must(parseQuiz(ordering));
    const gaps = must(parseQuiz(cloze));
    expect(hasAnswer(order, ["a"])).toBe(false);
    expect(hasAnswer(order, ["b", "a"])).toBe(true);
    expect(hasAnswer(gaps, {})).toBe(false);
    expect(hasAnswer(gaps, { "g-1": " " })).toBe(false);
    expect(hasAnswer(gaps, { "g-1": "x" })).toBe(true);
  });
});

describe("storedQuizAnswer", () => {
  it("takes the stored answer only in the shape the subtype sends", () => {
    const one = must(parseQuiz(single));
    const many = must(parseQuiz(multiple));
    const gaps = must(parseQuiz(cloze));
    const stored = (answer: CourseAnswer | null) => answer;
    expect(storedQuizAnswer(one, stored("a"))).toBe("a");
    expect(storedQuizAnswer(one, stored(["a"]))).toBeUndefined();
    expect(storedQuizAnswer(one, null)).toBeUndefined();
    expect(storedQuizAnswer(many, stored(["a"]))).toEqual(["a"]);
    expect(storedQuizAnswer(many, stored("a"))).toBeUndefined();
    expect(storedQuizAnswer(must(parseQuiz(trueFalse)), stored(true))).toBe(true);
    expect(storedQuizAnswer(gaps, stored({ "g-1": "x" }))).toEqual({ "g-1": "x" });
    expect(storedQuizAnswer(gaps, stored("x"))).toBeUndefined();
  });

  it("takes no answer that names what the quiz does not have", () => {
    expect(storedQuizAnswer(must(parseQuiz(single)), "gone")).toBeUndefined();
    expect(storedQuizAnswer(must(parseQuiz(multiple)), ["a", "gone"])).toBeUndefined();
    expect(storedQuizAnswer(must(parseQuiz(cloze)), { "g-9": "x" })).toBeUndefined();
    const order = must(parseQuiz(ordering));
    expect(storedQuizAnswer(order, ["b", "a"])).toEqual(["b", "a"]);
    // An order without every item could never be completed.
    expect(storedQuizAnswer(order, ["b"])).toBeUndefined();
    expect(storedQuizAnswer(order, ["b", "gone"])).toBeUndefined();
  });
});

describe("calloutTone", () => {
  it("reads the tones it knows and takes any other as info", () => {
    expect(calloutTone("warning")).toBe("warning");
    expect(calloutTone("tip")).toBe("tip");
    expect(calloutTone("celebration")).toBe("info");
    expect(calloutTone(undefined)).toBe("info");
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
