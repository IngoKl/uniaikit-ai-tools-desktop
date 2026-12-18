/** The stand-in follows the core's rules (`src-tauri/src/timer.rs`, same cases). */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LearningTimer, LearningTimerTick } from "./bridge";
import { createFakeTimer } from "./fakeTimer";

const MIN = 60_000;

describe("createFakeTimer", () => {
  let now = 1_800_000_000_000;
  const clock = () => now;
  const advance = (ms: number) => {
    now += ms;
    vi.advanceTimersByTime(ms);
  };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("validates minutes like the core", async () => {
    const timer = createFakeTimer({ now: clock });
    for (const minutes of [0, 4, 241, 12.5]) {
      await expect(timer.start({ label: "", minutes })).rejects.toMatchObject({
        code: "invalid_argument",
      });
    }
    await expect(timer.start({ label: "", minutes: 5 })).resolves.toMatchObject({
      remainingSeconds: 300,
    });
  });

  it("pauses without counting, then reaches done once with a tick and a change", async () => {
    const timer = createFakeTimer({ now: clock });
    const changes: (LearningTimer | null)[] = [];
    const ticks: LearningTimerTick[] = [];
    timer.onChange((t) => changes.push(t));
    timer.onTick((t) => ticks.push(t));
    await timer.start({ label: "  Kapitel \n 3 ", minutes: 5 });
    advance(2 * MIN);
    expect(ticks.at(-1)).toEqual({ remainingSeconds: 180, state: "running" });
    const paused = await timer.pause();
    expect(paused).toMatchObject({ state: "paused", remainingSeconds: 180, label: "Kapitel 3" });
    advance(30 * MIN);
    expect((await timer.state())?.remainingSeconds).toBe(180);
    await timer.resume();
    advance(3 * MIN);
    expect(ticks.at(-1)).toEqual({ remainingSeconds: 0, state: "done" });
    expect(changes.map((c) => c?.state ?? null)).toEqual(["running", "paused", "running", "done"]);
    expect(changes.at(-1)).toMatchObject({ workedSeconds: 300, remainingSeconds: 0 });
  });

  it("clears when stopped within the first minute; a done one is discarded", async () => {
    const timer = createFakeTimer({ now: clock });
    await timer.start({ label: "", minutes: 25 });
    advance(59_000);
    expect(await timer.stop()).toBeNull();

    await timer.start({ label: "", minutes: 25 });
    advance(12 * MIN + 400);
    expect(await timer.stop()).toMatchObject({ state: "done", workedSeconds: 12 * 60 });
    expect(await timer.stop()).toBeNull();
  });

  it("is kept across reloads; an end that passed meanwhile is done", async () => {
    const storage = window.sessionStorage;
    storage.clear();
    const first = createFakeTimer({ now: clock, storage });
    await first.start({ label: "Lesen", minutes: 25 });
    now += 10 * MIN;
    const reloaded = createFakeTimer({ now: clock, storage });
    expect(await reloaded.state()).toMatchObject({ state: "running", remainingSeconds: 15 * 60 });
    now += 60 * MIN;
    const later = createFakeTimer({ now: clock, storage });
    expect(await later.state()).toMatchObject({ state: "done", workedSeconds: 25 * 60 });
    storage.clear();
  });
});
