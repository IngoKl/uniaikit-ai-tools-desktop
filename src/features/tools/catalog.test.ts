// @vitest-environment node
import { describe, expect, it } from "vitest";
import { tools } from "@/mocks/fixtures";
import { filterTools } from "./catalog";

const ids = (list: { id: string }[]) => list.map((t) => t.id);

describe("filterTools", () => {
  it("returns everything without a filter", () => {
    expect(filterTools(tools, { query: "", category: null })).toHaveLength(tools.length);
  });

  it("matches parts of words, ignoring case and accents", () => {
    expect(ids(filterTools(tools, { query: "zusam", category: null }))).toEqual(["summary-v1"]);
    expect(ids(filterTools(tools, { query: "KORREKTUR", category: null }))).toEqual([
      "proofread-v1",
    ]);
  });

  it("searches tags and descriptions", () => {
    expect(ids(filterTools(tools, { query: "barrierefreiheit", category: null }))).toEqual([
      "alt-text-v1",
    ]);
  });

  it("requires every word to match", () => {
    expect(filterTools(tools, { query: "quiz bild", category: null })).toEqual([]);
  });

  it("filters by category", () => {
    expect(ids(filterTools(tools, { query: "", category: "text" }))).toEqual([
      "summary-v1",
      "proofread-v1",
    ]);
  });
});
