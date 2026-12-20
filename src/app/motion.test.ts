import { describe, expect, it } from "vitest";
import { MAX_STAGGER, staggerClass } from "./motion";

const classes = {
  stagger0: "s0",
  stagger1: "s1",
  stagger2: "s2",
  stagger3: "s3",
  stagger4: "s4",
  stagger5: "s5",
} as unknown as Parameters<typeof staggerClass>[0];

describe("staggerClass", () => {
  it("steps through the first six items and holds the sixth's delay after", () => {
    expect(MAX_STAGGER).toBe(6);
    expect([0, 1, 2, 3, 4, 5].map((index) => staggerClass(classes, index))).toEqual([
      "s0",
      "s1",
      "s2",
      "s3",
      "s4",
      "s5",
    ]);
    expect(staggerClass(classes, 12)).toBe("s5");
    expect(staggerClass(classes, -1)).toBe("s0");
  });
});
