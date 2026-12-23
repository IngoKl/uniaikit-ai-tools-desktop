/**
 * Runs a tool page's files through the batch runner: the input folder's
 * files in parts, or the files the person added, with the result files
 * written to the output folder when there is one.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Tool } from "@/api/types";
import { useServices } from "@/app/services";
import type { FormDraft } from "@/components/toolForm/model";
import { runErrorMessage, saveErrorMessage } from "@/lib/errorMessage";
import { initialRunState, type RunState } from "@/runs/runState";
import { useResultFileBytes } from "@/runs/saveResult";
import type { useToolRun } from "@/runs/useToolRun";
import { type BatchPlan, folderZone } from "./plan";
import {
  type BatchOutcome,
  type BatchPart,
  type BatchProblem,
  type BatchProgress,
  runBatch,
} from "./runBatch";
import type { FolderSelection } from "./useFolderSelection";

/**
 * The result of a finished batch as the usual result view shows it: the
 * texts of the parts that succeeded, no files. A later part that failed or
 * was stopped takes none of them away; the folder summary says how it ended.
 * `null` when there is nothing but that to say.
 */
export function combinedState(outcome: BatchOutcome): RunState | null {
  const { last, texts } = outcome;
  if (last === null || (last.phase !== "succeeded" && texts.length === 0)) return null;
  const markdown = texts.join("\n\n");
  return {
    // The notices and steps of a part that did not succeed do not belong to the texts.
    ...(last.phase === "succeeded" ? last : initialRunState),
    phase: "succeeded",
    text: markdown,
    // The files are already in the output folder: the view offers the text only.
    result: { ...(last.result ?? {}), markdown, files: [] },
    creditsCharged: outcome.credits === null ? last.creditsCharged : outcome.credits.toFixed(2),
  };
}

export function useFolderRun(
  tool: Tool,
  run: ReturnType<typeof useToolRun>,
  selection: FolderSelection,
  plan: BatchPlan,
  maxFileBytes: number | undefined,
) {
  const { t } = useTranslation();
  const { bridge } = useServices();
  const resultBytes = useResultFileBytes();
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<BatchProgress | null>(null);
  const [outcome, setOutcome] = useState<BatchOutcome | null>(null);
  const canceled = useRef(false);
  /** A part's run is going: only then is there a run to cancel. */
  const partRunning = useRef(false);
  const mounted = useRef(true);
  // Set on every mount: React's StrictMode (dev) runs cleanup and mount again,
  // and a flag only the cleanup touched would stay false for good.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      canceled.current = true;
    };
  }, []);

  const start = useCallback(
    async (draft: FormDraft) => {
      const { input, output, listing } = selection;
      canceled.current = false;
      setOutcome(null);
      setProgress(null);
      setRunning(true);

      const listed: BatchProblem[] = [];
      let parts: BatchPart[];
      if (input !== null && listing !== null) {
        for (const file of plan.tooLarge) {
          listed.push({
            name: file.name,
            reason: { kind: "too_large", maxBytes: maxFileBytes ?? 0 },
          });
        }
        for (const entry of listing.skipped) {
          listed.push({
            name: entry.path,
            reason: {
              kind:
                entry.reason === "link" || entry.reason === "too_deep"
                  ? entry.reason
                  : "unreadable",
            },
          });
        }
        parts = plan.parts.map((files) => ({
          names: files.map((file) => file.name),
          load: async () => {
            const read: File[] = [];
            const problems: BatchProblem[] = [];
            for (const file of files) {
              if (canceled.current) break;
              try {
                const bytes = await bridge.toolFolders.read(input, file.path);
                read.push(new File([bytes as BlobPart], file.name));
              } catch {
                problems.push({ name: file.name, reason: { kind: "read_failed" } });
              }
            }
            return { files: read, problems };
          },
        }));
      } else {
        // The files the person added: one run, as the form checked it.
        const files = draft.files.map((picked) => picked.file);
        parts = [
          { names: files.map((file) => file.name), load: async () => ({ files, problems: [] }) },
        ];
      }

      const slot = folderZone(tool)?.slot ?? null;
      let result: BatchOutcome;
      try {
        result = await runBatch(parts, {
          files: bridge.files,
          folders: bridge.toolFolders,
          output,
          runPart: async (files) => {
            partRunning.current = true;
            try {
              return await run.start({
                toolId: tool.id,
                text: draft.text,
                fields: draft.values,
                files: files.map((file) => ({ slot, file })),
                source: "tool_page",
              });
            } finally {
              partRunning.current = false;
            }
          },
          resultBytes,
          describeError: (error) => saveErrorMessage(t, error),
          describeRun: (state) =>
            state.stillRunning ? t("result.stillRunning") : runErrorMessage(t, state.error),
          onProgress: (next) => {
            if (mounted.current) setProgress(next);
          },
          isCanceled: () => canceled.current,
        });
      } catch {
        // A step that failed in an unexpected way ends the batch with a message,
        // never with a card that waits for ever.
        result = {
          written: [],
          problems: [
            { name: tool.name, reason: { kind: "run_failed", message: t("errors.generic") } },
          ],
          parts: { total: parts.length, done: 0 },
          withoutFiles: 0,
          canceled: false,
          texts: [],
          credits: null,
          last: null,
        };
      }
      if (!mounted.current) return;
      setRunning(false);
      setOutcome({ ...result, problems: [...listed, ...result.problems] });
    },
    [selection, plan, maxFileBytes, bridge, run, tool, resultBytes, t],
  );

  const cancel = useCallback(() => {
    canceled.current = true;
    // While files are read, the run hook still holds the finished part's run.
    if (partRunning.current) void run.cancel();
  }, [run]);

  const reset = useCallback(() => {
    setOutcome(null);
    setProgress(null);
  }, []);

  return { start, cancel, reset, running, progress, outcome };
}
