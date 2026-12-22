import { describe, expect, it } from "vitest";

/** The sources of the pages that offer navigation next to their content, as text. */
const sources = import.meta.glob<string>(["./StartView.tsx"], {
  query: "?raw",
  import: "default",
  eager: true,
});

describe("the Start page", () => {
  it("has components to check", () => {
    expect(Object.keys(sources)).toContain("./StartView.tsx");
  });

  it.each(Object.entries(sources))("%s has no bare link outside a card", (_name, source) => {
    expect(source).not.toMatch(/<a[\s>]/);
    expect(source).not.toMatch(/\bhref\s*=/);
    expect(source).not.toMatch(/from "@fluentui\/react-components"[^;]*\bLink\b/);
    // Every router link is a whole card (className={styles.card}); "show all" is a Button.
    const links = source.match(/<Link\b[^>]*>/g) ?? [];
    for (const link of links) expect(link).toMatch(/styles\.card/);
  });

  it("offers the three show-all entries as buttons", () => {
    const source = Object.values(sources)[0] ?? "";
    expect(source).toMatch(/<Button\b[\s\S]*navigate\(\{ to: more\.to \}\)/);
  });
});
