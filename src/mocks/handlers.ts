/**
 * Mock platform for dev and tests (Mock Service Worker).
 *
 * It follows the contract's behaviour where the UI depends on it: the error
 * envelope, 202 + `events_url` for runs, and SSE frames with ids and a final
 * `done`.
 */
import { delay, HttpResponse, http } from "msw";
import type { Run } from "@/api/types";
import { MOCK_PLATFORM_URL } from "@/platform/browser";
import {
  categories,
  clientConfig,
  historyRuns,
  me,
  sampleAnswer,
  sampleRun,
  tools,
} from "./fixtures";

export interface MockOptions {
  baseUrl?: string;
  /** Delay between streamed frames; 0 in tests. */
  frameDelayMs?: number;
}

function sseFrames(
  frames: [string, Record<string, unknown>][],
  frameDelayMs: number,
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    async start(controller) {
      let id = 0;
      for (const [type, data] of frames) {
        id += 1;
        if (frameDelayMs > 0) await delay(frameDelayMs);
        controller.enqueue(
          encoder.encode(
            `id: ${id}\nevent: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`,
          ),
        );
      }
      controller.close();
    },
  });
}

function unauthorized() {
  return HttpResponse.json(
    { success: false, error: "unauthorized", detail: "Bitte melde Dich an." },
    { status: 401, headers: { "WWW-Authenticate": 'Bearer realm="uniaikit"' } },
  );
}

function isAuthorized(request: Request): boolean {
  return request.headers.get("Authorization")?.startsWith("Bearer ") ?? false;
}

function notFound(detail: string) {
  return HttpResponse.json({ success: false, error: "not_found", detail }, { status: 404 });
}

function pageParam(url: URL, name: string, fallback: number): number {
  const value = Number.parseInt(url.searchParams.get(name) ?? "", 10);
  return Number.isNaN(value) || value < 0 ? fallback : value;
}

export function createHandlers(options: MockOptions = {}) {
  const base = options.baseUrl ?? MOCK_PLATFORM_URL;
  const frameDelayMs = options.frameDelayMs ?? 120;
  let nextRunId = 1;
  // The person's runs, as the server keeps them; newest first.
  const runs: Run[] = historyRuns();
  const findRun = (id: string) => runs.find((run) => run.id === id);
  const updateRun = (id: string, change: Partial<Run>) => {
    const index = runs.findIndex((run) => run.id === id);
    const current = runs[index];
    if (current !== undefined) runs[index] = { ...current, ...change };
  };

  return [
    http.get(`${base}/api/v1/client/config/`, () => HttpResponse.json(clientConfig)),

    http.get(`${base}/api/v1/me/`, ({ request }) =>
      isAuthorized(request) ? HttpResponse.json(me) : unauthorized(),
    ),

    http.get(`${base}/api/v1/tools/`, ({ request }) => {
      if (!isAuthorized(request)) return unauthorized();
      return HttpResponse.json({
        success: true,
        total: tools.length,
        count: tools.length,
        limit: 50,
        offset: 0,
        tools,
        categories,
      });
    }),

    http.post(`${base}/api/v1/runs/`, async ({ request }) => {
      if (!isAuthorized(request)) return unauthorized();
      const form = await request.formData();
      const toolId = form.get("tool_id");
      if (typeof toolId !== "string" || !tools.some((t) => t.id === toolId)) {
        return notFound("Dieses Werkzeug gibt es nicht.");
      }
      const fields = form.get("fields");
      const files = form.getAll("files").filter((part): part is File => part instanceof File);
      const run: Run = {
        ...sampleRun(`run-${nextRunId++}`, toolId),
        input_filenames: files.map((file) => file.name),
        rerun: { fields: fields instanceof Blob ? JSON.parse(await fields.text()) : {} },
      };
      runs.unshift(run);
      return HttpResponse.json(
        { success: true, run },
        { status: 202, headers: { Location: `/api/v1/runs/${run.id}/` } },
      );
    }),

    http.get(`${base}/api/v1/runs/`, ({ request }) => {
      if (!isAuthorized(request)) return unauthorized();
      const url = new URL(request.url);
      const kind = url.searchParams.get("kind");
      const limit = Math.min(pageParam(url, "limit", 20) || 20, 100);
      const offset = pageParam(url, "offset", 0);
      const matching = runs.filter((run) => kind === null || run.kind === kind);
      const page = matching.slice(offset, offset + limit).map((run) => ({ ...run, result: null }));
      return HttpResponse.json({
        success: true,
        total: matching.length,
        count: page.length,
        limit,
        offset,
        runs: page,
      });
    }),

    http.get(`${base}/api/v1/runs/:runId/`, ({ request, params }) => {
      if (!isAuthorized(request)) return unauthorized();
      const run = findRun(String(params.runId));
      return run
        ? HttpResponse.json({ success: true, run })
        : notFound("Diesen Lauf gibt es nicht.");
    }),

    http.get(`${base}/api/v1/runs/:runId/events/`, ({ request, params }) => {
      if (!isAuthorized(request)) return unauthorized();
      const markdown = sampleAnswer.join("");
      // The mock decides the outcome up front; Verlauf sees it once the stream is served.
      updateRun(String(params.runId), {
        status: "succeeded",
        finished_at: new Date().toISOString(),
        credits_charged: "1.00",
        result: { markdown, suggested_filename: "Zusammenfassung", files: [] },
      });
      const frames: [string, Record<string, unknown>][] = [
        ["status", { status: "running", phase: "preparing", filename: null }],
        ["status", { status: "running", phase: "thinking", filename: null }],
        ...sampleAnswer.map((text): [string, Record<string, unknown>] => ["delta", { text }]),
        ["result", { result: { markdown, suggested_filename: "Zusammenfassung", files: [] } }],
        ["done", { status: "succeeded", credits_charged: "1.00", credit_balance: "119.00" }],
      ];
      return new HttpResponse(sseFrames(frames, frameDelayMs), {
        headers: {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache",
        },
      });
    }),

    http.get(`${base}/api/v1/runs/:runId/files/:fileId/`, ({ request, params }) => {
      if (!isAuthorized(request)) return unauthorized();
      const file = findRun(String(params.runId))?.result?.files.find(
        (candidate) => candidate.id === params.fileId,
      );
      if (file === undefined) return notFound("Diese Datei gibt es nicht mehr.");
      // Not a real .docx; enough for the mock to hand over bytes.
      return new HttpResponse(new TextEncoder().encode(`mock ${file.filename}`), {
        headers: { "Content-Type": file.content_type },
      });
    }),

    http.post(`${base}/api/v1/runs/:runId/cancel/`, ({ params }) => {
      const id = String(params.runId);
      updateRun(id, { status: "cancelled", result: null, credits_charged: null });
      return HttpResponse.json({
        success: true,
        run: findRun(id) ?? { ...sampleRun(id, "summary-v1"), status: "cancelled" },
      });
    }),
  ];
}
