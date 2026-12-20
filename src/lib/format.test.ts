import { describe, expect, it } from "vitest";
import { formatCredits } from "./format";

describe("formatCredits", () => {
  it("drops needless decimals and follows the locale", () => {
    expect(formatCredits("120.00", "de")).toBe("120");
    expect(formatCredits("1.50", "de")).toBe("1,50");
    expect(formatCredits("1.5", "en")).toBe("1.50");
    expect(formatCredits("1234.5", "de")).toBe("1.234,50");
    expect(formatCredits("0", "de")).toBe("0");
  });

  it("shows a value that is not a number as sent", () => {
    expect(formatCredits("viel", "de")).toBe("viel");
    expect(formatCredits("", "de")).toBe("");
  });
});
