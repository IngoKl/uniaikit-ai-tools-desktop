// @vitest-environment node
import { describe, expect, it } from "vitest";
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
});
