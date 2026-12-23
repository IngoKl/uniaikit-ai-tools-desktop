/**
 * Runs a tool over the parts of a batch, one after the other, and writes
 * each part's result files into the output folder; free of React.
 *
 * Why parts and not a refusal: a run takes at most `max_count` files, but a
 * run is one independent job (the tools that return one file per input, like
 * the renamer, lose nothing by being split), so a folder bigger than one run
 * is run in parts and the person says so with the button („In 3 Teilen
 * ausführen“). A part that fails stops the batch: the next would most likely
 * fail the same way (no credits, no connection) and cost again. What was
 * written stays, and the summary says which files were not run.
 */
import type { ResultFile } from "@/api/types";
import type { FilesBridge, SavedFile, ToolFolder, ToolFoldersBridge } from "@/platform/bridge";
import type { RunState } from "@/runs/runState";

/** Why a file was not processed or its result not written. */
export type ProblemReason =
  | { kind: "too_large"; maxBytes: number }
  | { kind: "link" }
  | { kind: "unreadable" }
  | { kind: "too_deep" }
  | { kind: "read_failed" }
  | { kind: "run_failed"; message: string }
  | { kind: "download_failed"; message: string }
  | { kind: "write_failed"; message: string }
  | { kind: "not_run"; why: "failed" | "canceled" };

export interface BatchProblem {
  name: string;
  reason: ProblemReason;
}

/** One run's worth of input. */
export interface BatchPart {
  /** Names shown if the part cannot be run. */
  names: string[];
  /** Reads the files; a file that cannot be read is a problem, not a stop. */
  load(): Promise<{ files: File[]; problems: BatchProblem[] }>;
}

export interface BatchProgress {
  part: number;
  parts: number;
  step: "reading" | "running" | "writing";
}

export interface BatchDeps {
  files: Pick<FilesBridge, "write">;
  folders: Pick<ToolFoldersBridge, "target">;
  /** Where result files go; `null`: nothing is written (the person saves as usual). */
  output: ToolFolder | null;
  /** Runs the tool on the part's files; resolves with how the run ended. */
  runPart(files: File[], part: number): Promise<RunState>;
  /** A result file's bytes, downloaded with the person's token. */
  resultBytes(file: ResultFile): Promise<Uint8Array>;
  /** The sentence for a failed download or write. */
  describeError(error: unknown): string;
  /** The sentence for a run that failed. */
  describeRun(state: RunState): string;
  onProgress(progress: BatchProgress): void;
  isCanceled(): boolean;
  /** Limit of one download, target or write; defaults to `STEP_TIMEOUT_MS`. */
  stepTimeoutMs?: number;
}

export interface BatchOutcome {
  written: SavedFile[];
  problems: BatchProblem[];
  parts: { total: number; done: number };
  /** Parts that ran but returned no file. */
  withoutFiles: number;
  canceled: boolean;
  /** The result texts of the parts, in order. */
  texts: string[];
  /** Credits the parts charged together; `null` when none said. */
  credits: number | null;
  /** The last part's final state, for the usual result view. */
  last: RunState | null;
}

/** How long one step that touches a file or downloads one may take before the batch calls it failed. */
export const STEP_TIMEOUT_MS = 120_000;

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject({ code: "timeout", message: "step timed out" }), ms);
  });
  return Promise.race([work, limit]).finally(() => clearTimeout(timer));
}

export async function runBatch(
  parts: readonly BatchPart[],
  deps: BatchDeps,
): Promise<BatchOutcome> {
  const outcome: BatchOutcome = {
    written: [],
    problems: [],
    parts: { total: parts.length, done: 0 },
    withoutFiles: 0,
    canceled: false,
    texts: [],
    credits: null,
    last: null,
  };
  let stopped: "failed" | "canceled" | null = null;

  for (const [index, part] of parts.entries()) {
    if (stopped === null && deps.isCanceled()) stopped = "canceled";
    if (stopped !== null) {
      for (const name of part.names) {
        outcome.problems.push({ name, reason: { kind: "not_run", why: stopped } });
      }
      continue;
    }
    const progress = { part: index + 1, parts: parts.length };
    deps.onProgress({ ...progress, step: "reading" });
    const loaded = await withTimeout(part.load(), deps.stepTimeoutMs ?? STEP_TIMEOUT_MS * 5);
    outcome.problems.push(...loaded.problems);
    // Canceled while reading: nothing of this part has been sent yet.
    if (deps.isCanceled()) {
      stopped = "canceled";
      const reported = new Set(loaded.problems.map((problem) => problem.name));
      for (const name of part.names) {
        if (!reported.has(name)) {
          outcome.problems.push({ name, reason: { kind: "not_run", why: stopped } });
        }
      }
      continue;
    }
    if (loaded.files.length === 0 && part.names.length > 0) {
      // Nothing of this part could be read: nothing to run.
      outcome.parts.done += 1;
      continue;
    }

    deps.onProgress({ ...progress, step: "running" });
    const state = await deps.runPart(loaded.files, index);
    outcome.last = state;
    if (state.creditsCharged !== null && Number.isFinite(Number(state.creditsCharged))) {
      outcome.credits = (outcome.credits ?? 0) + Number(state.creditsCharged);
    }
    if (state.phase !== "succeeded") {
      const canceled = state.phase === "canceled" || deps.isCanceled();
      stopped = canceled ? "canceled" : "failed";
      if (!canceled) {
        const message = deps.describeRun(state);
        for (const file of loaded.files) {
          outcome.problems.push({ name: file.name, reason: { kind: "run_failed", message } });
        }
      } else {
        for (const file of loaded.files) {
          outcome.problems.push({ name: file.name, reason: { kind: "not_run", why: "canceled" } });
        }
      }
      continue;
    }

    outcome.parts.done += 1;
    const result = state.result ?? { markdown: state.text, files: [] };
    if (result.markdown.trim() !== "") outcome.texts.push(result.markdown);
    if (result.files.length === 0) outcome.withoutFiles += 1;
    if (deps.output === null) continue;
    deps.onProgress({ ...progress, step: "writing" });
    for (const file of result.files) {
      try {
        const bytes = await withTimeout(
          deps.resultBytes(file),
          deps.stepTimeoutMs ?? STEP_TIMEOUT_MS,
        );
        const limit = deps.stepTimeoutMs ?? STEP_TIMEOUT_MS;
        const target = await withTimeout(deps.folders.target(deps.output, file.filename), limit);
        outcome.written.push(await withTimeout(deps.files.write(target, bytes), limit));
      } catch (error) {
        const message = deps.describeError(error);
        // A download that failed is told apart from a write that failed.
        const kind = isWriteError(error) ? "write_failed" : "download_failed";
        outcome.problems.push({ name: file.filename, reason: { kind, message } });
      }
    }
  }
  outcome.canceled = stopped === "canceled";
  return outcome;
}

function isWriteError(error: unknown): boolean {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? String((error as { code: unknown }).code)
      : "";
  return [
    "file_write_failed",
    "file_type_refused",
    "save_target_unknown",
    "tool_folder_unknown",
    "invalid_argument",
  ].includes(code);
}
