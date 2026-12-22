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
import type { RunState } from "@/runs/runState";
import { useResultFileBytes } from "@/runs/saveResult";
import type { useToolRun } from "@/runs/useToolRun";
import type { BatchPlan } from "./plan";
import {
  type BatchOutcome,
  type BatchPart,
  type BatchProblem,
  type BatchProgress,
  runBatch,
} from "./runBatch";
import type { FolderSelection } from "./useFolderSelection";

/** The result of a finished batch as the usual result view shows it: the parts' texts, no files. */
export function combinedState(outcome: BatchOutcome): RunState | null {
  const last = outcome.last;
  if (last === null || last.phase !== "succeeded") return null;
  const markdown = outcome.texts.join("\n\n");
  return {
    ...last,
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
  const mounted = useRef(true);
  useEffect(
    () => () => {
      mounted.current = false;
      canceled.current = true;
    },
    [],
  );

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
            reason: { kind: entry.reason === "link" ? "link" : "unreadable" },
          });
        }
        parts = plan.parts.map((files) => ({
          names: files.map((file) => file.name),
          load: async () => {
            const read: File[] = [];
            const problems: BatchProblem[] = [];
            for (const file of files) {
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
        const files = [...draft.files];
        parts = [
          { names: files.map((file) => file.name), load: async () => ({ files, problems: [] }) },
        ];
      }

      const result = await runBatch(parts, {
        files: bridge.files,
        folders: bridge.toolFolders,
        output,
        runPart: (files) =>
          run.start({
            toolId: tool.id,
            text: draft.text,
            fields: draft.values,
            files,
            source: "tool_page",
          }),
        resultBytes,
        describeError: (error) => saveErrorMessage(t, error),
        describeRun: (state) => runErrorMessage(t, state.error),
        onProgress: (next) => {
          if (mounted.current) setProgress(next);
        },
        isCanceled: () => canceled.current,
      });
      if (!mounted.current) return;
      setRunning(false);
      setOutcome({ ...result, problems: [...listed, ...result.problems] });
    },
    [selection, plan, maxFileBytes, bridge, run, tool.id, resultBytes, t],
  );

  const cancel = useCallback(() => {
    canceled.current = true;
    void run.cancel();
  }, [run]);

  const reset = useCallback(() => {
    setOutcome(null);
    setProgress(null);
  }, []);

  return { start, cancel, reset, running, progress, outcome };
}
