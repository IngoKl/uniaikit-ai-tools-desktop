import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { HttpResponse } from "msw";
import type { ReactNode } from "react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApiClient } from "@/api/client";
import { ApiError } from "@/api/errors";
import { type Services, ServicesProvider } from "@/app/services";
import { createMeetingStore, type MeetingStore, meetingSyncHandlers } from "@/mocks/meetings";
import { MOCK_PLATFORM_URL } from "@/platform/browser";
import { createFakeMeetings } from "@/platform/fakeMeetings";
import type { MeetingRecording, MeetingsBridge } from "@/platform/meetings";
import { mockServer } from "@/test/renderApp";
import {
  type MeetingSummary,
  resolveConflict,
  type SyncDeps,
  syncAll,
  syncRecording,
  syncRetryDelay,
  useMeetingSync,
} from "./sync";

beforeAll(() => mockServer.listen({ onUnhandledFrame: "error" }));
afterEach(() => mockServer.resetHandlers());
afterAll(() => mockServer.close());

const api = createApiClient(MOCK_PLATFORM_URL, (request) => fetch(request));

function recording(overrides: Partial<MeetingRecording> = {}): MeetingRecording {
  return {
    id: "rec-1",
    title: "Jour fixe",
    createdAtMs: Date.UTC(2026, 11, 16, 9, 30),
    durationSeconds: 600,
    bytes: 600 * 32_000,
    sources: { microphone: true, system: false },
    state: "saved",
    transcript: { status: "done", partsDone: 1, partsTotal: 1, chars: 30, edited: false },
    analyses: [],
    share: { shared: true, platformId: null, revision: null },
    ...overrides,
  };
}

/** A platform with no meetings and a PC with one shared, transcribed recording. */
function setup(store: MeetingStore = createMeetingStore([])) {
  mockServer.use(
    ...meetingSyncHandlers(
      MOCK_PLATFORM_URL,
      () => true,
      () => HttpResponse.json({}, { status: 401 }),
      store,
    ),
  );
  const meetings = createFakeMeetings({
    recordings: [recording()],
    transcripts: { "rec-1": "Hallo zusammen.\n\nWir fangen an." },
  });
  const deps: SyncDeps = { api, meetings };
  const list = async (): Promise<MeetingSummary[]> => {
    const answer = await api.GET("/api/v1/meetings/");
    return answer.data?.meetings ?? [];
  };
  const sync = async (bridge: MeetingsBridge = meetings) =>
    syncRecording({ api, meetings: bridge }, await bridge.get("rec-1"), await list());
  return { store, meetings, deps, sync };
}

describe("syncRecording", () => {
  it("creates a shared recording on the platform once, then has nothing to do", async () => {
    const { store, meetings, sync } = setup();
    expect(await sync()).toEqual({ kind: "created" });
    const [stored] = [...store.values()];
    expect(stored?.header.revision).toBe(1);
    expect(stored?.transcript.turns.map((turn) => turn.text)).toEqual([
      "Hallo zusammen.",
      "Wir fangen an.",
    ]);
    expect((await meetings.get("rec-1")).share).toMatchObject({
      revision: 1,
      platformId: stored?.header.id,
    });
    expect(await sync()).toEqual({ kind: "unchanged" });
  });

  it("leaves a recording alone that is not shared or has no transcript", async () => {
    const { meetings, sync } = setup();
    await meetings.setShared("rec-1", false);
    expect(await sync()).toEqual({ kind: "skipped" });
  });

  it("sends a recovered recording, which stays interrupted", async () => {
    const { store, meetings, sync } = setup();
    const interrupted: MeetingsBridge = {
      ...meetings,
      get: async (id) => ({ ...(await meetings.get(id)), state: "interrupted" }),
    };
    expect(await sync(interrupted)).toEqual({ kind: "created" });
    expect(store.size).toBe(1);
  });

  it("pushes a change made here and takes one made on the platform", async () => {
    const { store, meetings, sync } = setup();
    await sync();
    await meetings.rename("rec-1", "Jour fixe (neu)");
    expect(await sync()).toEqual({ kind: "pushed" });
    const id = (await meetings.get("rec-1")).share.platformId ?? "";
    expect(store.get(id)?.header).toMatchObject({ revision: 2, title: "Jour fixe (neu)" });

    // The web names a speaker and saves.
    const web = structuredClone(store.get(id));
    if (!web) throw new Error("missing");
    web.speakers = [{ id: "s1", label: "Anna" }];
    const firstTurn = web.transcript.turns[0];
    if (firstTurn) firstTurn.speaker = "s1";
    web.header.revision = 3;
    store.set(id, web);

    expect(await sync()).toEqual({ kind: "pulled" });
    const info = await meetings.document("rec-1");
    expect(info.localChanged).toBe(false);
    expect(info.revision).toBe(3);
    expect(info.document.transcript.turns[0]?.speaker).toBe("s1");
    expect(await sync()).toEqual({ kind: "unchanged" });
  });

  it("reports a conflict when both sides changed and resolves it either way", async () => {
    const { store, meetings, deps, sync } = setup();
    await sync();
    const id = (await meetings.get("rec-1")).share.platformId ?? "";
    const web = structuredClone(store.get(id));
    if (!web) throw new Error("missing");
    web.header.title = "Vom Web";
    web.header.revision = 2;
    store.set(id, web);
    await meetings.rename("rec-1", "Vom PC");

    const outcome = await sync();
    expect(outcome.kind).toBe("conflict");
    if (outcome.kind !== "conflict") return;
    expect(outcome.platform.header.title).toBe("Vom Web");

    expect(await resolveConflict(deps, "rec-1", outcome.platform, "mine")).toEqual({
      kind: "pushed",
    });
    expect(store.get(id)?.header).toMatchObject({ revision: 3, title: "Vom PC" });

    const again = structuredClone(store.get(id));
    if (!again) throw new Error("missing");
    again.header.title = "Wieder vom Web";
    again.header.revision = 4;
    store.set(id, again);
    await meetings.rename("rec-1", "Wieder vom PC");
    const second = await sync();
    if (second.kind !== "conflict") throw new Error("expected a conflict");
    expect(await resolveConflict(deps, "rec-1", second.platform, "platform")).toEqual({
      kind: "pulled",
    });
    expect((await meetings.get("rec-1")).title).toBe("Wieder vom Web");
  });

  it("takes a newer copy with the same content as synced, not as a conflict", async () => {
    const { store, meetings, sync } = setup();
    await sync();
    const id = (await meetings.get("rec-1")).share.platformId ?? "";
    // The platform took this PC's rename at revision 2, but the answer got lost.
    await meetings.rename("rec-1", "Vom PC");
    const web = structuredClone(store.get(id));
    if (!web) throw new Error("missing");
    web.header.title = "Vom PC";
    web.header.revision = 2;
    store.set(id, web);

    expect(await sync()).toEqual({ kind: "unchanged" });
    const info = await meetings.document("rec-1");
    expect(info.revision).toBe(2);
    expect(info.localChanged).toBe(false);
  });

  it("unlinks a recording whose meeting was deleted on the platform", async () => {
    const { store, meetings, sync } = setup();
    await sync();
    store.clear();
    expect(await sync()).toEqual({ kind: "unlinked" });
    expect((await meetings.get("rec-1")).share).toEqual({
      shared: false,
      platformId: null,
      revision: null,
    });
  });
});

/** A bridge whose `document` fails once for `failing`, after `gate` opens. */
function failingOnce(
  meetings: MeetingsBridge,
  failing: string,
  gate: Promise<void> = Promise.resolve(),
) {
  let failed = false;
  const document = vi.fn(async (id: string) => {
    if (id === failing && !failed) {
      failed = true;
      await gate;
      throw new Error("disk read failed");
    }
    return meetings.document(id);
  });
  return { bridge: { ...meetings, document } as MeetingsBridge, document };
}

function twoRecordings() {
  return createFakeMeetings({
    recordings: [recording(), recording({ id: "rec-2", title: "Planung" })],
    transcripts: { "rec-1": "Hallo zusammen.", "rec-2": "Wir planen." },
  });
}

describe("syncAll", () => {
  it("skips a recording that fails, reports it and syncs the rest", async () => {
    const { store } = setup();
    const meetings = twoRecordings();
    const { bridge } = failingOnce(meetings, "rec-1");
    const report = await syncAll({ api, meetings: bridge }, await meetings.list(), []);
    expect(report.failures.map((f) => f.recordingId)).toEqual(["rec-1"]);
    expect(report.wrote).toBe(true);
    expect([...store.values()].map((m) => m.header.title)).toEqual(["Planung"]);
    expect((await meetings.get("rec-2")).share.revision).toBe(1);
  });

  it("keeps what it did when a switched-off recorder stops the pass", async () => {
    setup();
    const meetings = twoRecordings();
    const disabled = new ApiError({
      status: 403,
      code: "meeting_recorder_disabled",
      detail: "",
    });
    const bridge: MeetingsBridge = {
      ...meetings,
      document: async (id) => {
        if (id === "rec-2") throw disabled;
        return meetings.document(id);
      },
    };
    const report = await syncAll({ api, meetings: bridge }, await meetings.list(), []);
    expect(report.wrote).toBe(true);
    expect(report.recorderDisabled).toBe(true);
    expect(report.failures).toEqual([]);
  });

  it("counts a write whose revision this PC could not record", async () => {
    const { store } = setup();
    const meetings = twoRecordings();
    const diskFull = new Error("disk full");
    const bridge: MeetingsBridge = {
      ...meetings,
      synced: async (id, revision) => {
        if (id === "rec-1") throw diskFull;
        return meetings.synced(id, revision);
      },
    };
    const recordings = (await meetings.list()).slice(0, 1);
    const report = await syncAll({ api, meetings: bridge }, recordings, []);
    expect(store.size).toBe(1);
    expect(report.wrote).toBe(true);
    expect(report.failures).toEqual([{ recordingId: "rec-1", error: diskFull }]);
  });
});

describe("useMeetingSync", () => {
  it("runs the re-run asked for during a pass in which a recording failed", async () => {
    const { store } = setup();
    const meetings = twoRecordings();
    let open = () => {};
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const { bridge, document } = failingOnce(meetings, "rec-1", gate);
    const services = { api, bridge: { meetings: bridge } } as unknown as Services;
    const queryClient = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>
        <ServicesProvider services={services}>{children}</ServicesProvider>
      </QueryClientProvider>
    );
    const first = await meetings.list();
    const { result, rerender } = renderHook(
      ({ recordings }: { recordings: MeetingRecording[] }) => useMeetingSync(recordings, []),
      { wrapper, initialProps: { recordings: first } },
    );
    await waitFor(() => expect(document).toHaveBeenCalledWith("rec-1"));

    // A change while the first pass waits: queued for one more pass.
    rerender({ recordings: first.map((r) => ({ ...r, title: `${r.title} (neu)` })) });
    open();

    await waitFor(() => expect(store.size).toBe(2));
    expect(document.mock.calls.filter(([id]) => id === "rec-1")).toHaveLength(2);
    await waitFor(() => expect(result.current.error).toBeNull());
  });

  describe("after a failed recording", () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    function renderSync(bridge: MeetingsBridge, recordings: MeetingRecording[]) {
      const services = { api, bridge: { meetings: bridge } } as unknown as Services;
      const queryClient = new QueryClient();
      const wrapper = ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>
          <ServicesProvider services={services}>{children}</ServicesProvider>
        </QueryClientProvider>
      );
      return renderHook(() => useMeetingSync(recordings, []), { wrapper });
    }

    it("tries the failed recording again after a backoff, though nothing changed", async () => {
      const { store } = setup();
      const meetings = twoRecordings();
      const { bridge, document } = failingOnce(meetings, "rec-1");
      const { result } = renderSync(bridge, await meetings.list());
      await waitFor(() => expect(result.current.error).not.toBeNull());
      expect(store.size).toBe(1);

      await vi.advanceTimersByTimeAsync(syncRetryDelay(0));
      await waitFor(() => expect(store.size).toBe(2));
      expect(document.mock.calls.filter(([id]) => id === "rec-1")).toHaveLength(2);
      await waitFor(() => expect(result.current.error).toBeNull());
    });

    it("stops trying once unmounted", async () => {
      setup();
      const meetings = twoRecordings();
      const { bridge, document } = failingOnce(meetings, "rec-1");
      const { result, unmount } = renderSync(bridge, await meetings.list());
      await waitFor(() => expect(result.current.error).not.toBeNull());
      const calls = document.mock.calls.length;
      unmount();
      await vi.advanceTimersByTimeAsync(syncRetryDelay(10));
      expect(document.mock.calls).toHaveLength(calls);
    });
  });
});

describe("syncRetryDelay", () => {
  it("doubles and stops at a cap", () => {
    expect(syncRetryDelay(1)).toBe(2 * syncRetryDelay(0));
    expect(syncRetryDelay(50)).toBe(syncRetryDelay(20));
    expect(syncRetryDelay(50)).toBeLessThanOrEqual(10 * 60_000);
  });
});
