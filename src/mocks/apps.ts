/**
 * Mock of `listApps` (contract 1.2.0): the person's own apps (a draft
 * among them), then apps shared with them; `q` matches every word in the
 * name or description; paged like the other lists; every page names the
 * App Builder on the web (`builder_url`). Spread into
 * `createHandlers` (`handlers.ts`).
 */
import { HttpResponse, http } from "msw";
import type { BuilderApp } from "@/api/types";
import { MOCK_PLATFORM_URL } from "@/platform/browser";

export const builderApps: BuilderApp[] = [
  {
    id: "7d0c1c52-0b55-4c39-9d1f-1f8c3a2e8a01",
    name: "Vokabeltrainer Englisch",
    description: "Übt Vokabeln aus Unit 3 mit Karteikarten und einem kleinen Quiz.",
    owner_name: "Dana Beispiel",
    shared: false,
    published: true,
    updated_at: "2026-12-10T09:30:00Z",
    web_url: "https://platform.mock/workshop/apps/7d0c1c52-0b55-4c39-9d1f-1f8c3a2e8a01/",
  },
  {
    id: "1b2f8e9a-6c0d-4e57-8a3b-5d2c7f1e9b02",
    name: "Bruchrechnen-Spiel",
    description: "",
    owner_name: "Dana Beispiel",
    shared: false,
    published: false,
    updated_at: "2026-12-09T15:00:00Z",
    web_url: "https://platform.mock/workshop/apps/1b2f8e9a-6c0d-4e57-8a3b-5d2c7f1e9b02/edit/",
  },
  {
    id: "c4a7e3d1-2f9b-4b68-9e0a-3a6d8c5b1f03",
    name: "Periodensystem entdecken",
    description: "Ein interaktives Periodensystem mit Steckbriefen zu jedem Element.",
    owner_name: "Sam Muster",
    shared: true,
    published: true,
    updated_at: "2026-12-01T11:00:00Z",
    web_url: "https://platform.mock/workshop/apps/c4a7e3d1-2f9b-4b68-9e0a-3a6d8c5b1f03/",
  },
];

function matches(app: BuilderApp, query: string): boolean {
  const text = `${app.name} ${app.description}`.toLocaleLowerCase("de");
  return query
    .toLocaleLowerCase("de")
    .split(/\s+/)
    .filter((word) => word !== "")
    .every((word) => text.includes(word));
}

function numberParam(url: URL, name: string, fallback: number): number {
  const value = Number(url.searchParams.get(name));
  return Number.isInteger(value) && value >= 0 ? value : fallback;
}

export function appsHandlers(
  base: string,
  isAuthorized: (request: Request) => boolean,
  unauthorized: () => Response,
) {
  return [
    http.get(`${base}/api/v1/apps/`, ({ request }) => {
      if (!isAuthorized(request)) return unauthorized();
      const url = new URL(request.url);
      const q = url.searchParams.get("q") ?? "";
      const limit = Math.min(numberParam(url, "limit", 20) || 20, 100);
      const offset = numberParam(url, "offset", 0);
      const matching = builderApps.filter((app) => matches(app, q));
      const apps = matching.slice(offset, offset + limit);
      return HttpResponse.json({
        success: true,
        total: matching.length,
        count: apps.length,
        limit,
        offset,
        apps,
        builder_url: `${MOCK_PLATFORM_URL}/workshop/apps/`,
      });
    }),
  ];
}
