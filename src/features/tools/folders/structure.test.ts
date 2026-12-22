import { describe, expect, it } from "vitest";

/** The sources of the folder UI, as text. */
const sources = import.meta.glob<string>(["./*.tsx", "!./*.test.tsx"], {
  query: "?raw",
  import: "default",
  eager: true,
});

describe("the folder UI", () => {
  it("has components to check", () => {
    const names = Object.keys(sources);
    expect(names).toContain("./FolderPanel.tsx");
    expect(names).toContain("./FolderSummary.tsx");
  });

  it.each(Object.entries(sources))(
    "%s has no bare <a>, no href and no link component",
    (_name, source) => {
      expect(source).not.toMatch(/<a[\s>]/);
      expect(source).not.toMatch(/\bhref\s*=/);
      expect(source).not.toMatch(/<(Link|OpenLink)\b/);
      expect(source).not.toMatch(/\bas="a"/);
    },
  );

  it.each(Object.entries(sources))("%s never imports a Tauri package", (_name, source) => {
    expect(source).not.toContain("@tauri-apps");
  });
});
