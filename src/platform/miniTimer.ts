/**
 * The mini timer window's only link to the core (`src-tauri/src/mini_timer.rs`):
 * it listens to the timer's events, emitted to its window by name, and calls
 * the four timer commands its capability (`learning-timer`) grants. It cannot
 * start a timer; that stays with the main window, the tray and page moves.
 */
import { invoke, isTauri } from "@tauri-apps/api/core";
import type { LearningTimer, LearningTimerTick, TimerBridge } from "./bridge";
import { COMMANDS, EVENTS } from "./tauri";
import { subscribeEvent } from "./tauriDictation";

/** `MINI_WINDOW` in `src-tauri/src/mini_timer.rs`. */
export const MINI_TIMER_WINDOW = "learning-timer";

const refused = () =>
  Promise.reject({ code: "invalid_argument", message: "the mini timer cannot start a timer" });

/** The timer as the mini window sees it; outside the app it never has one. */
export function createMiniTimerBridge(): TimerBridge {
  if (!isTauri()) {
    return {
      state: () => Promise.resolve(null),
      start: refused,
      pause: () => Promise.resolve(null),
      resume: () => Promise.resolve(null),
      stop: () => Promise.resolve(null),
      onChange: () => () => {},
      onTick: () => () => {},
    };
  }
  return {
    state: () => invoke<LearningTimer | null>(COMMANDS.timerState),
    start: refused,
    pause: () => invoke<LearningTimer | null>(COMMANDS.timerPause),
    resume: () => invoke<LearningTimer | null>(COMMANDS.timerResume),
    stop: () => invoke<LearningTimer | null>(COMMANDS.timerStop),
    onChange: (listener) =>
      subscribeEvent<LearningTimer | null>(EVENTS.timerState, listener, MINI_TIMER_WINDOW),
    onTick: (listener) =>
      subscribeEvent<LearningTimerTick>(EVENTS.timerTick, listener, MINI_TIMER_WINDOW),
  };
}
