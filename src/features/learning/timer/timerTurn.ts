/**
 * The timer where it meets the Lernbegleitung's chat: the `timer` object
 * every turn carries, the `page_moves` that start or stop it, and the body
 * of a finished Lerneinheit for `POST …/learning_assistant/sessions/`.
 * The server validates all of it (`learning_assistant/timer.py`); the
 * timer itself lives in the native core.
 */
import { isBridgeError, type LearningTimer, type TimerBridge } from "@/platform/bridge";

/** A turn's `timer` (contract `AssistantTurnRequest.timer`). */
export interface TurnTimer {
  label: string;
  total_minutes: number;
  remaining_seconds: number;
  state: LearningTimer["state"];
}

/** The body of `logStudySession` (contract `LogStudySessionRequest`). */
export interface SessionLogEntry {
  minutes: number;
  label: string;
  note: string;
  /** ISO 8601. */
  started_at: string;
  journal: boolean;
  /** The project conversation it was started in (an open project's slug). */
  project?: string;
}

/** `23:14`, or `1:05:00` from an hour on. */
export function formatClock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  const h = Math.floor(whole / 3600);
  const m = Math.floor(whole / 60) % 60;
  const s = String(whole % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${String(m).padStart(2, "0")}:${s}`;
}

/** What a turn sends of the timer; `undefined` without one (the field is left out). */
export function timerForTurn(timer: LearningTimer | null): TurnTimer | undefined {
  if (timer === null) return undefined;
  return {
    label: timer.label,
    total_minutes: timer.totalMinutes,
    remaining_seconds: timer.remainingSeconds,
    state: timer.state,
  };
}

/** The wrap-up's body for a `done` timer: the minutes worked, rounded, and its project. */
export function sessionLogEntry(
  timer: LearningTimer,
  note: string,
  journal: boolean,
): SessionLogEntry {
  return {
    minutes: Math.max(1, Math.round(timer.workedSeconds / 60)),
    label: timer.label,
    note: note.trim(),
    started_at: new Date(timer.startedAtMs).toISOString(),
    journal,
    ...(timer.project !== undefined && timer.project !== "" && { project: timer.project }),
  };
}

/**
 * The `Idempotency-Key` a Lerneinheit is logged under. It is made from the
 * start, so every press for the same Lerneinheit sends the same key, also
 * after the app was reopened.
 */
export function sessionLogKey(entry: SessionLogEntry): string {
  const start = Date.parse(entry.started_at).toString(16).padStart(12, "0");
  return `00000000-0000-8000-8000-${start}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Acts on an answer's `page_moves` (an open set): `timer` with
 * `action: "start"` (`minutes`, `label`) starts the core's timer, with
 * `action: "stop"` ends it. Other moves are left to their own handlers.
 * Answers the timer after the move, `undefined` when there was none to
 * apply. A start the core refuses (minutes out of bounds) is ignored, as
 * the web ignores it.
 */
export async function applyPageMoves(
  moves: unknown,
  timer: TimerBridge,
): Promise<LearningTimer | null | undefined> {
  if (!isRecord(moves) || !isRecord(moves.timer)) return undefined;
  const move = moves.timer;
  if (move.action === "stop") return timer.stop();
  if (move.action !== "start" || typeof move.minutes !== "number") return undefined;
  try {
    return await timer.start({
      minutes: move.minutes,
      label: typeof move.label === "string" ? move.label : "",
    });
  } catch (error) {
    if (isBridgeError(error) && error.code === "invalid_argument") return undefined;
    throw error;
  }
}
