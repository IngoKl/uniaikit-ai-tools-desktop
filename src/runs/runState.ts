/**
 * The state of one run as the UI shows it, built by folding run events.
 *
 * Pure and framework-free so it is easy to test; tool pages, the quick bar
 * and chat turns all render from this one shape.
 */
import type { ProposalCard, Run, RunEvent, RunEventTiming, RunResult } from "@/api/types";

export type RunPhase =
  | "idle"
  | "starting"
  | "queued"
  | "running"
  | "succeeded"
  | "failed"
  | "canceled";

export interface RunError {
  code: string;
  /** From the server, in the person's language; empty when the UI must word it. */
  message: string;
}

export interface RunState {
  phase: RunPhase;
  runId: string | null;
  /** Web progress label (`extracting`, `thinking`, …), open set. */
  progress: { label: string; filename: string | null } | null;
  /** The answer so far: deltas while streaming, the final Markdown after `result`. */
  text: string;
  reasoning: string;
  notices: string[];
  /** Steps of a chat turn that uses tools, in order, with the local folder calls this app ran. */
  activity: string[];
  /** The change the turn asks the person to decide (`approval_request`). */
  pendingApproval: ProposalCard | null;
  result: RunResult | null;
  error: RunError | null;
  creditsCharged: string | null;
  creditBalance: string | null;
  /** Where a Nibdive turn's time went (`timing`, numbers only); `null` for other runs. */
  timing: Omit<RunEventTiming, "type"> | null;
  /** The person asked to stop; the run ends when the platform says so. */
  canceling: boolean;
  /** Why the platform could not be told to stop; the run goes on and can be stopped again. */
  cancelError: RunError | null;
  /** The connection to the platform is gone and being restored; the run goes on meanwhile. */
  reconnecting: boolean;
  /** With `failed`: only following the run failed; it goes on at the platform. */
  stillRunning: boolean;
}

/**
 * Activity lines a run keeps, the newest. Far above what a turn sends (a
 * long Nibdive turn has a few hundred), so it only bounds memory.
 */
export const MAX_ACTIVITY = 1000;

const withActivity = (activity: string[], text: string): string[] =>
  activity.length >= MAX_ACTIVITY
    ? [...activity.slice(1 - MAX_ACTIVITY), text]
    : [...activity, text];

export const initialRunState: RunState = {
  phase: "idle",
  runId: null,
  progress: null,
  text: "",
  reasoning: "",
  notices: [],
  activity: [],
  pendingApproval: null,
  result: null,
  error: null,
  creditsCharged: null,
  creditBalance: null,
  timing: null,
  canceling: false,
  cancelError: null,
  reconnecting: false,
  stillRunning: false,
};

export type RunAction =
  | { type: "start" }
  | { type: "accepted"; runId: string }
  | { type: "event"; event: RunEvent }
  /** A step this app took itself, e.g. a local folder call it ran. */
  | { type: "localActivity"; text: string }
  | { type: "canceling" }
  /** `error` is `null` for a run of a kind that cannot be stopped. */
  | { type: "cancelFailed"; error: RunError | null }
  | { type: "connection"; lost: boolean }
  /** The request or the stream failed outside the event protocol. */
  | { type: "failed"; error: RunError }
  /** Following a run that goes on at the platform failed. */
  | { type: "lost"; error: RunError }
  | { type: "reset" };

const NON_FINAL_PHASES: readonly RunPhase[] = ["queued", "running"];

/**
 * Maps a non-final server status (open set) to a phase. v2 adds statuses
 * such as `waiting_approval`; until this client knows one, it shows it as running.
 */
export function phaseFromStatus(status: string): RunPhase {
  return (NON_FINAL_PHASES as readonly string[]).includes(status)
    ? (status as RunPhase)
    : "running";
}

export function isRunActive(phase: RunPhase): boolean {
  return phase === "starting" || phase === "queued" || phase === "running";
}

const FINAL_PHASES: readonly RunPhase[] = ["succeeded", "failed", "canceled"];

/** Maps any server status (open set) to a phase; unknown ones show as running. */
export function phaseOfStatus(status: string): RunPhase {
  return (FINAL_PHASES as readonly string[]).includes(status)
    ? (status as RunPhase)
    : phaseFromStatus(status);
}

/**
 * The state of a run fetched from the server (Verlauf), so it renders with
 * the same result component as a run that was streamed.
 */
export function runStateFromRun(run: Run): RunState {
  return {
    ...initialRunState,
    phase: phaseOfStatus(run.status),
    runId: run.id,
    text: run.result?.markdown ?? "",
    result: run.result ?? null,
    error: run.error ?? null,
    creditsCharged: run.credits_charged ?? null,
  };
}

/** What only a running run has. */
const settled = { progress: null, canceling: false, cancelError: null, reconnecting: false };

function applyEvent(state: RunState, event: RunEvent): RunState {
  switch (event.type) {
    case "status":
      return {
        ...state,
        phase: phaseFromStatus(event.status),
        progress: event.phase
          ? { label: event.phase, filename: event.filename ?? null }
          : state.progress,
      };
    case "notice":
      return { ...state, notices: [...state.notices, event.message] };
    case "reasoning":
      return { ...state, reasoning: state.reasoning + event.text };
    case "delta":
      return { ...state, phase: "running", text: state.text + event.text };
    case "activity":
      return { ...state, activity: withActivity(state.activity, event.text) };
    case "result":
      return { ...state, result: event.result, text: event.result.markdown };
    case "error":
      return { ...state, error: { code: event.code, message: event.message } };
    case "tool_request":
      // The app runs it; the outcome arrives as a `localActivity` line.
      return state;
    case "approval_request":
      return { ...state, pendingApproval: event.proposal };
    case "timing": {
      const { type: _type, ...timing } = event;
      return { ...state, timing };
    }
    case "done":
      return {
        ...state,
        phase: event.status,
        ...settled,
        creditsCharged: event.credits_charged ?? null,
        creditBalance: event.credit_balance ?? null,
      };
    default:
      // Open set: `readRunEvents` already skips unknown types; one that gets
      // here anyway (a newer server, another source) changes nothing.
      return state;
  }
}

export function runReducer(state: RunState, action: RunAction): RunState {
  switch (action.type) {
    case "start":
      return { ...initialRunState, phase: "starting" };
    case "accepted":
      return {
        ...state,
        runId: action.runId,
        phase: state.phase === "starting" ? "queued" : state.phase,
      };
    case "event":
      return applyEvent(state, action.event);
    case "localActivity":
      return { ...state, activity: withActivity(state.activity, action.text) };
    case "canceling":
      return isRunActive(state.phase) ? { ...state, canceling: true, cancelError: null } : state;
    case "cancelFailed":
      return isRunActive(state.phase)
        ? { ...state, canceling: false, cancelError: action.error }
        : state;
    case "connection":
      return { ...state, reconnecting: action.lost };
    case "failed":
      return { ...state, ...settled, phase: "failed", error: action.error };
    case "lost":
      return { ...state, ...settled, phase: "failed", error: action.error, stillRunning: true };
    case "reset":
      return initialRunState;
  }
}
