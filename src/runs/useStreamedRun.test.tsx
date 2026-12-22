import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import type { Run } from "@/api/types";
import { queryKeys } from "@/app/queryClient";
import { type Services, ServicesProvider } from "@/app/services";
import { type StreamedRunOptions, useStreamedRun } from "./useStreamedRun";

const PLATFORM = "https://platform.test";

/** A stream that sends `frames`, then stays open until the request is aborted, like a long run. */
function hangingHttp(frames = ""): Services["http"] {
  return async (request) => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(frames));
        request.signal.addEventListener("abort", () => controller.error(request.signal.reason));
      },
    });
    return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
  };
}

const TOOL_REQUEST_FRAME =
  'id: 1\nevent: tool_request\ndata: {"call_id":"c1","tool":"list_files","grant":"g1","args":{}}\n\n';

function setup(options: StreamedRunOptions = {}, frames = "") {
  const queryClient = new QueryClient();
  const invalidate = vi.spyOn(queryClient, "invalidateQueries");
  const post = vi.fn(async (_path: string, _init: unknown) => ({
    data: { success: true, run },
    response: new Response(null, { status: 200 }),
  }));
  const services = {
    http: hangingHttp(frames),
    api: { POST: post },
    appInfo: { platformUrl: PLATFORM },
  } as unknown as Services;
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <ServicesProvider services={services}>{children}</ServicesProvider>
    </QueryClientProvider>
  );
  return { invalidate, post, ...renderHook(() => useStreamedRun(options), { wrapper }) };
}

const run = { id: "r1", events_url: "/api/v1/runs/r1/events/" } as Run;

describe("useStreamedRun", () => {
  it("refreshes balance and run list when the view is left mid-run", async () => {
    const { result, unmount, invalidate } = setup();

    let started: Promise<unknown> | undefined;
    act(() => {
      started = result.current.start(async () => run);
    });
    await waitFor(() => expect(result.current.state.runId).toBe("r1"));

    unmount();
    await started;

    const keys = invalidate.mock.calls.map(([filters]) => filters?.queryKey);
    expect(keys).toContainEqual(queryKeys.runs);
    expect(keys).toContainEqual(queryKeys.me);
  });

  it("refreshes nothing when the run was never accepted", async () => {
    const { result, unmount, invalidate } = setup();

    let started: Promise<unknown> | undefined;
    act(() => {
      started = result.current.start(
        (signal) =>
          new Promise<Run>((_, reject) =>
            signal.addEventListener("abort", () => reject(signal.reason)),
          ),
      );
    });

    unmount();
    await started;

    expect(invalidate).not.toHaveBeenCalled();
  });

  it("cancels on the server a run the server accepts after an early cancel", async () => {
    const { result, unmount, post } = setup();
    let accept: (value: Run) => void = () => {};
    let started: Promise<unknown> | undefined;
    act(() => {
      started = result.current.start(
        (signal) =>
          new Promise<Run>((resolve, reject) => {
            accept = resolve;
            signal.addEventListener("abort", () => reject(signal.reason));
          }),
      );
    });

    // Stopped (and the panel closed) before the server answered the start.
    await act(() => result.current.cancel());
    expect(result.current.state.phase).toBe("canceled");
    unmount();
    expect(post).not.toHaveBeenCalled();

    accept(run);
    await started;
    expect(post).toHaveBeenCalledWith("/api/v1/runs/{run_id}/cancel/", {
      params: { path: { run_id: "r1" } },
    });
  });

  it("ends the run with an error when a tool call cannot be answered", async () => {
    const onSettled = vi.fn();
    const { result } = setup(
      {
        onSettled,
        onToolRequest: async () => {
          throw new Error("the answer was not delivered");
        },
      },
      TOOL_REQUEST_FRAME,
    );

    await act(() => result.current.start(async () => run));

    expect(result.current.state.phase).toBe("failed");
    expect(result.current.state.error).toEqual({ code: "tool_result_failed", message: "" });
    expect(onSettled).toHaveBeenCalledWith("r1");
  });

  it("keeps a late note of an earlier turn out of the next turn", async () => {
    const notes: ((text: string) => void)[] = [];
    const { result } = setup(
      {
        onToolRequest: async (_request, _runId, note) => {
          notes.push(note);
        },
      },
      TOOL_REQUEST_FRAME,
    );

    let first: Promise<unknown> | undefined;
    act(() => {
      first = result.current.start(async () => run);
    });
    await waitFor(() => expect(notes).toHaveLength(1));
    let second: Promise<unknown> | undefined;
    act(() => {
      second = result.current.start(async () => run);
    });
    await waitFor(() => expect(notes).toHaveLength(2));
    await first;

    act(() => notes[0]?.("A: Datei geschrieben"));
    expect(result.current.state.activity).toEqual([]);

    act(() => notes[1]?.("B: Datei gelesen"));
    expect(result.current.state.activity).toEqual(["B: Datei gelesen"]);

    act(() => result.current.reset());
    await second;
    act(() => notes[1]?.("B: noch eine Zeile"));
    expect(result.current.state.activity).toEqual([]);
  });
});
