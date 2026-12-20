import { describe, expect, it } from "vitest";
import { createI18n } from "@/i18n";
import { creditCount, formatCredits } from "./format";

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

describe("credit plurals", () => {
  it("say „1 Credit“ for one and „Credits“ otherwise, in both languages", async () => {
    const used = async (language: "de" | "en", amount: string) =>
      (await createI18n(language)).t("result.credits", {
        count: creditCount(amount),
        credits: formatCredits(amount, language),
      });
    expect(await used("de", "1.00")).toBe("1 Credit verbraucht");
    expect(await used("de", "1.50")).toBe("1,50 Credits verbraucht");
    expect(await used("de", "0")).toBe("0 Credits verbraucht");
    expect(await used("en", "1")).toBe("1 credit used");
    expect(await used("en", "2")).toBe("2 credits used");
    expect(await used("de", "viel")).toBe("viel Credits verbraucht");
  });
});
