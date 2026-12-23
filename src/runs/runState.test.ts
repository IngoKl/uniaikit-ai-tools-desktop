// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { RunEvent } from "@/api/types";
import { historyRuns } from "@/mocks/fixtures";
import {
  initialRunState,
  isRunActive,
  MAX_ACTIVITY,
  phaseOfStatus,
  type RunAction,
  type RunState,
  runReducer,
  runStateFromRun,
} from "./runState";

function fold(actions: RunAction[], from: RunState = initialRunState): RunState {
  return actions.reduce(runReducer, from);
}

const ev = (event: RunEvent): RunAction => ({ type: "event", event });

describe("runReducer", () => {
  it("follows a successful run from start to done", () => {
    const state = fold([
      { type: "start" },
      { type: "accepted", runId: "r1" },
      ev({ type: "status", status: "running", phase: "extracting", filename: "Bericht.pdf" }),
      ev({ type: "delta", text: "Zusammen" }),
      ev({ type: "delta", text: "fassung" }),
      ev({ type: "result", result: { markdown: "# Zusammenfassung", files: [] } }),
      ev({ type: "done", status: "succeeded", credits_charged: "1.50", credit_balance: "98.50" }),
    ]);

    expect(state.phase).toBe("succeeded");
    expect(state.runId).toBe("r1");
    expect(state.text).toBe("# Zusammenfassung");
    expect(state.progress).toBeNull();
    expect(state.creditsCharged).toBe("1.50");
    expect(state.creditBalance).toBe("98.50");
    expect(isRunActive(state.phase)).toBe(false);
  });

  it("accumulates deltas while streaming", () => {
    const state = fold([
      { type: "start" },
      ev({ type: "delta", text: "A" }),
      ev({ type: "delta", text: "B" }),
    ]);

    expect(state.text).toBe("AB");
    expect(isRunActive(state.phase)).toBe(true);
  });

  it("keeps the error of a canceled run", () => {
    const state = fold([
      { type: "start" },
      { type: "accepted", runId: "r1" },
      ev({ type: "error", code: "canceled", message: "Abgebrochen." }),
      ev({ type: "done", status: "canceled" }),
    ]);

    expect(state.phase).toBe("canceled");
    expect(state.error).toEqual({ code: "canceled", message: "Abgebrochen." });
  });

  it("collects notices, reasoning and activity", () => {
    const state = fold([
      { type: "start" },
      ev({ type: "notice", message: "Hinweis" }),
      ev({ type: "reasoning", text: "Erst " }),
      ev({ type: "reasoning", text: "überlegen" }),
      ev({ type: "activity", text: "Suche im Ordner" }),
    ]);

    expect(state.notices).toEqual(["Hinweis"]);
    expect(state.reasoning).toBe("Erst überlegen");
    expect(state.activity).toEqual(["Suche im Ordner"]);
  });

  it("keeps every line of a long turn and only the newest beyond the cap", () => {
    const lines = (n: number): RunAction[] =>
      Array.from({ length: n }, (_, i) => ev({ type: "activity", text: `Schritt ${i + 1}` }));
    const long = fold([{ type: "start" }, ...lines(300)]);
    expect(long.activity).toHaveLength(300);
    const capped = fold([
      { type: "start" },
      ...lines(MAX_ACTIVITY),
      { type: "localActivity", text: "danach" },
    ]);
    expect(capped.activity).toHaveLength(MAX_ACTIVITY);
    expect(capped.activity[0]).toBe("Schritt 2");
    expect(capped.activity.at(-1)).toBe("danach");
  });

  it("shows an unknown non-final status as running (open set)", () => {
    const state = fold([{ type: "start" }, ev({ type: "status", status: "waiting_approval" })]);

    expect(state.phase).toBe("running");
  });

  it("leaves the state as it is for an unknown event type (open set)", () => {
    const before = fold([
      { type: "start" },
      { type: "accepted", runId: "r1" },
      ev({ type: "delta", text: "Hallo" }),
    ]);
    const unknown = { type: "citation", source: "Bericht.pdf" } as unknown as RunEvent;
    const after = runReducer(before, ev(unknown));
    expect(after).toBe(before);
    expect(fold([ev({ type: "delta", text: " Welt" })], after).text).toBe("Hallo Welt");
  });

  it("marks a failed request", () => {
    const state = fold([
      { type: "start" },
      { type: "failed", error: { code: "network_error", message: "" } },
    ]);

    expect(state.phase).toBe("failed");
    expect(state.error?.code).toBe("network_error");
  });

  it("knows that a run is being stopped until it is over", () => {
    const running = fold([{ type: "start" }, { type: "accepted", runId: "r1" }]);
    const stopping = fold([{ type: "canceling" }], running);
    expect(stopping).toMatchObject({ phase: "queued", canceling: true });

    const error = { code: "network_error", message: "" };
    const refused = fold([{ type: "cancelFailed", error }], stopping);
    expect(refused).toMatchObject({ phase: "queued", canceling: false, cancelError: error });
    expect(fold([{ type: "canceling" }], refused).cancelError).toBeNull();

    const over = fold([ev({ type: "done", status: "succeeded" })], refused);
    expect(over).toMatchObject({ phase: "succeeded", canceling: false, cancelError: null });
    // Too late to matter: the run has ended.
    expect(fold([{ type: "canceling" }, { type: "cancelFailed", error }], over)).toEqual(over);
  });

  it("knows a lost connection from a run that failed", () => {
    const running = fold([
      { type: "start" },
      { type: "accepted", runId: "r1" },
      { type: "connection", lost: true },
    ]);
    expect(running).toMatchObject({ phase: "queued", reconnecting: true });
    expect(fold([{ type: "connection", lost: false }], running).reconnecting).toBe(false);

    const error = { code: "network_error", message: "" };
    expect(fold([{ type: "lost", error }], running)).toMatchObject({
      phase: "failed",
      reconnecting: false,
      stillRunning: true,
    });
    expect(fold([{ type: "failed", error }], running)).toMatchObject({
      phase: "failed",
      reconnecting: false,
      stillRunning: false,
    });
  });

  it("starts fresh on a new run", () => {
    const finished = fold([{ type: "start" }, ev({ type: "delta", text: "alt" })]);

    expect(runReducer(finished, { type: "start" })).toEqual({
      ...initialRunState,
      phase: "starting",
    });
  });
});

describe("runStateFromRun", () => {
  const [succeeded, failed, canceled] = historyRuns();

  it("shows a finished run's Markdown, credits and phase", () => {
    if (succeeded === undefined) throw new Error("fixture");
    const state = runStateFromRun(succeeded);
    expect(state.phase).toBe("succeeded");
    expect(state.text).toContain("Zusammenfassung");
    expect(state.creditsCharged).toBe("1.50");
    expect(state.runId).toBe("hist-3");
  });

  it("keeps the error of a failed or canceled run", () => {
    if (failed === undefined || canceled === undefined) throw new Error("fixture");
    expect(runStateFromRun(failed)).toMatchObject({
      phase: "failed",
      text: "",
      error: { code: "no_response" },
    });
    expect(runStateFromRun(canceled).phase).toBe("canceled");
  });

  it("shows an unknown status as running (open set)", () => {
    expect(phaseOfStatus("waiting_approval")).toBe("running");
    expect(phaseOfStatus("queued")).toBe("queued");
    expect(phaseOfStatus("succeeded")).toBe("succeeded");
  });
});
