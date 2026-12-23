// @vitest-environment node
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { networkError } from "./errors";
import { createHttp, type FetchLike } from "./http";
import { defaultBackoffMs, parseRunEvent, readRunEvents } from "./runEvents";
import type { RunEvent } from "./types";

const URL_ = "https://platform.test/api/v1/runs/r1/events";

function frame(id: number, type: string, data: Record<string, unknown>): string {
  return `id: ${id}\nevent: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
}

function sseResponse(chunks: string[], status = 200): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(body, { status, headers: { "Content-Type": "text/event-stream" } });
}

async function collect(iterable: AsyncIterable<RunEvent>): Promise<RunEvent[]> {
  const events: RunEvent[] = [];
  for await (const event of iterable) events.push(event);
  return events;
}

const noDelay = () => 0;

describe("parseRunEvent", () => {
  it("parses a known event", () => {
    expect(parseRunEvent("delta", '{"type":"delta","text":"Hallo"}')).toEqual({
      type: "delta",
      text: "Hallo",
    });
  });

  it("skips unknown event types (open set)", () => {
    expect(parseRunEvent("plan", '{"type":"plan","steps":[]}')).toBeNull();
  });

  it("reads a tool request and an approval request", () => {
    const request = parseRunEvent(
      "tool_request",
      JSON.stringify({
        call_id: "c1",
        tool: "list_files",
        grant: "g1",
        args: {},
        timeout_seconds: 30,
      }),
    );
    expect(request).toMatchObject({ type: "tool_request", call_id: "c1", grant: "g1" });
    // Without its arguments the request cannot be run: skipped.
    expect(
      parseRunEvent("tool_request", '{"call_id":"c1","tool":"list_files","grant":"g1"}'),
    ).toBeNull();

    const approval = parseRunEvent(
      "approval_request",
      JSON.stringify({
        proposal: {
          id: "p1",
          summary: "Der Chat möchte „Übersicht.md“ speichern.",
          tool: "write_file",
          effect: "write",
          params: { path: "Übersicht.md", content: "# Übersicht" },
        },
      }),
    );
    expect(approval).toMatchObject({ type: "approval_request", proposal: { id: "p1" } });
    expect(parseRunEvent("approval_request", '{"proposal":{"id":"p1"}}')).toBeNull();
  });

  it("skips frames that are not JSON objects or miss required fields", () => {
    expect(parseRunEvent("delta", "not json")).toBeNull();
    expect(parseRunEvent("delta", "[1,2]")).toBeNull();
    expect(parseRunEvent("delta", '{"type":"delta"}')).toBeNull();
    expect(parseRunEvent("error", '{"type":"error","message":"x"}')).toBeNull();
  });

  it("falls back to the payload type when the frame has no event name", () => {
    expect(parseRunEvent(undefined, '{"type":"notice","message":"Hinweis"}')).toEqual({
      type: "notice",
      message: "Hinweis",
    });
  });
});

describe("readRunEvents", () => {
  it("yields events in order and stops after done", async () => {
    const http: FetchLike = vi.fn(async () =>
      sseResponse([
        frame(1, "status", { status: "running", phase: "thinking" }),
        frame(2, "delta", { text: "Hal" }),
        frame(3, "delta", { text: "lo" }),
        frame(4, "result", { result: { markdown: "Hallo", files: [] } }),
        frame(5, "done", { status: "succeeded" }),
        frame(6, "delta", { text: "after done" }),
      ]),
    );

    const events = await collect(readRunEvents({ http, url: URL_ }));

    expect(events.map((e) => e.type)).toEqual(["status", "delta", "delta", "result", "done"]);
    expect(http).toHaveBeenCalledTimes(1);
  });

  it("handles frames split across chunks", async () => {
    const whole =
      frame(1, "delta", { text: "geteilt" }) + frame(2, "done", { status: "succeeded" });
    const http: FetchLike = async () =>
      sseResponse([whole.slice(0, 7), whole.slice(7, 30), whole.slice(30)]);

    const events = await collect(readRunEvents({ http, url: URL_ }));

    expect(events[0]).toEqual({ type: "delta", text: "geteilt" });
  });

  it("reconnects with Last-Event-ID after a dropped connection", async () => {
    const requests: Request[] = [];
    const responses = [
      sseResponse([frame(1, "delta", { text: "A" }), frame(2, "delta", { text: "B" })]),
      sseResponse([frame(3, "delta", { text: "C" }), frame(4, "done", { status: "succeeded" })]),
    ];
    const http: FetchLike = async (request) => {
      requests.push(request);
      const next = responses.shift();
      if (next === undefined) throw new Error("unexpected request");
      return next;
    };

    const events = await collect(readRunEvents({ http, url: URL_, backoffMs: noDelay }));

    expect(
      events.filter((e) => e.type === "delta").map((e) => (e.type === "delta" ? e.text : "")),
    ).toEqual(["A", "B", "C"]);
    expect(requests[0]?.headers.get("Last-Event-ID")).toBeNull();
    expect(requests[1]?.headers.get("Last-Event-ID")).toBe("2");
  });

  it("reconnects with Last-Event-ID when the body breaks off mid-read", async () => {
    const encoder = new TextEncoder();
    const broken = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(frame(1, "delta", { text: "A" })));
      },
      pull(controller) {
        controller.error(new TypeError("connection reset"));
      },
    });
    const requests: Request[] = [];
    const responses = [
      new Response(broken, { status: 200, headers: { "Content-Type": "text/event-stream" } }),
      sseResponse([frame(2, "delta", { text: "B" }), frame(3, "done", { status: "succeeded" })]),
    ];
    const http: FetchLike = async (request) => {
      requests.push(request);
      const next = responses.shift();
      if (next === undefined) throw new Error("unexpected request");
      return next;
    };

    const events = await collect(readRunEvents({ http, url: URL_, backoffMs: noDelay }));

    expect(events.map((e) => e.type)).toEqual(["delta", "delta", "done"]);
    expect(requests[1]?.headers.get("Last-Event-ID")).toBe("1");
  });

  it("resumes when the core cannot refresh the token for a moment", async () => {
    const responses = [
      sseResponse([frame(1, "delta", { text: "A" })]),
      sseResponse([frame(2, "done", { status: "succeeded" })]),
    ];
    const http = createHttp({
      clientHeader: "desktop/1.0.0 (test; caps=)",
      getLocale: () => "de",
      fetch: async () => responses.shift() ?? new Response(null, { status: 404 }),
      tokens: {
        getAccessToken: vi
          .fn(async () => "token")
          .mockResolvedValueOnce("token")
          .mockRejectedValueOnce({ code: "network_error", message: "for the log" }),
        refreshAccessToken: async () => null,
      },
    });

    const events = await collect(readRunEvents({ http, url: URL_, backoffMs: noDelay }));

    expect(events.map((e) => e.type)).toEqual(["delta", "done"]);
  });

  it("does not retry a programming error outside reading the stream", async () => {
    // Not a stream: setting up the frame reader throws a TypeError of its own.
    const notAResponse = { ok: true, status: 200, body: {} } as unknown as Response;
    const http: FetchLike = vi.fn(async () => notAResponse);

    await expect(
      collect(readRunEvents({ http, url: URL_, backoffMs: noDelay })),
    ).rejects.toBeInstanceOf(TypeError);
    expect(http).toHaveBeenCalledTimes(1);
  });

  it("resumes at once after the server's time limit closes a quiet stream", async () => {
    let clock = 0;
    const sleeps = vi.fn(() => 0);
    const responses = [
      () => {
        clock += 120_000; // a long, silent connection, then a clean close
        return sseResponse([]);
      },
      () => sseResponse([frame(1, "done", { status: "succeeded" })]),
    ];
    const http: FetchLike = async () => {
      const next = responses.shift();
      if (next === undefined) throw new Error("unexpected request");
      return next();
    };

    const events = await collect(
      readRunEvents({ http, url: URL_, backoffMs: sleeps, now: () => clock, maxReconnects: 0 }),
    );

    expect(events.map((e) => e.type)).toEqual(["done"]);
    expect(sleeps).not.toHaveBeenCalled();
  });

  it.each([
    ["with an error", () => new Response("", { status: 503 }), "server_error"],
    ["with a stream that ends at once", () => sseResponse([]), "network_error"],
  ])("gives up on a platform that keeps answering %s", async (_how, answer, code) => {
    const http: FetchLike = vi.fn(async () => answer());

    await expect(
      collect(readRunEvents({ http, url: URL_, maxReconnects: 2, backoffMs: noDelay })),
    ).rejects.toMatchObject({ code });
    expect(http).toHaveBeenCalledTimes(3);
  });

  it("waits for the network as long as it takes, then goes on where it was", async () => {
    let attempts = 0;
    const requests: Request[] = [];
    const http: FetchLike = async (request) => {
      requests.push(request);
      attempts += 1;
      if (attempts === 1) return sseResponse([frame(1, "delta", { text: "A" })]);
      // The reader always gets the wrapped fetch from createHttp, which turns
      // failures into network ApiErrors.
      if (attempts <= 12) throw networkError(new TypeError("offline"));
      return sseResponse([
        frame(2, "delta", { text: "B" }),
        frame(3, "done", { status: "succeeded" }),
      ]);
    };
    const onConnection = vi.fn();

    const events = await collect(
      readRunEvents({ http, url: URL_, backoffMs: noDelay, onConnection }),
    );

    expect(events.map((e) => e.type)).toEqual(["delta", "delta", "done"]);
    expect(requests.at(-1)?.headers.get("Last-Event-ID")).toBe("1");
    expect(onConnection.mock.calls).toEqual([[true], [false]]);
  });

  it("makes no fuss about a connection that is back at the first try", async () => {
    const responses = [
      sseResponse([frame(1, "delta", { text: "A" })]),
      sseResponse([frame(2, "done", { status: "succeeded" })]),
    ];
    const http: FetchLike = async () => responses.shift() ?? sseResponse([]);
    const onConnection = vi.fn();
    await collect(readRunEvents({ http, url: URL_, backoffMs: noDelay, onConnection }));
    expect(onConnection).not.toHaveBeenCalled();
  });

  it("tries again at once when the network is back", async () => {
    const network = new EventTarget();
    vi.stubGlobal("window", network);
    onTestFinished(() => void vi.unstubAllGlobals());
    const http = vi
      .fn<FetchLike>()
      .mockRejectedValueOnce(networkError(new TypeError("offline")))
      .mockResolvedValueOnce(sseResponse([frame(1, "done", { status: "succeeded" })]));

    const reading = collect(readRunEvents({ http, url: URL_, backoffMs: () => 3_600_000 }));
    await vi.waitFor(() => expect(http).toHaveBeenCalledTimes(1));
    network.dispatchEvent(new Event("online"));

    expect((await reading).map((e) => e.type)).toEqual(["done"]);
  });

  it("waits longer after each failure, half a minute at most", () => {
    expect([1, 2, 3, 6, 7, 50].map(defaultBackoffMs)).toEqual([
      500, 1000, 2000, 16_000, 30_000, 30_000,
    ]);
  });

  it("waits out a 429 for its Retry-After, then reads the stream", async () => {
    const http: FetchLike = vi
      .fn<FetchLike>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: false,
            error: "too_many_streams",
            detail: "Auf diesem Gerät sind schon zu viele Läufe geöffnet.",
          }),
          { status: 429, headers: { "Retry-After": "7" } },
        ),
      )
      .mockResolvedValueOnce(sseResponse([frame(1, "done", { status: "succeeded" })]));
    const retryAfterMs = vi.fn(() => 0);

    const events = await collect(
      readRunEvents({ http, url: URL_, backoffMs: noDelay, retryAfterMs }),
    );

    expect(events).toEqual([{ type: "done", status: "succeeded" }]);
    expect(retryAfterMs).toHaveBeenCalledWith(7);
    expect(http).toHaveBeenCalledTimes(2);
  });

  it("does not retry client errors such as 404", async () => {
    const http: FetchLike = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ success: false, error: "not_found", detail: "Nicht gefunden" }),
          {
            status: 404,
          },
        ),
    );

    await expect(
      collect(readRunEvents({ http, url: URL_, backoffMs: noDelay })),
    ).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    });
    expect(http).toHaveBeenCalledTimes(1);
  });

  it("stops when aborted", async () => {
    const controller = new AbortController();
    const http: FetchLike = async () => sseResponse([frame(1, "delta", { text: "A" })]);
    const iterator = readRunEvents({
      http,
      url: URL_,
      signal: controller.signal,
      backoffMs: () => 10_000,
    });

    const first = await iterator.next();
    expect(first.value).toEqual({ type: "delta", text: "A" });
    const pending = iterator.next();
    controller.abort(new DOMException("stop", "AbortError"));

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });
});
