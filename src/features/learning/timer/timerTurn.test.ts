import { describe, expect, it, vi } from "vitest";
import type { LearningTimer, TimerBridge } from "@/platform/bridge";
import { createFakeTimer } from "@/platform/fakeTimer";
import {
  applyPageMoves,
  formatClock,
  sessionLogEntry,
  sessionLogKey,
  timerForTurn,
} from "./timerTurn";

const T0 = Date.UTC(2026, 11, 13, 9, 30);

function timer(overrides: Partial<LearningTimer> = {}): LearningTimer {
  return {
    label: "Kapitel 3",
    totalMinutes: 25,
    remainingSeconds: 1394,
    workedSeconds: 106,
    state: "running",
    startedAtMs: T0,
    ...overrides,
  };
}

describe("formatClock", () => {
  it("shows minutes and seconds, hours from an hour on", () => {
    expect(formatClock(23 * 60 + 14)).toBe("23:14");
    expect(formatClock(65)).toBe("01:05");
    expect(formatClock(0)).toBe("00:00");
    expect(formatClock(4 * 3600)).toBe("4:00:00");
    expect(formatClock(-3)).toBe("00:00");
  });
});

describe("timerForTurn", () => {
  it("sends the platform's field names", () => {
    expect(timerForTurn(timer({ state: "paused" }))).toEqual({
      label: "Kapitel 3",
      total_minutes: 25,
      remaining_seconds: 1394,
      state: "paused",
    });
  });

  it("leaves the field out without a timer", () => {
    expect(timerForTurn(null)).toBeUndefined();
  });
});

describe("sessionLogEntry", () => {
  it("logs the minutes worked, the start and the trimmed note", () => {
    const entry = sessionLogEntry(
      timer({ state: "done", workedSeconds: 12 * 60 + 40 }),
      "  Kettenregel verstanden \n",
      true,
    );
    expect(entry).toEqual({
      minutes: 13,
      label: "Kapitel 3",
      note: "Kettenregel verstanden",
      started_at: "2026-12-13T09:30:00.000Z",
      journal: true,
    });
  });
});

describe("sessionLogKey", () => {
  it("is one UUID per Lerneinheit, whatever its key points", () => {
    const done = timer({ state: "done" });
    const key = sessionLogKey(sessionLogEntry(done, "", false));
    expect(key).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(sessionLogKey(sessionLogEntry(done, "Kettenregel", true))).toBe(key);
    const next = timer({ state: "done", startedAtMs: T0 + 60_000 });
    expect(sessionLogKey(sessionLogEntry(next, "", false))).not.toBe(key);
  });
});

describe("applyPageMoves", () => {
  function bridge() {
    const fake = createFakeTimer({ now: () => T0 });
    return {
      ...fake,
      start: vi.fn(fake.start),
      stop: vi.fn(fake.stop),
    } satisfies TimerBridge;
  }

  it("starts the timer for timer.start", async () => {
    const timers = bridge();
    const after = await applyPageMoves(
      { timer: { action: "start", minutes: 30, label: "Lesen" } },
      timers,
    );
    expect(timers.start).toHaveBeenCalledWith({ minutes: 30, label: "Lesen" });
    expect(after).toMatchObject({ state: "running", totalMinutes: 30, label: "Lesen" });
  });

  it("ends the timer for timer.stop", async () => {
    const timers = bridge();
    await timers.start({ minutes: 30, label: "" });
    await applyPageMoves({ timer: { action: "stop" } }, timers);
    expect(timers.stop).toHaveBeenCalledOnce();
  });

  it("ignores other moves, odd shapes and minutes the core refuses", async () => {
    const timers = bridge();
    expect(await applyPageMoves({ thread_switch: { thread: "mathe" } }, timers)).toBeUndefined();
    expect(await applyPageMoves(null, timers)).toBeUndefined();
    expect(await applyPageMoves({ timer: { action: "start" } }, timers)).toBeUndefined();
    expect(await applyPageMoves({ timer: { action: "pause" } }, timers)).toBeUndefined();
    expect(
      await applyPageMoves({ timer: { action: "start", minutes: 600 } }, timers),
    ).toBeUndefined();
    expect(timers.stop).not.toHaveBeenCalled();
    expect(await timers.state()).toBeNull();
  });
});
