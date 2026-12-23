import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { networkError } from "@/api/errors";
import type { Run } from "@/api/types";
import { queryKeys } from "@/app/queryClient";
import { type Services, ServicesProvider } from "@/app/services";
import { type StreamedRunOptions, useStreamedRun } from "./useStreamedRun";

const PLATFORM = "https://platform.test";

const run = { id: "r1", events_url: "/api/v1/runs/r1/events/" } as Run;

function frame(id: number, type: string, data: Record<string, unknown>): string {
  return `id: ${id}\nevent: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
}

const TOOL_REQUEST = frame(1, "tool_request", {
  call_id: "c1",
  tool: "list_files",
  grant: "g1",
  args: {},
});
const CANCELED =
  frame(8, "error", { code: "canceled", message: "Abgebrochen." }) +
  frame(9, "done", { status: "canceled" });

/** A stream that stays open until the request is aborted, like a long run's. */
function openStream(frames = "") {
  const encoder = new TextEncoder();
  let body: ReadableStreamDefaultController<Uint8Array> | undefined;
  const http = vi.fn<Services["http"]>(async (request) => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        body = controller;
        controller.enqueue(encoder.encode(frames));
        request.signal.addEventListener("abort", () => controller.error(request.signal.reason));
      },
    });
    return new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream" } });
  });
  return { http, send: (more: string) => body?.enqueue(encoder.encode(more)) };
}

/** An event stream the platform refuses. */
const refusing = (status: number, error: string, detail: string) =>
  vi.fn<Services["http"]>(
    async () => new Response(JSON.stringify({ success: false, error, detail }), { status }),
  );

/** The request that starts a run, held until the platform answers it. */
function heldRequest() {
  let signal: AbortSignal | undefined;
  let answer: { accept: (value: Run) => void; refuse: (error: unknown) => void } | undefined;
  return {
    begin: (given: AbortSignal) =>
      new Promise<Run>((resolve, reject) => {
        signal = given;
        answer = { accept: resolve, refuse: reject };
        given.addEventListener("abort", () => reject(given.reason));
      }),
    aborted: () => signal?.aborted,
    accept: () => answer?.accept(run),
    refuse: (error: unknown) => answer?.refuse(error),
  };
}

type Answer = { data?: unknown; error?: unknown; response: Response };

function setup(options: StreamedRunOptions = {}, http: Services["http"] = openStream().http) {
  const queryClient = new QueryClient();
  const invalidate = vi.spyOn(queryClient, "invalidateQueries");
  const post = vi.fn(
    async (_path: string, _init: unknown): Promise<Answer> => ({
      data: { success: true, run },
      response: new Response(null, { status: 200 }),
    }),
  );
  const services = {
    http,
    api: { POST: post },
    appInfo: { platformUrl: PLATFORM },
  } as unknown as Services;
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <ServicesProvider services={services}>{children}</ServicesProvider>
    </QueryClientProvider>
  );
  const hook = renderHook(() => useStreamedRun(options), { wrapper });
  /** Starts a run; the promise it answers is for the end of the run. */
  const start = (begin: (signal: AbortSignal) => Promise<Run> = async () => run) => {
    let ended: Promise<unknown> = Promise.resolve();
    act(() => {
      ended = hook.result.current.start(begin);
    });
    return { ended };
  };
  const refreshed = () => invalidate.mock.calls.map(([filters]) => filters?.queryKey);
  return { ...hook, post, start, refreshed };
}

const CANCEL = ["/api/v1/runs/{run_id}/cancel/", { params: { path: { run_id: "r1" } } }] as const;

describe("leaving the view", () => {
  it("refreshes balance and run list when it is left mid-run", async () => {
    const { result, unmount, start, refreshed } = setup();
    const { ended } = start();
    await waitFor(() => expect(result.current.state.runId).toBe("r1"));

    unmount();
    await ended;

    expect(refreshed()).toContainEqual(queryKeys.runs);
    expect(refreshed()).toContainEqual(queryKeys.me);
  });

  it("lets the request that starts the run through, and then reads nothing", async () => {
    const { http } = openStream();
    const { unmount, start, refreshed } = setup({}, http);
    const request = heldRequest();
    const { ended } = start(request.begin);

    unmount();
    expect(request.aborted()).toBe(false);
    request.accept();
    await ended;

    expect(refreshed()).toContainEqual(queryKeys.runs);
    expect(refreshed()).toContainEqual(queryKeys.me);
    expect(http).not.toHaveBeenCalled();
  });

  it("refreshes nothing when that request fails", async () => {
    const { unmount, start, refreshed } = setup();
    const request = heldRequest();
    const { ended } = start(request.begin);

    unmount();
    request.refuse(networkError(new TypeError("offline")));
    await ended;

    expect(refreshed()).toEqual([]);
  });

  it("aborts the request when the run is put away instead", async () => {
    const { result, start, refreshed } = setup();
    const request = heldRequest();
    const { ended } = start(request.begin);

    act(() => result.current.reset());
    await ended;

    expect(request.aborted()).toBe(true);
    expect(result.current.state.phase).toBe("idle");
    expect(refreshed()).toEqual([]);
  });
});

describe("stopping a run", () => {
  it("waits for the platform to say that it is over", async () => {
    const stream = openStream();
    const { result, post, start } = setup({}, stream.http);
    const { ended } = start();
    await waitFor(() => expect(result.current.state.runId).toBe("r1"));

    await act(() => result.current.cancel());
    expect(post).toHaveBeenCalledExactlyOnceWith(...CANCEL);
    expect(result.current.state).toMatchObject({ phase: "queued", canceling: true });

    await act(async () => {
      stream.send(CANCELED);
      await ended;
    });
    expect(result.current.state).toMatchObject({ phase: "canceled", canceling: false });
  });

  it("stops a run the platform takes only after Stop was pressed", async () => {
    const stream = openStream(CANCELED);
    const { result, post, start } = setup({}, stream.http);
    const request = heldRequest();
    const { ended } = start(request.begin);

    await act(() => result.current.cancel());
    // Nothing is canceled yet: the platform may have taken the run already.
    expect(result.current.state).toMatchObject({ phase: "starting", canceling: true });
    expect(request.aborted()).toBe(false);
    expect(post).not.toHaveBeenCalled();

    await act(async () => {
      request.accept();
      await ended;
    });
    expect(post).toHaveBeenCalledExactlyOnceWith(...CANCEL);
    expect(result.current.state.phase).toBe("canceled");
  });

  it("stops it also when the view is gone by then", async () => {
    const { result, unmount, post, start } = setup();
    const request = heldRequest();
    const { ended } = start(request.begin);

    await act(() => result.current.cancel());
    unmount();
    request.accept();
    await ended;

    expect(post).toHaveBeenCalledExactlyOnceWith(...CANCEL);
  });

  it("has nothing to stop when the request fails", async () => {
    const { result, post, start } = setup();
    const request = heldRequest();
    const { ended } = start(request.begin);

    await act(() => result.current.cancel());
    await act(async () => {
      request.refuse(networkError(new TypeError("offline")));
      await ended;
    });

    expect(result.current.state).toMatchObject({ phase: "canceled", error: null });
    expect(post).not.toHaveBeenCalled();
  });

  it("keeps a run it could not stop, so that it can be stopped again", async () => {
    const { result, post, start } = setup();
    start();
    await waitFor(() => expect(result.current.state.runId).toBe("r1"));

    post.mockRejectedValueOnce(networkError(new TypeError("offline")));
    await act(() => result.current.cancel());
    expect(result.current.state).toMatchObject({
      phase: "queued",
      error: null,
      canceling: false,
      cancelError: { code: "network_error" },
    });

    await act(() => result.current.cancel());
    expect(post).toHaveBeenCalledTimes(2);
    expect(result.current.state).toMatchObject({ canceling: true, cancelError: null });
  });

  it("follows a run that Stop came too early for and could not reach", async () => {
    const stream = openStream(frame(1, "delta", { text: "Hallo" }));
    const { result, post, start } = setup({}, stream.http);
    const request = heldRequest();
    start(request.begin);
    post.mockRejectedValueOnce(networkError(new TypeError("offline")));

    await act(() => result.current.cancel());
    act(() => request.accept());

    await waitFor(() => expect(result.current.state.text).toBe("Hallo"));
    expect(result.current.state).toMatchObject({
      phase: "running",
      canceling: false,
      cancelError: { code: "network_error" },
    });
  });

  it("says nothing about a run that cannot be stopped", async () => {
    const { result, post, start } = setup();
    start();
    await waitFor(() => expect(result.current.state.runId).toBe("r1"));

    post.mockResolvedValueOnce({
      error: { success: false, error: "run_not_cancelable", detail: "Das geht hier nicht." },
      response: new Response(null, { status: 409 }),
    });
    await act(() => result.current.cancel());

    expect(result.current.state).toMatchObject({
      phase: "queued",
      canceling: false,
      cancelError: null,
    });
  });
});

describe("a run that cannot be followed any more", () => {
  it("goes on at the platform", async () => {
    const { result, start } = setup({}, refusing(401, "unauthorized", "Bitte melde dich an."));
    await act(() => start().ended);
    expect(result.current.state).toMatchObject({
      phase: "failed",
      runId: "r1",
      stillRunning: true,
    });
  });

  it("is over when the platform does not know it", async () => {
    const { result, start } = setup({}, refusing(404, "not_found", "Diesen Lauf gibt es nicht."));
    await act(() => start().ended);
    expect(result.current.state).toMatchObject({
      phase: "failed",
      stillRunning: false,
      error: { message: "Diesen Lauf gibt es nicht." },
    });
  });

  it("was never one when the platform refused to start it", async () => {
    const { result, start } = setup();
    await act(() => start(() => Promise.reject(networkError(new TypeError("offline")))).ended);
    expect(result.current.state).toMatchObject({ phase: "failed", stillRunning: false });
  });
});

describe("a run that calls a tool of this app", () => {
  it("ends with an error when the call cannot be answered", async () => {
    const onSettled = vi.fn();
    const { result, start } = setup(
      {
        onSettled,
        onToolRequest: async () => {
          throw new Error("the answer was not delivered");
        },
      },
      openStream(TOOL_REQUEST).http,
    );

    await act(() => start().ended);

    expect(result.current.state.phase).toBe("failed");
    expect(result.current.state.error).toEqual({ code: "tool_result_failed", message: "" });
    expect(onSettled).toHaveBeenCalledWith("r1");
  });

  it("keeps a late note of an earlier turn out of the next turn", async () => {
    const notes: ((text: string) => void)[] = [];
    const { result, start } = setup(
      {
        onToolRequest: async (_request, _runId, note) => {
          notes.push(note);
        },
      },
      openStream(TOOL_REQUEST).http,
    );

    const first = start();
    await waitFor(() => expect(notes).toHaveLength(1));
    const second = start();
    await waitFor(() => expect(notes).toHaveLength(2));
    await first.ended;

    act(() => notes[0]?.("A: Datei geschrieben"));
    expect(result.current.state.activity).toEqual([]);

    act(() => notes[1]?.("B: Datei gelesen"));
    expect(result.current.state.activity).toEqual(["B: Datei gelesen"]);

    act(() => result.current.reset());
    await second.ended;
    act(() => notes[1]?.("B: noch eine Zeile"));
    expect(result.current.state.activity).toEqual([]);
  });
});
