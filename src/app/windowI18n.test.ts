import { afterEach, describe, expect, it, vi } from "vitest";
import { createWindowI18n } from "./windowI18n";

const told = vi.hoisted(() => ({ listeners: new Map<string, (lang: string) => void>() }));
vi.mock("@/platform/windowLanguage", async (original) => ({
  ...(await original<typeof import("@/platform/windowLanguage")>()),
  onWindowLanguage: (label: string, listener: (lang: string) => void) => {
    told.listeners.set(label, listener);
    return () => {};
  },
}));

afterEach(() => window.history.replaceState(null, "", "/"));

describe("a small window's language", () => {
  it("is the one the core opened it with, whatever the system speaks", async () => {
    vi.spyOn(navigator, "language", "get").mockReturnValue("de-DE");
    window.history.replaceState(null, "", "/mini-timer.html?lang=en");
    const i18n = await createWindowI18n("learning-timer");
    expect(i18n.t("learningTimer.title")).toBe("Study Session");
  });

  it("follows the account while the window is open, and ignores an unknown one", async () => {
    window.history.replaceState(null, "", "/nib-pet.html?lang=xx");
    const i18n = await createWindowI18n("nib-pet");
    expect(i18n.language).toBe("de");
    told.listeners.get("nib-pet")?.("en");
    await vi.waitFor(() => expect(i18n.language).toBe("en"));
    told.listeners.get("nib-pet")?.("fr");
    expect(i18n.language).toBe("en");
  });
});
