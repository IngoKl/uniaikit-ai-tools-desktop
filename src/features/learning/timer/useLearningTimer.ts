/**
 * The Lerneinheit timer for a view: its state from the native core (kept
 * current by the core's events), the actions, and a sentence for the live
 * region. The sentence changes only on start, pause, resume, five minutes
 * left and the end, never per tick, so a screen reader is not flooded.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { LearningTimer, StartTimer, TimerBridge } from "@/platform/bridge";

/** When the live region says how much time is left. */
export const ANNOUNCE_REMAINING_SECONDS = 5 * 60;

export interface Announcement {
  text: string;
  /** Changes with every announcement, so the same sentence is said again. */
  id: number;
}

export interface LearningTimerControls {
  timer: LearningTimer | null;
  /** The first state has arrived from the core. */
  ready: boolean;
  announcement: Announcement | null;
  start(request: StartTimer): Promise<void>;
  pause(): Promise<void>;
  resume(): Promise<void>;
  /** Ends it (`done` after a minute of work) or, when `done`, discards it. */
  stop(): Promise<void>;
}

export function useLearningTimer(bridge: TimerBridge): LearningTimerControls {
  const { t } = useTranslation();
  const [timer, setTimer] = useState<LearningTimer | null>(null);
  const [ready, setReady] = useState(false);
  const [announcement, setAnnouncement] = useState<Announcement | null>(null);
  const previous = useRef<LearningTimer | null>(null);
  const counter = useRef(0);

  const announce = useCallback((text: string) => {
    counter.current += 1;
    setAnnouncement({ text, id: counter.current });
  }, []);

  /** Takes a new state; says what changed when `speak` is on. */
  const take = useCallback(
    (next: LearningTimer | null, speak: boolean) => {
      const before = previous.current;
      previous.current = next;
      setTimer(next);
      if (!speak) return;
      const sameTimer = before !== null && next !== null && before.startedAtMs === next.startedAtMs;
      if (next === null) {
        if (before !== null && before.state !== "done") announce(t("learningTimer.say.stopped"));
      } else if (!sameTimer && next.state === "running") {
        announce(t("learningTimer.say.started", { minutes: next.totalMinutes }));
      } else if (before?.state !== next.state) {
        if (next.state === "paused") announce(t("learningTimer.say.paused"));
        else if (next.state === "running") announce(t("learningTimer.say.resumed"));
        else if (next.state === "done") announce(t("learningTimer.say.done"));
      }
    },
    [announce, t],
  );

  useEffect(() => {
    let active = true;
    // A change heard before the first answer is newer than that answer.
    let heard = false;
    const stopChange = bridge.onChange((next) => {
      heard = true;
      if (active) take(next, true);
    });
    const stopTick = bridge.onTick((tick) => {
      const current = previous.current;
      if (!active || current === null) return;
      if (
        tick.state === "running" &&
        current.remainingSeconds > ANNOUNCE_REMAINING_SECONDS &&
        tick.remainingSeconds <= ANNOUNCE_REMAINING_SECONDS
      ) {
        announce(t("learningTimer.say.fiveLeft"));
      }
      // Only the clock: the state changes with its own event, which is announced.
      if (current.state !== "running") return;
      const next = {
        ...current,
        remainingSeconds: tick.remainingSeconds,
        workedSeconds: current.totalMinutes * 60 - tick.remainingSeconds,
      };
      previous.current = next;
      setTimer(next);
    });
    bridge
      .state()
      .then((initial) => {
        if (!active) return;
        if (!heard) take(initial, false);
        setReady(true);
      })
      .catch(() => {
        if (active) setReady(true);
      });
    return () => {
      active = false;
      stopChange();
      stopTick();
    };
  }, [bridge, take, announce, t]);

  // Calls answer the new state; the change event says it too, `take` is idempotent.
  const run = useCallback(
    async (call: () => Promise<LearningTimer | null>) => {
      take(await call(), true);
    },
    [take],
  );

  return {
    timer,
    ready,
    announcement,
    start: (request) => run(() => bridge.start(request)),
    pause: () => run(() => bridge.pause()),
    resume: () => run(() => bridge.resume()),
    stop: () => run(() => bridge.stop()),
  };
}
