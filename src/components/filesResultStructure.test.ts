import { describe, expect, it } from "vitest";

/** The sources of the result UI, as text. */
const sources = import.meta.glob<string>(
  [
    "./FilesResult.tsx",
    "./PictureResult.tsx",
    "./ResultActions.tsx",
    "./SaveResult.tsx",
    "./RunResultView.tsx",
  ],
  { query: "?raw", import: "default", eager: true },
);

describe("the result UI", () => {
  it("has components to check", () => {
    expect(Object.keys(sources)).toContain("./FilesResult.tsx");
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
});
