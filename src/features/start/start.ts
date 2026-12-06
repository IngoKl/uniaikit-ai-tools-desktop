/**
 * Data for Start (spec: „Recent chats, recent results, and the tools used
 * most“). Everything comes from the person's runs and conversations on the
 * platform; the app keeps no usage statistics of its own.
 */
import { useQuery } from "@tanstack/react-query";
import { unwrap } from "@/api/client";
import type { Run, Tool } from "@/api/types";
import { queryKeys } from "@/app/queryClient";
import { useServices } from "@/app/services";

/** How many recent runs „most used“ is counted from. */
export const RECENT_RUN_COUNT = 50;
export const RECENT_RESULT_COUNT = 5;
export const MOST_USED_COUNT = 4;
export const RECENT_CHAT_COUNT = 5;

export function useRecentRuns() {
  const { api } = useServices();
  return useQuery({
    queryKey: queryKeys.recentRuns,
    queryFn: async () =>
      (
        await unwrap(
          api.GET("/api/v1/runs/", {
            params: { query: { kind: "tool", limit: RECENT_RUN_COUNT, offset: 0 } },
          }),
        )
      ).runs,
  });
}

export function useRecentConversations() {
  const { api } = useServices();
  return useQuery({
    queryKey: queryKeys.recentConversations,
    queryFn: async () =>
      (
        await unwrap(
          api.GET("/api/v1/conversations/", {
            params: { query: { limit: RECENT_CHAT_COUNT, offset: 0 } },
          }),
        )
      ).conversations,
  });
}

/**
 * The tools run most often among `runs` (newest first), among those still
 * offered on the desktop. A tie goes to the tool used more recently.
 */
export function mostUsedTools(runs: readonly Run[], tools: readonly Tool[], count: number): Tool[] {
  const uses = new Map<string, number>();
  for (const run of runs) {
    const id = run.tool?.id;
    if (id !== undefined) uses.set(id, (uses.get(id) ?? 0) + 1);
  }
  // Map keeps insertion order: the first use seen is the most recent one.
  const recency = [...uses.keys()];
  return tools
    .filter((tool) => uses.has(tool.id))
    .sort(
      (a, b) =>
        (uses.get(b.id) ?? 0) - (uses.get(a.id) ?? 0) ||
        recency.indexOf(a.id) - recency.indexOf(b.id),
    )
    .slice(0, count);
}
