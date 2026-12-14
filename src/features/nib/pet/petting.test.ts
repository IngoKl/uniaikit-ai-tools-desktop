import { describe, expect, it } from "vitest";
import { clock, spritesFor } from "./mood";
import { PettingDetector } from "./petting";

function stroke(detector: PettingDetector, xs: number[], step = 100, from = 0) {
  return xs.map((x, i) => detector.move(x, from + i * step));
}

describe("petting", () => {
  it("is four turns of a back-and-forth stroke in quick succession", () => {
    const detector = new PettingDetector();
    const results = stroke(detector, [0, 20, 0, 20, 0, 20]);
    expect(results).toEqual([false, false, false, false, false, true]);
  });

  it("ignores a slow stroke, a straight move and jitter", () => {
    const slow = new PettingDetector();
    expect(stroke(slow, [0, 20, 0, 20, 0, 20], 600)).not.toContain(true);
    const straight = new PettingDetector();
    expect(stroke(straight, [0, 10, 20, 30, 40, 50, 60])).not.toContain(true);
    const jitter = new PettingDetector();
    expect(stroke(jitter, [0, 3, 0, 3, 0, 3, 0, 3])).not.toContain(true);
  });
});

describe("the pet's helpers", () => {
  it("shows unknown skins as the standard Nib", () => {
    expect(spritesFor("cyber")).not.toBe(spritesFor(null));
    expect(spritesFor("winter")).toBe(spritesFor(null));
  });

  it("writes a countdown as minutes and seconds", () => {
    expect(clock(0)).toBe("00:00");
    expect(clock(65)).toBe("01:05");
    expect(clock(25 * 60)).toBe("25:00");
    expect(clock(-3)).toBe("00:00");
  });
});
