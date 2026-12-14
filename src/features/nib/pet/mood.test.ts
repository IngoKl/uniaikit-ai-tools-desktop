import { describe, expect, it } from "vitest";
import { MEH_AFTER_SECONDS, moodForIdle, TIRED_AFTER_SECONDS } from "./mood";

describe("Nib's mood", () => {
  it("drifts from excited to meh to tired as the PC stays quiet", () => {
    expect(moodForIdle(0)).toBe("excited");
    expect(moodForIdle(MEH_AFTER_SECONDS - 1)).toBe("excited");
    expect(moodForIdle(MEH_AFTER_SECONDS)).toBe("meh");
    expect(moodForIdle(TIRED_AFTER_SECONDS - 1)).toBe("meh");
    expect(moodForIdle(TIRED_AFTER_SECONDS)).toBe("tired");
  });
});
