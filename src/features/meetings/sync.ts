/**
 * Shared meetings (docs/architecture.md#shared-meetings).
 *
 * A recording the person shares is kept on the platform as a meeting
 * document in their folder „Meetings“; the audio stays on this PC. The
 * platform copy leads: each side's changes are compared with the revision
 * of the last sync, and when both changed, the person picks a version.
 *
 * The native core keeps the recording's side (`bridge.meetings.document`,
 * `synced`, `settle`, `applyDocument`, `unlink`); this module talks to the platform
 * with the generated client and decides, per recording, what a sync does.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { type ApiClient, unwrap } from "@/api/client";
import { ApiError } from "@/api/errors";
import type { components } from "@/api/generated/schema";
import { useLocalSetting } from "@/app/appEvents";
import { queryKeys } from "@/app/queryClient";
import { useServices } from "@/app/services";
import { STORE_KEYS } from "@/platform/bridge";
import type { MeetingDocument, MeetingRecording, MeetingsBridge } from "@/platform/meetings";

export type MeetingSummary = components["schemas"]["MeetingSummary"];

/** What one recording's sync did; `conflict` waits for the person. */
export type SyncOutcome =
  | { kind: "skipped" }
  | { kind: "unchanged" }
  | { kind: "created" }
  | { kind: "pushed" }
  | { kind: "pulled" }
  | { kind: "unlinked" }
  | { kind: "conflict"; platform: MeetingDocument };

export interface SyncDeps {
  api: ApiClient;
  meetings: MeetingsBridge;
}

/**
 * A recording takes part in a sync: shared, no longer being recorded (a
 * recovered one stays `interrupted`) and with a finished transcript.
 */
export function syncable(recording: MeetingRecording): boolean {
  return (
    recording.share.shared &&
    recording.state !== "recording" &&
    recording.state !== "paused" &&
    recording.transcript.status !== "running" &&
    recording.transcript.chars > 0
  );
}

function isCode(error: unknown, code: string): error is ApiError {
  return error instanceof ApiError && error.code === code;
}

function conflictCopy(error: ApiError): MeetingDocument | null {
  const current = error.extra.current;
  return typeof current === "object" && current !== null ? (current as MeetingDocument) : null;
}

async function fetchMeeting(api: ApiClient, id: string): Promise<MeetingDocument> {
  const answer = await unwrap(
    api.GET("/api/v1/meetings/{meeting_id}/", { params: { path: { meeting_id: id } } }),
  );
  return answer.meeting;
}

/**
 * The platform took a write, but this PC could not record its revision:
 * the write counts (the list is stale), the recording counts as failed.
 */
export class UnrecordedWrite extends Error {
  constructor(cause: unknown) {
    super("the platform's revision could not be recorded on this PC", { cause });
    this.name = "UnrecordedWrite";
  }
}

async function recordSynced(deps: SyncDeps, recordingId: string, revision: number) {
  try {
    await deps.meetings.synced(recordingId, revision);
  } catch (error) {
    throw new UnrecordedWrite(error);
  }
}

/**
 * Both sides look changed, but the platform's copy may hold just what this
 * PC holds (a write whose answer got lost, a revision bumped without a
 * change): the core compares the content and, when it matches, records the
 * revision. Only a real difference is a conflict for the person.
 */
async function conflictOrSettled(
  deps: SyncDeps,
  recordingId: string,
  platform: MeetingDocument,
): Promise<SyncOutcome> {
  const settled = await deps.meetings.settle(recordingId, platform);
  return settled === null ? { kind: "conflict", platform } : { kind: "unchanged" };
}

/** Saves this PC's version on top of the platform's `revision`; a 409 is a conflict. */
async function push(
  deps: SyncDeps,
  recordingId: string,
  document: MeetingDocument,
  revision: number,
): Promise<SyncOutcome> {
  try {
    const answer = await unwrap(
      deps.api.PUT("/api/v1/meetings/{meeting_id}/", {
        params: { path: { meeting_id: document.header.id } },
        body: { revision, meeting: document },
      }),
    );
    await recordSynced(deps, recordingId, answer.meeting.header.revision);
    return { kind: "pushed" };
  } catch (error) {
    if (isCode(error, "meeting_conflict")) {
      const platform = conflictCopy(error) ?? (await fetchMeeting(deps.api, document.header.id));
      return conflictOrSettled(deps, recordingId, platform);
    }
    throw error;
  }
}

/**
 * One recording against the platform's list:
 *
 * - not there, never synced: create it;
 * - not there, synced before: asked for directly (the list may be older
 *   than the last sync); a 404 means it was deleted on the platform, so unlink;
 * - same revision: push a change made here;
 * - newer there, unchanged here: take the platform's copy;
 * - newer there and changed here: a conflict for the person, unless both
 *   hold the same content (then only the revision is recorded).
 */
export async function syncRecording(
  deps: SyncDeps,
  recording: MeetingRecording,
  platform: readonly MeetingSummary[],
): Promise<SyncOutcome> {
  if (!syncable(recording)) return { kind: "skipped" };
  const info = await deps.meetings.document(recording.id);
  const { document } = info;
  const summary = platform.find((meeting) => meeting.id === document.header.id);
  let current: MeetingDocument | null = null;
  if (summary === undefined && info.revision !== null) {
    try {
      current = await fetchMeeting(deps.api, document.header.id);
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 404)) throw error;
      await deps.meetings.unlink(recording.id);
      return { kind: "unlinked" };
    }
  }
  const revision = summary?.revision ?? current?.header.revision;
  if (revision === undefined) {
    try {
      const answer = await unwrap(
        deps.api.POST("/api/v1/meetings/", { body: { meeting: document } }),
      );
      await recordSynced(deps, recording.id, answer.meeting.header.revision);
      return { kind: "created" };
    } catch (error) {
      // Created by an earlier attempt whose answer got lost: treat as a conflict.
      if (!isCode(error, "meeting_exists")) throw error;
      return conflictOrSettled(
        deps,
        recording.id,
        await fetchMeeting(deps.api, document.header.id),
      );
    }
  }
  if (revision === info.revision) {
    if (!info.localChanged) return { kind: "unchanged" };
    return push(deps, recording.id, document, revision);
  }
  const newer = current ?? (await fetchMeeting(deps.api, document.header.id));
  if (info.localChanged) return conflictOrSettled(deps, recording.id, newer);
  await deps.meetings.applyDocument(recording.id, newer);
  return { kind: "pulled" };
}

export interface Conflict {
  recordingId: string;
  platform: MeetingDocument;
}

/** What one pass over all recordings did. */
export interface SyncReport {
  conflicts: Conflict[];
  /** Recordings whose sync failed; the others were synced all the same. */
  failures: { recordingId: string; error: unknown }[];
  /** Something was written to the platform or to this PC. */
  wrote: boolean;
  /** The recorder is switched off on the platform; the pass stopped there. */
  recorderDisabled: boolean;
}

/**
 * Syncs every recording in turn. One that fails is reported and skipped,
 * so it cannot hold back the others; a switched-off recorder stops the pass
 * (what was done before still counts).
 */
export async function syncAll(
  deps: SyncDeps,
  recordings: readonly MeetingRecording[],
  platform: readonly MeetingSummary[],
): Promise<SyncReport> {
  const report: SyncReport = {
    conflicts: [],
    failures: [],
    wrote: false,
    recorderDisabled: false,
  };
  for (const recording of recordings) {
    let outcome: SyncOutcome;
    try {
      outcome = await syncRecording(deps, recording, platform);
    } catch (error) {
      if (isCode(error, "meeting_recorder_disabled")) {
        report.recorderDisabled = true;
        break;
      }
      if (error instanceof UnrecordedWrite) {
        report.wrote = true;
        report.failures.push({ recordingId: recording.id, error: error.cause });
        continue;
      }
      report.failures.push({ recordingId: recording.id, error });
      continue;
    }
    if (outcome.kind === "conflict") {
      report.conflicts.push({ recordingId: recording.id, platform: outcome.platform });
    } else if (outcome.kind !== "skipped" && outcome.kind !== "unchanged") {
      report.wrote = true;
    }
  }
  return report;
}

/** The person's answer to a conflict. */
export type ConflictChoice = "platform" | "mine";

export async function resolveConflict(
  deps: SyncDeps,
  recordingId: string,
  platform: MeetingDocument,
  choice: ConflictChoice,
): Promise<SyncOutcome> {
  if (choice === "platform") {
    await deps.meetings.applyDocument(recordingId, platform);
    return { kind: "pulled" };
  }
  const { document } = await deps.meetings.document(recordingId);
  return push(deps, recordingId, document, platform.header.revision);
}

/** The person's meetings on the platform, from the web and from this app. */
export function usePlatformMeetings(enabled: boolean) {
  const { api } = useServices();
  return useQuery({
    queryKey: queryKeys.platformMeetings,
    queryFn: async () => (await unwrap(api.GET("/api/v1/meetings/"))).meetings,
    enabled,
    staleTime: 30_000,
  });
}

export function usePlatformMeeting(id: string | null) {
  const { api } = useServices();
  return useQuery({
    queryKey: queryKeys.platformMeeting(id ?? ""),
    queryFn: () => fetchMeeting(api, id ?? ""),
    enabled: id !== null,
  });
}

/** Whether new recordings are shared with the platform (default off). */
export function useShareDefault() {
  return useLocalSetting(STORE_KEYS.meetingShare, (raw) => raw === true);
}

const RETRY_FIRST_MS = 15_000;
const RETRY_MAX_MS = 5 * 60_000;

/** How long to wait before the `attempt`-th (from 0) re-run after a failed pass: doubling, capped. */
export function syncRetryDelay(attempt: number): number {
  return Math.min(RETRY_FIRST_MS * 2 ** Math.min(attempt, 20), RETRY_MAX_MS);
}

export interface MeetingSync {
  /** Recordings whose both versions changed; the person picks one. */
  conflicts: Conflict[];
  /** The last sync failed for at least one recording (other than a switched-off recorder). */
  error: unknown;
  resolve(recordingId: string, choice: ConflictChoice): Promise<void>;
}

/**
 * Syncs the shared recordings whenever the recordings or the platform's
 * list change. One run at a time; a change during a run starts one more.
 */
export function useMeetingSync(
  recordings: readonly MeetingRecording[] | undefined,
  platform: readonly MeetingSummary[] | undefined,
  /** Transcripts saved by hand, counted per recording (`session.tsx`). */
  edits?: ReadonlyMap<string, number>,
): MeetingSync {
  const { api, bridge } = useServices();
  const queryClient = useQueryClient();
  const [conflicts, setConflicts] = useState<Conflict[]>([]);
  const [error, setError] = useState<unknown>(null);
  const running = useRef(false);
  const again = useRef(false);
  const latest = useRef({ recordings, platform });
  latest.current = { recordings, platform };
  // A failed recording is tried again after a backoff, since nothing else
  // starts a pass while the fingerprint stays the same.
  const retry = useRef<{ timer: ReturnType<typeof setTimeout> | null; attempt: number }>({
    timer: null,
    attempt: 0,
  });
  const mounted = useRef(false);

  const run = useCallback(async () => {
    if (running.current) {
      again.current = true;
      return;
    }
    running.current = true;
    let failed = false;
    try {
      do {
        again.current = false;
        failed = false;
        const { recordings: local, platform: remote } = latest.current;
        if (local === undefined || remote === undefined) break;
        // Caught per pass, so a failed pass keeps a re-run asked for meanwhile.
        try {
          const report = await syncAll({ api, meetings: bridge.meetings }, local, remote);
          setConflicts(report.conflicts);
          setError(report.failures[0]?.error ?? null);
          failed = report.failures.length > 0;
          if (report.wrote) {
            await queryClient.invalidateQueries({ queryKey: queryKeys.platformMeetings });
          }
        } catch (caught) {
          setError(caught);
          failed = true;
        }
      } while (again.current);
    } finally {
      running.current = false;
    }
    const state = retry.current;
    if (!failed) {
      state.attempt = 0;
    } else if (mounted.current && state.timer === null) {
      const delay = syncRetryDelay(state.attempt);
      state.attempt += 1;
      state.timer = setTimeout(() => {
        state.timer = null;
        void run();
      }, delay);
    }
  }, [api, bridge, queryClient]);

  // The fingerprint holds what a sync depends on, so an unrelated render starts none.
  const fingerprint = JSON.stringify([
    recordings
      ?.filter(syncable)
      .map((r) => [
        r.id,
        r.title,
        r.transcript.chars,
        edits?.get(r.id) ?? 0,
        r.analyses.map((analysis) => analysis.id),
        r.share,
      ]),
    platform?.map((m) => [m.id, m.revision]),
  ]);
  useEffect(() => {
    void fingerprint;
    mounted.current = true;
    void run();
    const state = retry.current;
    return () => {
      // A change starts a pass of its own, with a fresh backoff.
      mounted.current = false;
      if (state.timer !== null) clearTimeout(state.timer);
      state.timer = null;
      state.attempt = 0;
    };
  }, [fingerprint, run]);

  const resolve = useCallback(
    async (recordingId: string, choice: ConflictChoice) => {
      const conflict = conflicts.find((c) => c.recordingId === recordingId);
      if (!conflict) return;
      let outcome: SyncOutcome;
      try {
        outcome = await resolveConflict(
          { api, meetings: bridge.meetings },
          recordingId,
          conflict.platform,
          choice,
        );
      } catch (caught) {
        if (!(caught instanceof UnrecordedWrite)) throw caught;
        // The platform took this PC's version; only recording it here failed.
        setConflicts((all) => all.filter((c) => c.recordingId !== recordingId));
        await queryClient.invalidateQueries({ queryKey: queryKeys.platformMeetings });
        throw caught.cause;
      }
      if (outcome.kind === "conflict") {
        setConflicts((all) =>
          all.map((c) => (c.recordingId === recordingId ? { recordingId, ...outcome } : c)),
        );
        return;
      }
      setConflicts((all) => all.filter((c) => c.recordingId !== recordingId));
      await queryClient.invalidateQueries({ queryKey: queryKeys.platformMeetings });
    },
    [api, bridge, conflicts, queryClient],
  );

  return { conflicts, error, resolve };
}
