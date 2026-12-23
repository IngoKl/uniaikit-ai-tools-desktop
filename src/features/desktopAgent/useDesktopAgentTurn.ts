/**
 * One Nibdive turn as the pill shows it: starts the turn on the
 * platform (`startDesktopAgentTurn`), follows its run and carries out each
 * `screen_act` call through the core (`bridge.screen.execute`), which also
 * posts the answer. A call that carries `confirm` waits for the person's
 * yes in the pill first. The loop itself runs on the platform; frames never
 * reach the web view (docs/architecture.md#nibdive).
 *
 * Turns may be long (the platform allows well over a hundred steps and half
 * an hour, e.g. building a slide deck): nothing here caps the steps or times
 * the turn out; the stream reader resumes the server's ~120 s connections on
 * its own, and what the pill keeps is bounded (`MAX_SAYS`, the history, the
 * run state's activity cap).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { unwrap } from "@/api/client";
import type { RunEventToolRequest } from "@/api/types";
import { useServices } from "@/app/services";
import { desktopAgentErrorMessage } from "@/lib/errorMessage";
import type { AgentInkLine } from "@/platform/bridge";
import { interruptionText } from "@/runs/interruptionText";
import { refuseTool, SCREEN_ACT, SCREEN_GRANT } from "@/runs/refuseTool";
import { useStreamedRun } from "@/runs/useStreamedRun";

/** `act`: may operate mouse and keyboard and write on the screen; `show`: ink only. */
export type AgentMode = "act" | "show";

/** What the pill is doing: the task field, a turn running, a yes pending, or its outcome. */
export type AgentPhase = "input" | "working" | "confirm" | "done";

/** The newest thing Nibdive said or wrote on the screen, for the live region. */
export interface AgentLine {
  kind: "say" | "ink";
  text: string;
}

/** At most this many earlier tasks go along as `history` (the contract's limit). */
const MAX_HISTORY = 10;
/** A history entry is at most this long (the contract's limit). */
const MAX_HISTORY_CHARS = 500;
/** `say` texts kept for display. */
const MAX_SAYS = 5;

export interface ScreenSize {
  width: number;
  height: number;
  scale: number;
}

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, Number.isFinite(value) ? value : min));

/**
 * The monitor the pill is on, in physical pixels and with its DPI scale
 * (CSS px times `devicePixelRatio`), within the contract's ranges.
 */
export function currentScreenSize(): ScreenSize {
  const scale = clamp(window.devicePixelRatio || 1, 0.5, 5);
  return {
    width: Math.round(clamp(window.screen.width * scale, 320, 16384)),
    height: Math.round(clamp(window.screen.height * scale, 240, 16384)),
    scale,
  };
}

function oneLine(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

interface PendingConfirm {
  label: string;
  resolve: (yes: boolean) => void;
}

export function useDesktopAgentTurn() {
  const { api, bridge } = useServices();
  const { t } = useTranslation();
  const [pending, setPending] = useState<PendingConfirm | null>(null);
  const pendingRef = useRef<PendingConfirm | null>(null);
  const [stopped, setStopped] = useState(false);
  const stoppedRef = useRef(false);
  const [says, setSays] = useState<string[]>([]);
  const [inkLines, setInkLines] = useState<AgentInkLine[]>([]);
  const [latest, setLatest] = useState<AgentLine | null>(null);
  const inkRef = useRef<AgentInkLine[]>([]);
  const historyRef = useRef<string[]>([]);
  const taskRef = useRef("");
  const recordedRef = useRef(true);

  const settlePending = useCallback((yes: boolean) => {
    const current = pendingRef.current;
    pendingRef.current = null;
    setPending(null);
    current?.resolve(yes);
  }, []);

  const ask = useCallback(
    (label: string) =>
      new Promise<boolean>((resolve) => {
        // A second ask while one is open cannot happen (the turn waits); a
        // stale one is declined rather than left hanging.
        pendingRef.current?.resolve(false);
        const next = { label, resolve };
        pendingRef.current = next;
        setPending(next);
      }),
    [],
  );

  const onToolRequest = useCallback(
    async (request: RunEventToolRequest, runId: string) => {
      // Only Nibdive's own call is run here; anything else is unknown to it.
      if (request.tool !== SCREEN_ACT || request.grant !== SCREEN_GRANT) {
        await refuseTool(api, runId, request.call_id);
        return;
      }
      const needsYes = request.confirm !== undefined && request.confirm !== "";
      // A call that arrives after Stopp asks nothing; the core refuses it.
      const asks = () => needsYes && !stoppedRef.current;
      // The person sees where the call would act, whatever its label says.
      if (asks()) await bridge.agentPill.previewTargets(request.args).catch(() => {});
      const confirmed = asks() ? await ask(request.confirm_label ?? "") : false;
      if (needsYes) await bridge.agentPill.previewTargets(null).catch(() => {});
      await bridge.screen.execute({
        runId,
        callId: request.call_id,
        tool: request.tool,
        grant: request.grant,
        args: request.args,
        ...(needsYes && { confirm: request.confirm as string }),
        confirmed,
      });
    },
    [api, bridge, ask],
  );

  const { state, start, cancel, reset } = useStreamedRun({ onToolRequest });
  // Only this view answers the turn's calls: without it the turn would wait in vain.
  useEffect(() => () => void cancel(), [cancel]);

  const begin = useCallback(
    /**
     * `bigRisksOnly` („Ohne Rückfrage“, `act` only): the platform asks only
     * before the big risks it keeps; it decides what they are.
     */
    async (task: string, mode: AgentMode, bigRisksOnly = false) => {
      taskRef.current = task;
      recordedRef.current = false;
      stoppedRef.current = false;
      setStopped(false);
      setSays([]);
      setInkLines([]);
      inkRef.current = [];
      setLatest(null);
      const history = historyRef.current.slice(-MAX_HISTORY);
      await start(
        async (signal) =>
          (
            await unwrap(
              api.POST("/api/v1/desktop-agent/turns/", {
                params: { header: { "Idempotency-Key": crypto.randomUUID() } },
                body: {
                  task,
                  screen: currentScreenSize(),
                  mode,
                  ...(mode === "act" && bigRisksOnly && { confirmations: "risky" as const }),
                  ...(history.length > 0 && { history }),
                },
                signal,
              }),
            )
          ).run,
      );
    },
    [api, start],
  );

  /** Stopp: the core ends the running batch, the platform ends the turn. */
  const stop = useCallback(() => {
    stoppedRef.current = true;
    setStopped(true);
    settlePending(false);
    void bridge.screen.stop().catch(() => {});
    void cancel();
  }, [bridge, cancel, settlePending]);

  /** The person's answer to a pending confirmation (the buttons or Ctrl+Alt+Y / N). */
  const answer = useCallback((yes: boolean) => settlePending(yes), [settlePending]);

  /** Back to the task field; the session's history stays. */
  const newTask = useCallback(() => {
    settlePending(false);
    setStopped(false);
    setSays([]);
    setInkLines([]);
    inkRef.current = [];
    setLatest(null);
    reset();
  }, [reset, settlePending]);

  /** Ends the pill session: the next task starts without history. */
  const endSession = useCallback(() => {
    historyRef.current = [];
    newTask();
  }, [newTask]);

  // What the agent said and the marks' texts: pulled when the core says they changed.
  useEffect(
    () =>
      bridge.agentPill.onChanged(() => {
        void bridge.agentPill
          .messages()
          .then((messages) => {
            const said = messages.says.at(-1);
            if (said !== undefined) {
              setSays((previous) => [...previous, ...messages.says].slice(-MAX_SAYS));
              setLatest({ kind: "say", text: said });
            }
            const previous = inkRef.current;
            const fresh = messages.ink.filter(
              (line) => !previous.some((old) => old.kind === line.kind && old.text === line.text),
            );
            const newest = fresh.at(-1);
            // Only a mark that is new is read out, and only when nothing was said with it.
            if (newest !== undefined && said === undefined) {
              setLatest({ kind: "ink", text: newest.text });
            }
            inkRef.current = messages.ink;
            setInkLines(messages.ink);
          })
          .catch(() => {});
      }),
    [bridge],
  );

  const final =
    state.phase === "succeeded" || state.phase === "failed" || state.phase === "canceled";
  const phase: AgentPhase =
    state.phase === "idle" ? "input" : final ? "done" : pending !== null ? "confirm" : "working";

  const summary = state.result?.markdown?.trim() ? state.result.markdown.trim() : null;
  const failure =
    state.error !== null || state.phase === "failed" || state.phase === "canceled"
      ? stopped || state.phase === "canceled"
        ? t("desktopAgent.stopped")
        : desktopAgentErrorMessage(t, state.error)
      : null;

  // Each finished task joins the session's history, for the next task's context.
  useEffect(() => {
    if (!final || recordedRef.current) return;
    recordedRef.current = true;
    const outcome = summary !== null && failure === null ? summary : (failure ?? "");
    const entry = oneLine(`${taskRef.current} → ${outcome}`, MAX_HISTORY_CHARS);
    historyRef.current = [...historyRef.current, entry].slice(-MAX_HISTORY);
  }, [final, summary, failure]);

  const lastActivity = state.activity.at(-1) ?? null;
  return {
    phase,
    /** The latest action line (`activity`), `null` before the first. */
    action: lastActivity,
    /** The server's phase of the turn (`looking`, `acting`, …), open set. */
    progress: state.progress?.label ?? null,
    /** Says that the turn is being stopped or the platform is out of reach, else `null`. */
    interruption: interruptionText(t, state),
    /** Stopp did not reach the platform; it can be pressed again. */
    stopFailed: state.cancelError !== null,
    steps: state.activity.length,
    log: state.activity,
    /** Where a finished turn's time went (the `timing` event); `null` until it comes. */
    timing: state.timing,
    confirmLabel: pending?.label ?? "",
    summary,
    /** The sentence for a turn that ended without a result; `null` after success. */
    failure,
    says,
    inkLines,
    /** The newest `say` or new mark text, for the live region; `null` before any. */
    latest,
    start: begin,
    stop,
    answer,
    newTask,
    endSession,
  };
}

export type DesktopAgentTurn = ReturnType<typeof useDesktopAgentTurn>;
