import { HttpResponse } from "msw";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createApiClient } from "@/api/client";
import { createMeetingStore, type MeetingStore, meetingSyncHandlers } from "@/mocks/meetings";
import { MOCK_PLATFORM_URL } from "@/platform/browser";
import { createFakeMeetings } from "@/platform/fakeMeetings";
import type { MeetingRecording, MeetingsBridge } from "@/platform/meetings";
import { mockServer } from "@/test/renderApp";
import { type MeetingSummary, resolveConflict, type SyncDeps, syncRecording } from "./sync";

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
