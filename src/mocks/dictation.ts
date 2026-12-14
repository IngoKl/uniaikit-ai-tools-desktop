/**
 * Mock of the two runs dictation starts through the platform (contract
 * 1.2.0, `getDictationConfig`): `transcription-v1` with the recording as a
 * WAV file, and `dictation-cleanup-v1` with the transcript as `text`. In the
 * app the native core starts them itself; here they model the wire for
 * tests and `npm run dev:mock`. Other `createRun` requests fall through to
 * the general handler. Spread into `createHandlers` (`handlers.ts`), before
 * the general run handlers.
 */
import { HttpResponse, http } from "msw";
import type { Run } from "@/api/types";

export const DICTATION_TRANSCRIPTION_TOOL = "transcription-v1";
export const DICTATION_CLEANUP_TOOL = "dictation-cleanup-v1";
/** What the mock's speech recognition „hears“. */
export const MOCK_TRANSCRIPT = "äh also das ist ein diktierter Testsatz";

/** The mock's cleanup: filler words out, a capital, a full stop. */
export function mockCleanup(text: string): string {
  const words = text
    .split(/\s+/)
    .filter((word) => word !== "" && !/^(äh|ähm|hm|also)$/i.test(word));
  const joined = words.join(" ");
  if (joined === "") return "";
  const sentence = joined.charAt(0).toLocaleUpperCase("de") + joined.slice(1);
  return /[.!?]$/.test(sentence) ? sentence : `${sentence}.`;
}

type Outcome =
  | { kind: "result"; markdown: string }
  | { kind: "error"; code: string; message: string };

function frames(outcome: Outcome): string {
  const list: [string, Record<string, unknown>][] = [
    ["status", { status: "running", phase: "preparing", filename: null }],
  ];
  if (outcome.kind === "result") {
    list.push(["result", { result: { markdown: outcome.markdown, files: [] } }]);
    list.push(["done", { status: "succeeded", credits_charged: "0.50", credit_balance: "99.50" }]);
  } else {
    list.push(["error", { code: outcome.code, message: outcome.message }]);
    list.push(["done", { status: "failed", credits_charged: null, credit_balance: null }]);
  }
  return [
    ": keepalive\n\n",
    ...list.map(
      ([type, data], index) =>
        `id: ${index + 1}\nevent: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`,
    ),
  ].join("");
}

function badRequest(detail: string) {
  return HttpResponse.json({ success: false, error: "invalid_input", detail }, { status: 400 });
}

export function dictationHandlers(
  base: string,
  isAuthorized: (request: Request) => boolean,
  unauthorized: () => Response,
) {
  let nextId = 1;
  const outcomes = new Map<string, Outcome>();

  const accept = (toolId: string, name: string, outcome: Outcome) => {
    const id = `dictation-run-${nextId++}`;
    outcomes.set(id, outcome);
    const run: Run = {
      id,
      kind: "tool",
      status: "queued",
      tool: { id: toolId, name },
      created_at: new Date().toISOString(),
      events_url: `/api/v1/runs/${id}/events/`,
      result: null,
      error: null,
    };
    return HttpResponse.json(
      { success: true, run },
      { status: 202, headers: { Location: `/api/v1/runs/${id}/` } },
    );
  };

  return [
    http.post(`${base}/api/v1/runs/`, async ({ request }) => {
      const form = await request.clone().formData();
      const toolId = form.get("tool_id");
      if (toolId !== DICTATION_TRANSCRIPTION_TOOL && toolId !== DICTATION_CLEANUP_TOOL) {
        return undefined;
      }
      if (!isAuthorized(request)) return unauthorized();
      // Not `instanceof File`: the test environment's File may be another realm's.
      const files = form.getAll("files").filter((part): part is File => typeof part !== "string");
      if (toolId === DICTATION_TRANSCRIPTION_TOOL) {
        const wav = files[0];
        if (files.length !== 1 || wav === undefined || !wav.name.endsWith(".wav")) {
          return badRequest("Bitte lade genau eine Audiodatei hoch.");
        }
        const header = new TextDecoder().decode((await wav.arrayBuffer()).slice(0, 4));
        if (header !== "RIFF") return badRequest("Die Audiodatei konnte nicht gelesen werden.");
        return accept(toolId, "Audio-Transkription (einfach)", {
          kind: "result",
          markdown: MOCK_TRANSCRIPT,
        });
      }
      const text = form.get("text");
      if (files.length > 0) return badRequest("Dieses Werkzeug nimmt keine Dateien an.");
      if (typeof text !== "string" || text.trim() === "") {
        return badRequest("Bitte gib einen Text ein.");
      }
      return accept(toolId, "Diktat glätten", { kind: "result", markdown: mockCleanup(text) });
    }),

    http.get(`${base}/api/v1/runs/:runId/events/`, ({ request, params }) => {
      const outcome = outcomes.get(String(params.runId));
      if (outcome === undefined) return undefined;
      if (!isAuthorized(request)) return unauthorized();
      return new HttpResponse(frames(outcome), {
        headers: {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache",
        },
      });
    }),
  ];
}

/** An error outcome for tests (`mockServer.use`): the wallet ran empty mid-run. */
export const INSUFFICIENT_CREDITS_FRAMES = frames({
  kind: "error",
  code: "insufficient_credits",
  message: "Dein Guthaben reicht nicht aus.",
});
