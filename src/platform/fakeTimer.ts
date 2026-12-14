/**
 * The Lerneinheit timer in a plain browser (mock dev build, tests). Mirrors
 * the core's rules (`src-tauri/src/timer.rs`): 5–240 minutes, one timer,
 * `running | paused | done`, stopping within the first minute clears it,
 * stopping a `done` one discards it, remaining seconds rounded up. Ticks
 * come from `setTimeout` (or the injected `schedule`), so tests drive them by hand.
 * Kept in the given storage so a reload of the dev build keeps it.
 */
import type {
  BridgeError,
  LearningTimer,
  LearningTimerTick,
  StartTimer,
  TimerBridge,
} from "./bridge";

export const TIMER_MINUTES_MIN = 5;
export const TIMER_MINUTES_MAX = 240;
const LABEL_MAX_CHARS = 80;
const PROJECT_MAX_CHARS = 64;
const MIN_WORKED_SECONDS = 60;
const STORAGE_KEY = "uniaikit.mock.timer";

interface Kept {
  label: string;
  project?: string;
  totalSeconds: number;
  state: LearningTimer["state"];
  startedAtMs: number;
  /** Remaining at the anchor. */
  remainingMs: number;
  anchorMs: number;
  workedSeconds: number;
}

export interface FakeTimerOptions {
  /** Defaults to `Date.now`. */
  now?: () => number;
  /** Where it is kept between reloads; none keeps it in memory only. */
  storage?: Storage;
  /** Runs `callback` after `ms`, answers the cancel; defaults to `setTimeout`. */
  schedule?: (callback: () => void, ms: number) => () => void;
}

function scheduleTimeout(callback: () => void, ms: number): () => void {
  const handle = setTimeout(callback, ms);
  return () => clearTimeout(handle);
}

function bridgeError(code: string, message: string): BridgeError {
  return { code, message };
}

function cleanLabel(raw: string): string {
  return Array.from(raw.split(/\s+/).filter(Boolean).join(" ")).slice(0, LABEL_MAX_CHARS).join("");
}

export function createFakeTimer(options: FakeTimerOptions = {}): TimerBridge {
  const now = options.now ?? (() => Date.now());
  const storage = options.storage;
  const changeListeners = new Set<(timer: LearningTimer | null) => void>();
  const tickListeners = new Set<(tick: LearningTimerTick) => void>();
  const later = options.schedule ?? scheduleTimeout;
  let cancel: (() => void) | undefined;

  const load = (): Kept | null => {
    const raw = storage?.getItem(STORAGE_KEY);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as Kept;
    } catch {
      return null;
    }
  };
  let kept: Kept | null = load();

  const remainingMs = (timer: Kept) =>
    timer.state === "running"
      ? Math.max(0, timer.remainingMs - Math.max(0, now() - timer.anchorMs))
      : timer.remainingMs;

  const snapshot = (): LearningTimer | null => {
    if (kept === null) return null;
    const remainingSeconds = Math.ceil(remainingMs(kept) / 1000);
    return {
      label: kept.label,
      ...(kept.project !== undefined && { project: kept.project }),
      totalMinutes: kept.totalSeconds / 60,
      remainingSeconds,
      workedSeconds:
        kept.state === "done" ? kept.workedSeconds : kept.totalSeconds - remainingSeconds,
      state: kept.state,
      startedAtMs: kept.startedAtMs,
    };
  };

  const save = () => {
    if (!storage) return;
    if (kept === null) storage.removeItem(STORAGE_KEY);
    else storage.setItem(STORAGE_KEY, JSON.stringify(kept));
  };

  const reanchor = (timer: Kept) => {
    timer.remainingMs = remainingMs(timer);
    timer.anchorMs = now();
  };

  const finishIfDue = (): boolean => {
    if (kept?.state !== "running" || remainingMs(kept) > 0) return false;
    kept = {
      ...kept,
      state: "done",
      remainingMs: 0,
      anchorMs: now(),
      workedSeconds: kept.totalSeconds,
    };
    return true;
  };

  const announce = () => {
    save();
    const current = snapshot();
    for (const listener of changeListeners) listener(current);
    schedule();
  };

  const tick = () => {
    cancel = undefined;
    if (kept?.state !== "running") return;
    if (finishIfDue()) {
      for (const listener of tickListeners) listener({ remainingSeconds: 0, state: "done" });
      announce();
      return;
    }
    const remainingSeconds = Math.ceil(remainingMs(kept) / 1000);
    for (const listener of tickListeners) listener({ remainingSeconds, state: "running" });
    schedule();
  };

  function schedule() {
    cancel?.();
    cancel = undefined;
    if (kept?.state !== "running") return;
    const intoSecond = remainingMs(kept) % 1000;
    cancel = later(tick, (intoSecond === 0 ? 1000 : intoSecond) + 15);
  }

  // A kept running timer continues, or is done if its end passed.
  if (finishIfDue()) save();
  schedule();

  const change = (apply: () => void) => {
    const before = JSON.stringify(kept);
    apply();
    if (JSON.stringify(kept) !== before) announce();
    return Promise.resolve(snapshot());
  };

  return {
    state: async () => {
      if (finishIfDue()) announce();
      return snapshot();
    },
    start: async ({ label, minutes, project }: StartTimer) => {
      if (
        !Number.isInteger(minutes) ||
        minutes < TIMER_MINUTES_MIN ||
        minutes > TIMER_MINUTES_MAX
      ) {
        throw bridgeError(
          "invalid_argument",
          `minutes must be between ${TIMER_MINUTES_MIN} and ${TIMER_MINUTES_MAX}`,
        );
      }
      const slug = project?.trim();
      if (slug !== undefined && slug.length > PROJECT_MAX_CHARS) {
        throw bridgeError("invalid_argument", "not a project slug");
      }
      const at = now();
      kept = {
        label: cleanLabel(label),
        ...(slug && { project: slug }),
        totalSeconds: minutes * 60,
        state: "running",
        startedAtMs: at,
        remainingMs: minutes * 60_000,
        anchorMs: at,
        workedSeconds: 0,
      };
      announce();
      return snapshot();
    },
    pause: () =>
      change(() => {
        if (finishIfDue() || kept?.state !== "running") return;
        reanchor(kept);
        kept = { ...kept, state: "paused" };
      }),
    resume: () =>
      change(() => {
        if (kept?.state !== "paused") return;
        reanchor(kept);
        kept = { ...kept, state: "running" };
      }),
    stop: () =>
      change(() => {
        finishIfDue();
        if (kept === null) return;
        const worked = kept.totalSeconds - Math.ceil(remainingMs(kept) / 1000);
        if (kept.state === "done" || worked < MIN_WORKED_SECONDS) {
          kept = null;
          return;
        }
        kept = { ...kept, state: "done", remainingMs: 0, anchorMs: now(), workedSeconds: worked };
      }),
    onChange: (listener) => {
      changeListeners.add(listener);
      return () => changeListeners.delete(listener);
    },
    onTick: (listener) => {
      tickListeners.add(listener);
      return () => tickListeners.delete(listener);
    },
  };
}
