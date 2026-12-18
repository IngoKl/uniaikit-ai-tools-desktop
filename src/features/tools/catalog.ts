import { useQuery } from "@tanstack/react-query";
import { unwrap } from "@/api/client";
import type { Tool } from "@/api/types";
import { queryKeys } from "@/app/queryClient";
import { useServices } from "@/app/services";

/** The page size the server allows at most (contract: `Limit`). */
const PAGE_SIZE = 100;

/** All tools the person may run on the desktop, with the filter categories. */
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
      return { tools, categories: first.categories };
    },
    staleTime: 5 * 60_000,
  });
}

export interface ToolFilter {
  query: string;
  category: string | null;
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
    if (filter.category !== null && tool.category !== filter.category) return false;
    if (words.length === 0) return true;
    const haystack = normalize([tool.name, tool.description, ...tool.tags].join(" "));
    return words.every((word) => haystack.includes(word));
  });
}
