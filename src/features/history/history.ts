/**
 * Data for the Verlauf view: the person's tool runs, newest first, and one
 * run with its result (contract: `listRuns`, `getRun`).
 */
import { useQuery } from "@tanstack/react-query";
import { unwrap } from "@/api/client";
import type { Run, Tool } from "@/api/types";
import { queryKeys } from "@/app/queryClient";
import { useServices } from "@/app/services";
import type { FieldValues } from "@/components/toolForm/model";
import { isRunActive, phaseOfStatus } from "@/runs/runState";

export const HISTORY_PAGE_SIZE = 20;

/** How often an unfinished run is asked for again while it is shown. */
const ACTIVE_RUN_POLL_MS = 3000;

/** Which runs the Verlauf lists: one tool's or every tool's, from `offset` on. Kept in the URL. */
export interface HistoryFilter {
  tool?: string;
  offset?: number;
}

/** Reads the filter from a route's search. */
export function historyFilter(search: Record<string, unknown>): HistoryFilter {
  const { tool, offset } = search;
  return {
    ...(typeof tool === "string" && tool !== "" && { tool }),
    ...(Number.isInteger(offset) && Number(offset) > 0 && { offset: Number(offset) }),
  };
}

/** One page of tool runs. The tool's previous page stays visible while the next loads. */
export function useRunPage({ tool, offset = 0 }: HistoryFilter) {
  const { api } = useServices();
  return useQuery({
    queryKey: queryKeys.runPage(tool ?? null, offset),
    queryFn: () =>
      unwrap(
        api.GET("/api/v1/runs/", {
          params: {
            query: {
              kind: "tool",
              limit: HISTORY_PAGE_SIZE,
              offset,
              ...(tool !== undefined && { tool_id: tool }),
            },
          },
        }),
      ),
    placeholderData: (page, query) => (query?.queryKey[2] === (tool ?? null) ? page : undefined),
  });
}

/** One run with its result; polled while the server still works on it. */
export function useRun(runId: string | undefined) {
  const { api } = useServices();
  return useQuery({
    queryKey: queryKeys.run(runId ?? ""),
    queryFn: async () =>
      (
        await unwrap(
          api.GET("/api/v1/runs/{run_id}/", { params: { path: { run_id: runId ?? "" } } }),
        )
      ).run,
    enabled: runId !== undefined,
    refetchInterval: (query) =>
      query.state.data && isRunActive(phaseOfStatus(query.state.data.status))
        ? ACTIVE_RUN_POLL_MS
        : false,
  });
}

/**
 * The field values of an earlier run for „Erneut ausführen“, limited to the
 * fields the tool has now: a field the server dropped since is not sent again.
 */
export function rerunValues(tool: Tool, run: Run): FieldValues {
  const previous = run.rerun?.fields ?? {};
  const known = new Set(tool.fields.map((field) => field.name));
  return Object.fromEntries(Object.entries(previous).filter(([name]) => known.has(name)));
}

/** „5. Dez. 2026, 15:12“ in the UI language. */
export function formatRunDate(iso: string, locale: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(date);
}
