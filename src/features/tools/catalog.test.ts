// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { Tool } from "@/api/types";
import { activities, categories, tools } from "@/mocks/fixtures";
import { filterTools, sectionTools, toolGroup } from "./catalog";

const ids = (list: { id: string }[]) => list.map((t) => t.id);
const everything = { query: "", group: null, groupBy: "activity" } as const;

describe("filterTools", () => {
  it("returns everything without a filter", () => {
    expect(filterTools(tools, everything)).toHaveLength(tools.length);
  });

  it("matches parts of words, ignoring case and accents", () => {
    expect(ids(filterTools(tools, { ...everything, query: "zusam" }))).toEqual(["summary-v1"]);
    expect(ids(filterTools(tools, { ...everything, query: "KORREKTUR" }))).toEqual([
      "proofread-v1",
    ]);
    expect(ids(filterTools(tools, { ...everything, query: "prufungen" }))).toEqual(["quiz-v1"]);
  });

  it("searches tags and descriptions", () => {
    expect(ids(filterTools(tools, { ...everything, query: "barrierefreiheit" }))).toEqual([
      "alt-text-v1",
    ]);
  });

  it("requires every word to match", () => {
    expect(filterTools(tools, { ...everything, query: "quiz bild" })).toEqual([]);
  });

  it("filters by activity", () => {
    expect(ids(filterTools(tools, { ...everything, group: "schreiben" }))).toEqual([
      "proofread-v1",
      "alt-text-v1",
    ]);
  });

  it("filters by technical type on a platform without activities", () => {
    expect(ids(filterTools(tools, { query: "", group: "vision", groupBy: "category" }))).toEqual([
      "alt-text-v1",
    ]);
  });
});

describe("toolGroup", () => {
  it("is null for a tool in no activity, and for one from a platform that sends none", () => {
    const own: Tool = { ...(tools[0] as Tool), activity: null };
    const { activity: _activity, ...older } = tools[0] as Tool;

    expect(toolGroup(own, "activity")).toBeNull();
    expect(toolGroup(older, "activity")).toBeNull();
    expect(toolGroup(older, "category")).toBe("tools");
  });
});

describe("sectionTools", () => {
  it("follows the chips' order and keeps the server's order inside a section", () => {
    const sections = sectionTools(tools, activities, "activity");

    expect(sections.map((section) => section.chip?.id)).toEqual([
      "lehren",
      "auswerten",
      "schreiben",
    ]);
    expect(ids(sections[2]?.tools ?? [])).toEqual(["proofread-v1", "alt-text-v1"]);
  });

  it("puts tools of no chip last and leaves out empty sections", () => {
    const own: Tool = { ...(tools[1] as Tool), id: "own-1", activity: null };
    const unknown: Tool = { ...(tools[1] as Tool), id: "own-2", activity: "verworfen" };

    const sections = sectionTools([own, tools[3] as Tool, unknown], activities, "activity");

    expect(sections.map((section) => section.chip?.id ?? null)).toEqual(["lehren", null]);
    expect(ids(sections[1]?.tools ?? [])).toEqual(["own-1", "own-2"]);
  });

  it("sections by technical type on a platform without activities", () => {
    const sections = sectionTools(tools, categories, "category");

    expect(sections.map((section) => section.chip?.id)).toEqual(["tools", "vision"]);
  });
});
