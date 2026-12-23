// @vitest-environment node
import i18next from "i18next";
import { describe, expect, it } from "vitest";
import { resources } from "./index";
import de from "./locales/de.json";
import en from "./locales/en.json";

function keys(value: unknown, prefix = ""): string[] {
  if (typeof value !== "object" || value === null) return [prefix];
  return Object.entries(value).flatMap(([key, child]) =>
    keys(child, prefix ? `${prefix}.${key}` : key),
  );
}

function placeholders(value: unknown): Record<string, string[]> {
  const result: Record<string, string[]> = {};
  const walk = (node: unknown, path: string) => {
    if (typeof node === "string") {
      result[path] = [...node.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1] ?? "").sort();
    } else if (typeof node === "object" && node !== null) {
      for (const [key, child] of Object.entries(node)) walk(child, path ? `${path}.${key}` : key);
    }
  };
  walk(value, "");
  return result;
}

describe("locales", () => {
  it("English has exactly the German keys", () => {
    expect(keys(en).sort()).toEqual(keys(de).sort());
  });

  it("English uses the same placeholders as German", () => {
    expect(placeholders(en)).toEqual(placeholders(de));
  });

  it("German calls flashcards „Lernkarten“, as the web does", () => {
    expect(JSON.stringify(de)).not.toMatch(/karteikarte/i);
  });

  it("English says teacher, as the web does", () => {
    expect(JSON.stringify(en)).not.toMatch(/instructor/i);
  });

  it("English uses its own quotation marks", () => {
    // Escaped quotes are straight ones inside a string.
    expect(JSON.stringify(en)).not.toMatch(/„|\\"/);
  });

  it.each(["de", "en"] as const)("%s words a count of one in the singular", async (locale) => {
    const t = await i18next.createInstance().init({ resources, lng: locale });
    const one = [
      t("toolFolders.listingLimits", { count: 1, size: "5 MB" }),
      t("toolFolders.listingLimitsCount", { count: 1 }),
      t("errors.rateLimited", { count: 1 }),
      t("learningTimer.say.started", { count: 1 }),
      t("learningTimer.wrapUp.body", { count: 1 }),
      t("dictation.overlay.endsIn", { count: 1 }),
    ].join("\n");
    expect(one).not.toMatch(/Dateien|Sekunden|Minuten|files|seconds|minutes/);
    expect(one.match(/\b1 (Datei|Sekunde|Minute|file|second|minute)\b/g)).toHaveLength(6);
  });
});
