import { describe, expect, it } from "vitest";
import { createI18n } from "@/i18n";

describe("createI18n", () => {
  it("marks the window with the language of its texts", async () => {
    const i18n = await createI18n("en");
    expect(document.documentElement.lang).toBe("en");

    await i18n.changeLanguage("de");
    expect(document.documentElement.lang).toBe("de");
  });
});
