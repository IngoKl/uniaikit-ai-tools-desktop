import { useQuery } from "@tanstack/react-query";
import { unwrap } from "@/api/client";
import type { Activity, Tool } from "@/api/types";
import { queryKeys } from "@/app/queryClient";
import { useServices } from "@/app/services";

/** The page size the server allows at most (contract: `Limit`). */
const PAGE_SIZE = 100;

/**
 * What the catalog sorts by: the web catalog's activities (`Tool.activity`),
 * or the technical type (`Tool.category`) on a platform before contract 0.7.0,
 * which sends no activities.
 */
export type GroupBy = "activity" | "category";

/** A filter chip: an activity, or a technical type. */
export type ToolGroupChip = Pick<Activity, "id" | "label">;

/** All tools the person may run on the desktop, with the chips to sort them by. */
export function useToolCatalog() {
  const { api } = useServices();
  return useQuery({
    queryKey: queryKeys.tools,
    queryFn: async () => {
      const first = await unwrap(
        api.GET("/api/v1/tools/", {
          params: { query: { surface: "desktop", limit: PAGE_SIZE, offset: 0 } },
        }),
      );
      const tools = [...first.tools];
      while (tools.length < first.total) {
        const page = await unwrap(
          api.GET("/api/v1/tools/", {
            params: { query: { surface: "desktop", limit: PAGE_SIZE, offset: tools.length } },
          }),
        );
        if (page.tools.length === 0) break;
        tools.push(...page.tools);
      }
      const groupBy: GroupBy = first.activities === undefined ? "category" : "activity";
      const chips = first.activities ?? first.categories;
      const groups: ToolGroupChip[] = chips.map(({ id, label }) => ({ id, label }));
      return { tools, groups, groupBy };
    },
    staleTime: 5 * 60_000,
    // Never dropped: an open tool page is found again even while the platform cannot be reached.
    gcTime: Number.POSITIVE_INFINITY,
  });
}

/** The chip a tool belongs to, or null for a tool in none (an own tool, say). */
export function toolGroup(tool: Tool, groupBy: GroupBy): string | null {
  return groupBy === "activity" ? (tool.activity ?? null) : tool.category;
}

export interface ToolFilter {
  query: string;
  /** The chip's id; null shows every tool. */
  group: string | null;
  groupBy: GroupBy;
}

function normalize(text: string): string {
  return text
    .toLocaleLowerCase("de")
    .normalize("NFKD")
    .replace(/\p{Diacritic}/gu, "");
}

/** Search by name, description and tags; every word must match somewhere. */
export function filterTools(tools: readonly Tool[], filter: ToolFilter): Tool[] {
  const words = normalize(filter.query).split(/\s+/).filter(Boolean);
  return tools.filter((tool) => {
    if (filter.group !== null && toolGroup(tool, filter.groupBy) !== filter.group) return false;
    if (words.length === 0) return true;
    const haystack = normalize([tool.name, tool.description, ...tool.tags].join(" "));
    return words.every((word) => haystack.includes(word));
  });
}

/** One section of the catalog: a chip's tools, or (chip null) the rest. */
export interface ToolSection {
  chip: ToolGroupChip | null;
  tools: Tool[];
}

/**
 * *tools* in sections, in the chips' order, each tool in the server's order;
 * tools of no chip come last. Empty sections are left out.
 */
export function sectionTools(
  tools: readonly Tool[],
  chips: readonly ToolGroupChip[],
  groupBy: GroupBy,
): ToolSection[] {
  const known = new Set(chips.map((chip) => chip.id));
  const sections: ToolSection[] = chips.map((chip) => ({
    chip,
    tools: tools.filter((tool) => toolGroup(tool, groupBy) === chip.id),
  }));
  const rest = tools.filter((tool) => {
    const group = toolGroup(tool, groupBy);
    return group === null || !known.has(group);
  });
  sections.push({ chip: null, tools: rest });
  return sections.filter((section) => section.tools.length > 0);
}
