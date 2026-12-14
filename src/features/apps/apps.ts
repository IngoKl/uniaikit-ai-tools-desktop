/**
 * Data for the Apps view: the person's App Builder apps and those shared
 * with them (contract 1.2.0 `listApps`). Nothing of an app runs here; a
 * click opens its `web_url` in the system browser.
 */
import { useInfiniteQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { unwrap } from "@/api/client";
import type { ApiPaths } from "@/api/types";
import { useServices } from "@/app/services";

/** One page of `listApps`. */
export type AppPage =
  ApiPaths["/api/v1/apps/"]["get"]["responses"]["200"]["content"]["application/json"];
/** One app of the App Builder. */
export type BuilderApp = AppPage["apps"][number];

export const APPS_PAGE_SIZE = 30;
/** Typing pauses this long before the search goes to the server. */
export const APPS_SEARCH_DELAY_MS = 300;

export const appsKeys = {
  all: ["apps"] as const,
  list: (query: string) => ["apps", "list", query] as const,
};

/** The apps, page by page; `query` searches names and descriptions on the server. */
export function useApps(query: string) {
  const { api } = useServices();
  const q = query.trim().slice(0, 200);
  return useInfiniteQuery({
    queryKey: appsKeys.list(q),
    queryFn: ({ pageParam }) =>
      unwrap(
        api.GET("/api/v1/apps/", {
          params: {
            query: { limit: APPS_PAGE_SIZE, offset: pageParam, ...(q !== "" && { q }) },
          },
        }),
      ),
    initialPageParam: 0,
    getNextPageParam: (last) => {
      const next = last.offset + last.count;
      return last.count > 0 && next < last.total ? next : undefined;
    },
  });
}

export function useDebounced<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

/** The App Builder on the web („Meine Apps“), under the platform's web address. */
export function appBuilderUrl(webUrl: string): string {
  return `${webUrl.replace(/\/+$/, "")}/workshop/apps/`;
}
