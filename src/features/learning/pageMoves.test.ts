import { describe, expect, it } from "vitest";
import { checkinStart, pulseCard, threadSwitch } from "./learning";

describe("page moves", () => {
  it("reads the conversation of a thread switch from the web's address", () => {
    expect(
      threadSwitch({
        thread_switch: { url: "/learning-assistant/?thread=hausarbeit", title: "H", carry: true },
      }),
    ).toEqual({ thread: "hausarbeit", carry: true });
    expect(
      threadSwitch({ thread_switch: { url: "https://x.example/learning-assistant/" } }),
    ).toEqual({ thread: "", carry: false });
    expect(threadSwitch({ thread_switch: { thread: "mathe" } })).toEqual({
      thread: "mathe",
      carry: false,
    });
    expect(threadSwitch({ thread_switch: "mathe" })).toBeNull();
    expect(threadSwitch(null)).toBeNull();
  });

  it("reads the kind of a started check-in", () => {
    expect(checkinStart({ checkin_start: { kind: "wellbeing", endpoint: "/x/" } })).toBe(
      "wellbeing",
    );
    expect(checkinStart({ checkin_start: { kind: "" } })).toBeNull();
    expect(checkinStart({})).toBeNull();
  });

  it("reads a pulse card and drops words without text", () => {
    expect(
      pulseCard({
        pulse: {
          question: "Wie läuft es?",
          words: [
            { key: "ok", word: "Gut", says: "Es läuft gut." },
            { key: "x" },
            { word: "Mittel" },
          ],
        },
      }),
    ).toEqual({
      question: "Wie läuft es?",
      words: [
        { key: "ok", word: "Gut", says: "Es läuft gut." },
        { key: "Mittel", word: "Mittel", says: "Mittel" },
      ],
    });
    expect(pulseCard({ pulse: { question: "", words: [{ word: "Gut" }] } })).toBeNull();
    expect(pulseCard({ pulse: { question: "Frage", words: [] } })).toBeNull();
  });
});
