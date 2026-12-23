/**
 * What the meetings view has in hand, kept while the person moves between
 * recordings and views: unsaved transcript corrections, the chosen analysis
 * tool and the analysis runs. One provider in the shell holds them, so
 * closing the window hides it to the tray and nothing is lost until the app
 * quits or the person signs out.
 *
 * Each analysis run lives in a host of its own here (`useToolRun` aborts its
 * stream when its component unmounts), and the host keeps the finished
 * result with the recording wherever the person is by then.
 */
import { useQueryClient } from "@tanstack/react-query";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { Tool } from "@/api/types";
import { queryKeys } from "@/app/queryClient";
import { useServices } from "@/app/services";
import { resultOf } from "@/components/RunResultView";
import { isRunActive, type RunState } from "@/runs/runState";
import { type ToolRunInput, useToolRun } from "@/runs/useToolRun";

export interface AnalysisRunHandle {
  recordingId: string;
  state: RunState;
  /** The result is stored with the recording. */
  kept: boolean;
  /** Storing the result failed. */
  saveError: unknown;
  start(input: ToolRunInput): void;
  cancel(): Promise<void>;
}

export interface TranscriptDraft {
  text: string;
  /** The saved transcript the typing started from. */
  base: string;
}

export interface MeetingSession {
  /** Unsaved transcript corrections, by recording. */
  drafts: ReadonlyMap<string, TranscriptDraft>;
  /** `base` is kept from the first keystroke of a draft. */
  setDraft(recordingId: string, text: string, base: string): void;
  dropDraft(recordingId: string): void;
  /**
   * How often each recording's transcript was saved by hand. A correction can
   * keep the length, so the sync cannot tell from the recording alone.
   */
  edits: ReadonlyMap<string, number>;
  /** `text` was saved: counts the edit and drops the draft, unless typing went on. */
  draftSaved(recordingId: string, text: string): void;
  /** The analysis tool chosen for each recording. */
  toolIds: ReadonlyMap<string, string>;
  chooseTool(recordingId: string, toolId: string): void;
  /** The run of one tool on one recording; `undefined` until `openRun`. */
  run(recordingId: string, toolId: string): AnalysisRunHandle | undefined;
  openRun(recordingId: string, tool: Tool): void;
  /** A run of this recording is active, failed or could not be stored. */
  unsettled(recordingId: string): boolean;
  /** The recording is gone: drops its draft and runs. */
  forget(recordingId: string): void;
}

const MeetingSessionContext = createContext<MeetingSession | null>(null);

const runKey = (recordingId: string, toolId: string) => JSON.stringify([recordingId, toolId]);

interface Slot {
  recordingId: string;
  tool: Tool;
}

function withEntry<V>(map: ReadonlyMap<string, V>, key: string, value: V | null) {
  const next = new Map(map);
  if (value === null) next.delete(key);
  else next.set(key, value);
  return next;
}

export function MeetingSessionProvider({ children }: { children: ReactNode }) {
  const [drafts, setDrafts] = useState<ReadonlyMap<string, TranscriptDraft>>(new Map());
  const [edits, setEdits] = useState<ReadonlyMap<string, number>>(new Map());
  const [toolIds, setToolIds] = useState<ReadonlyMap<string, string>>(new Map());
  const [slots, setSlots] = useState<ReadonlyMap<string, Slot>>(new Map());
  const [runs, setRuns] = useState<ReadonlyMap<string, AnalysisRunHandle>>(new Map());

  const publish = useCallback(
    (key: string, handle: AnalysisRunHandle) => setRuns((all) => withEntry(all, key, handle)),
    [],
  );
  const setDraft = useCallback(
    (recordingId: string, text: string, base: string) =>
      setDrafts((all) =>
        withEntry(all, recordingId, { text, base: all.get(recordingId)?.base ?? base }),
      ),
    [],
  );
  const dropDraft = useCallback(
    (recordingId: string) => setDrafts((all) => withEntry(all, recordingId, null)),
    [],
  );
  const draftSaved = useCallback((recordingId: string, text: string) => {
    setDrafts((all) => {
      const draft = all.get(recordingId);
      if (draft === undefined) return all;
      // Typing that went on is now a correction of what was just saved.
      return withEntry(
        all,
        recordingId,
        draft.text === text ? null : { text: draft.text, base: text },
      );
    });
    setEdits((all) => withEntry(all, recordingId, (all.get(recordingId) ?? 0) + 1));
  }, []);
  const chooseTool = useCallback(
    (recordingId: string, toolId: string) =>
      setToolIds((all) => withEntry(all, recordingId, toolId)),
    [],
  );
  const openRun = useCallback((recordingId: string, tool: Tool) => {
    const key = runKey(recordingId, tool.id);
    setSlots((all) => (all.has(key) ? all : withEntry(all, key, { recordingId, tool })));
  }, []);
  const forget = useCallback((recordingId: string) => {
    setDrafts((all) => withEntry(all, recordingId, null));
    setSlots((all) => new Map([...all].filter(([, slot]) => slot.recordingId !== recordingId)));
    setRuns((all) => new Map([...all].filter(([, run]) => run.recordingId !== recordingId)));
  }, []);

  const session = useMemo<MeetingSession>(
    () => ({
      drafts,
      setDraft,
      dropDraft,
      edits,
      draftSaved,
      toolIds,
      chooseTool,
      run: (recordingId, toolId) => runs.get(runKey(recordingId, toolId)),
      openRun,
      unsettled: (recordingId) =>
        [...runs.values()].some(
          (run) =>
            run.recordingId === recordingId &&
            (isRunActive(run.state.phase) ||
              run.state.phase === "failed" ||
              run.saveError !== null),
        ),
      forget,
    }),
    [drafts, setDraft, dropDraft, edits, draftSaved, toolIds, chooseTool, runs, openRun, forget],
  );

  return (
    <MeetingSessionContext.Provider value={session}>
      {children}
      {[...slots].map(([key, slot]) => (
        <AnalysisHost key={key} runKey={key} slot={slot} publish={publish} />
      ))}
    </MeetingSessionContext.Provider>
  );
}

function AnalysisHost({
  runKey: key,
  slot,
  publish,
}: {
  runKey: string;
  slot: Slot;
  publish: (key: string, handle: AnalysisRunHandle) => void;
}) {
  const { bridge } = useServices();
  const queryClient = useQueryClient();
  const { state, start: startRun, cancel } = useToolRun();
  const [kept, setKept] = useState(false);
  const [saveError, setSaveError] = useState<unknown>(null);
  const savedRun = useRef<string | null>(null);
  const { recordingId, tool } = slot;

  const start = useCallback(
    (input: ToolRunInput) => {
      setKept(false);
      setSaveError(null);
      void startRun(input);
    },
    [startRun],
  );

  // Keep each finished result with the recording, once per run.
  useEffect(() => {
    const { phase, runId } = state;
    if (phase !== "succeeded" || runId === null || savedRun.current === runId) return;
    savedRun.current = runId;
    bridge.meetings
      .saveAnalysis(recordingId, {
        toolId: tool.id,
        toolName: tool.name,
        runId,
        markdown: resultOf(state).markdown,
      })
      .then(() => {
        setKept(true);
        return queryClient.invalidateQueries({ queryKey: queryKeys.meetings });
      })
      .catch(setSaveError);
  }, [state, bridge, recordingId, tool, queryClient]);

  useEffect(() => {
    publish(key, { recordingId, state, kept, saveError, start, cancel });
  }, [publish, key, recordingId, state, kept, saveError, start, cancel]);

  return null;
}

export function useMeetingSession(): MeetingSession {
  const session = useContext(MeetingSessionContext);
  if (session === null) throw new Error("useMeetingSession outside MeetingSessionProvider");
  return session;
}
