/**
 * Mock platform for dev and tests (Mock Service Worker).
 *
 * It follows the contract's behaviour where the UI depends on it: the error
 * envelope, 202 + `events_url` for runs, and SSE frames with ids and a final
 * `done`.
 */
import { delay, HttpResponse, http } from "msw";
import { MOCK_PLATFORM_URL } from "@/platform/browser";
import { categories, clientConfig, me, sampleAnswer, sampleRun, tools } from "./fixtures";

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

export function createHandlers(options: MockOptions = {}) {
  const base = options.baseUrl ?? MOCK_PLATFORM_URL;
  const frameDelayMs = options.frameDelayMs ?? 120;
  let nextRunId = 1;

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
        return HttpResponse.json(
          { success: false, error: "not_found", detail: "Dieses Werkzeug gibt es nicht." },
          { status: 404 },
        );
      }
      const run = sampleRun(`run-${nextRunId++}`, toolId);
      return HttpResponse.json(
        { success: true, run },
        { status: 202, headers: { Location: `/api/v1/runs/${run.id}/` } },
      );
    }),

    http.get(`${base}/api/v1/runs/:runId/events/`, ({ request }) => {
      if (!isAuthorized(request)) return unauthorized();
      const markdown = sampleAnswer.join("");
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

    http.post(`${base}/api/v1/runs/:runId/cancel/`, ({ params }) =>
      HttpResponse.json({
        success: true,
        run: { ...sampleRun(String(params.runId), "summary-v1"), status: "cancelled" },
      }),
    ),
  ];
}
