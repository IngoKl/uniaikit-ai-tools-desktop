import { describe, expect, it } from "vitest";
import type { MeetingRecording } from "@/platform/meetings";
import { excerpt, searchRecording, searchWords } from "./search";

const recording: MeetingRecording = {
  id: "rec-1",
  title: "Jour fixe Lehre",
  createdAtMs: Date.UTC(2026, 11, 16, 9, 30),
  durationSeconds: 60,
  bytes: 0,
  sources: { microphone: true, system: false },
  state: "saved",
  transcript: { status: "done", partsDone: 1, partsTotal: 1, chars: 40, edited: false },
  analyses: [],
  share: { shared: false, platformId: null, revision: null },
};

describe("Meeting search", () => {
  it("finds a word in the transcript and quotes it", () => {
    const words = searchWords("BUDGET");
    expect(searchRecording(recording, "Wir planen das Budget.", words, "de")).toEqual({
      in: "transcript",
      excerpt: "Wir planen das Budget.",
    });
  });

  it("prefers the title when it holds the words", () => {
    expect(searchRecording(recording, "Lehre und Budget", searchWords("jour"), "de")).toEqual({
      in: "title",
      excerpt: "Jour fixe Lehre",
    });
  });

  it("needs every word, but not in one place", () => {
    expect(searchRecording(recording, "Das Budget.", searchWords("lehre budget"), "de")).not.toBe(
      null,
    );
    expect(searchRecording(recording, "Das Budget.", searchWords("budget mensa"), "de")).toBe(null);
  });

  it("matches an umlaut however it was typed", () => {
    expect(searchRecording(recording, "Im Hörsaal", searchWords("Ho\u0308rsaal"), "de")).not.toBe(
      null,
    );
  });

  it("matches nothing without words or without a transcript", () => {
    expect(searchRecording(recording, "Budget", searchWords("  "), "de")).toBe(null);
    expect(searchRecording(recording, null, searchWords("budget"), "de")).toBe(null);
  });

  it("cuts a long text around the word, at word ends", () => {
    const text = `${Array.from({ length: 100 }, (_, i) => `wort${i}`).join(" ")} Ziel ${"x ".repeat(50)}`;
    const piece = excerpt(text, ["ziel"], 60);
    expect(piece).toContain("Ziel");
    expect(piece.startsWith("…") && piece.endsWith("…")).toBe(true);
    expect(piece.length).toBeLessThanOrEqual(62);
    expect(piece.slice(1).split(" ")[0]).toMatch(/^wort\d+$/);
  });

  it("keeps the start when the word is there, and joins lines", () => {
    expect(excerpt(`Ziel ${"y ".repeat(100)}`, ["ziel"], 40).startsWith("Ziel")).toBe(true);
    expect(excerpt("eins\n\nzwei", ["zwei"])).toBe("eins zwei");
  });
});
