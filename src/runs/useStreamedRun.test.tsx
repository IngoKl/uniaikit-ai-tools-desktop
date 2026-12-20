import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import type { Run } from "@/api/types";
import { queryKeys } from "@/app/queryClient";
import { type Services, ServicesProvider } from "@/app/services";
import { useStreamedRun } from "./useStreamedRun";

const PLATFORM = "https://platform.test";

/** A stream that stays open until the request is aborted, like a long run. */
function hangingHttp(): Services["http"] {
  return async (request) => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        request.signal.addEventListener("abort", () => controller.error(request.signal.reason));
      },
    });
    return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
  };
}

function setup() {
  const queryClient = new QueryClient();
  const invalidate = vi.spyOn(queryClient, "invalidateQueries");
  const post = vi.fn(async (_path: string, _init: unknown) => ({
    data: { success: true, run },
    response: new Response(null, { status: 200 }),
  }));
  const services = {
    http: hangingHttp(),
    api: { POST: post },
    appInfo: { platformUrl: PLATFORM },
  } as unknown as Services;
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <ServicesProvider services={services}>{children}</ServicesProvider>
    </QueryClientProvider>
  );
  return { invalidate, post, ...renderHook(() => useStreamedRun(), { wrapper }) };
}

const run = { id: "r1", events_url: "/api/v1/runs/r1/events/" } as Run;

describe("useStreamedRun", () => {
  it("refreshes balance and run list when the view is left mid-run", async () => {
    const { result, unmount, invalidate } = setup();

    let started: Promise<void> | undefined;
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

    let started: Promise<void> | undefined;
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
    let started: Promise<void> | undefined;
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
});
