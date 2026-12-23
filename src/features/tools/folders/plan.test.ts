import { describe, expect, it } from "vitest";
import type { Tool } from "@/api/types";
import { renameTool } from "@/mocks/fixtures";
import { filesPerRun, formatSize, planBatch } from "./plan";

const file = (name: string, size = 100) => ({ path: name, name, size });

describe("planBatch", () => {
  it("keeps a batch within the limits as one part", () => {
    const plan = planBatch([file("a.pdf"), file("b.pdf")], { maxFilesPerRun: 3 });
    expect(plan.parts).toHaveLength(1);
    expect(plan.count).toBe(2);
    expect(plan.bytes).toBe(200);
    expect(plan.tooLarge).toEqual([]);
  });

  it("splits a batch over the per-run count into parts, in order", () => {
    const files = Array.from({ length: 7 }, (_, i) => file(`${i}.pdf`));
    const plan = planBatch(files, { maxFilesPerRun: 3 });
    expect(plan.parts.map((part) => part.map((f) => f.name))).toEqual([
      ["0.pdf", "1.pdf", "2.pdf"],
      ["3.pdf", "4.pdf", "5.pdf"],
      ["6.pdf"],
    ]);
  });

  it("leaves a file over the size limit out by name and never splits it", () => {
    const plan = planBatch([file("big.pdf", 30), file("ok.pdf", 10)], {
      maxFilesPerRun: 5,
      maxFileBytes: 20,
    });
    expect(plan.tooLarge.map((f) => f.name)).toEqual(["big.pdf"]);
    expect(plan.parts).toEqual([[file("ok.pdf", 10)]]);
    expect(plan.bytes).toBe(10);
  });

  it("starts a new part before the files of one run pass the size limit", () => {
    const MIB = 1024 * 1024;
    const twelve = Array.from({ length: 12 }, (_, i) => file(`${i}.pdf`, 4 * MIB));
    const plan = planBatch(twelve, { maxFilesPerRun: 20, maxPartBytes: 29 * MIB });
    expect(plan.parts.map((part) => part.length)).toEqual([7, 5]);
    expect(plan.splitBySize).toBe(true);
    // Without the limit (an older platform) only the count splits.
    const byCount = planBatch(twelve, { maxFilesPerRun: 6 });
    expect(byCount.parts.map((part) => part.length)).toEqual([6, 6]);
    expect(byCount.splitBySize).toBe(false);
  });

  it("leaves out a file that no part could hold", () => {
    const plan = planBatch([file("a.pdf", 5), file("b.pdf", 11), file("c.pdf", 5)], {
      maxFilesPerRun: 5,
      maxFileBytes: 20,
      maxPartBytes: 10,
    });
    expect(plan.tooLarge.map((f) => f.name)).toEqual(["b.pdf"]);
    expect(plan.parts.map((part) => part.map((f) => f.name))).toEqual([["a.pdf", "c.pdf"]]);
  });

  it("has no parts for nothing to send", () => {
    expect(planBatch([], { maxFilesPerRun: 3 }).parts).toEqual([]);
    expect(planBatch([file("a.pdf", 99)], { maxFilesPerRun: 3, maxFileBytes: 1 }).parts).toEqual(
      [],
    );
  });
});

describe("filesPerRun", () => {
  const tool: Tool = renameTool;
  it("is the lower of the tool's and the platform's count", () => {
    expect(filesPerRun(tool, 5)).toBe(3);
    expect(filesPerRun(tool, 2)).toBe(2);
    expect(filesPerRun(tool, undefined)).toBe(3);
  });
});

describe("formatSize", () => {
  it("picks a unit that reads well", () => {
    expect(formatSize(12, "en")).toMatch(/12\s?byte/i);
    expect(formatSize(2048, "en")).toMatch(/2\s?kB|2\s?KB/);
    expect(formatSize(5 * 1024 * 1024, "en")).toMatch(/5\s?MB/);
  });
});
