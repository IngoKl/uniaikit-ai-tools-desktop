import { describe, expect, it } from "vitest";
import { formatShortDate } from "./dates";

describe("formatShortDate", () => {
  const now = new Date(2026, 11, 6, 18, 0);

  it("shows the time for today", () => {
    expect(formatShortDate(new Date(2026, 11, 6, 9, 5).toISOString(), "de", now)).toBe("09:05");
  });

  it("leaves out the year within this year", () => {
    expect(formatShortDate(new Date(2026, 11, 5, 9, 5).toISOString(), "de", now)).toBe("5. Dez.");
  });

  it("adds the year for earlier years", () => {
    expect(formatShortDate(new Date(2025, 2, 1).toISOString(), "de", now)).toBe("1. März 2025");
  });

  it("passes through what is not a date", () => {
    expect(formatShortDate("bald", "de", now)).toBe("bald");
  });
});
