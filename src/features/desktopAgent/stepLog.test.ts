import { describe, expect, it } from "vitest";
import { foldSteps, formatDuration } from "./stepLog";

describe("foldSteps", () => {
  it("folds a line repeated in a row into one row with its count", () => {
    expect(
      foldSteps([
        "Klickt auf „Neue Folie“",
        "Klickt auf „Neue Folie“",
        "Klickt auf „Neue Folie“",
        "Tippt Text (7 Zeichen)",
        "Klickt auf „Neue Folie“",
      ]),
    ).toEqual([
      { text: "Klickt auf „Neue Folie“", count: 3 },
      { text: "Tippt Text (7 Zeichen)", count: 1 },
      { text: "Klickt auf „Neue Folie“", count: 1 },
    ]);
  });

  it("keeps an empty log empty", () => {
    expect(foldSteps([])).toEqual([]);
  });
});

describe("formatDuration", () => {
  it("words seconds with one decimal in the person's language", () => {
    expect(formatDuration(19_500, "de")).toBe("19,5 s");
    expect(formatDuration(19_500, "en")).toBe("19.5 s");
    expect(formatDuration(800, "de")).toBe("0,8 s");
  });

  it("words minutes and hours without decimals", () => {
    expect(formatDuration(253_400, "de")).toBe("4 min 13 s");
    expect(formatDuration(120_000, "en")).toBe("2 min");
    expect(formatDuration(3_720_000, "de")).toBe("1 h 2 min");
    expect(formatDuration(7_200_000, "de")).toBe("2 h");
  });

  it("shows nothing odd for a missing or negative value", () => {
    expect(formatDuration(Number.NaN, "de")).toBe("0,0 s");
    expect(formatDuration(-5, "de")).toBe("0,0 s");
  });
});
