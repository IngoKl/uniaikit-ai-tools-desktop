/**
 * Search in the meetings (docs/architecture.md#meeting-recorder).
 *
 * The platform searches its own meetings (`listMeetings?q=`): titles,
 * speakers, transcripts and notes, each hit with where it matched. A
 * recording on this PC is searched here, in its title and transcript, with
 * the same rule: every word must occur, case and the spelling of umlauts
 * ignored. A recording shared with the platform also matches when its
 * platform copy does (notes and speakers live there).
 */
import { useQueries, useQuery } from "@tanstack/react-query";
import { unwrap } from "@/api/client";
import type { components } from "@/api/generated/schema";
import { queryKeys } from "@/app/queryClient";
import { useServices } from "@/app/services";
import { useDebounced } from "@/features/apps/apps";
import type { MeetingRecording } from "@/platform/meetings";
import { recordingTitle } from "./meetings";

/** Where a meeting matched; `in` is an open set (`title`, `speaker`, `transcript`, `note`). */
export type MeetingMatch = components["schemas"]["MeetingMatch"];

export const MEETING_SEARCH_DELAY_MS = 300;
/** About as long as the platform's excerpts. */
export const EXCERPT_CHARS = 160;

function fold(text: string): string {
  return text.normalize("NFC").toLocaleLowerCase();
}

export function searchWords(query: string): string[] {
  return fold(query).split(/\s+/).filter(Boolean);
}

function countIn(words: readonly string[], text: string): number {
  const haystack = fold(text);
  return words.filter((word) => haystack.includes(word)).length;
}

/** About `size` characters of `text` on one line around the first of `words`; `…` where cut. */
export function excerpt(text: string, words: readonly string[], size = EXCERPT_CHARS): string {
  const flat = text.normalize("NFC").split(/\s+/).filter(Boolean).join(" ");
  if (flat.length <= size) return flat;
  const lower = flat.toLocaleLowerCase();
  const found = words.map((word) => lower.indexOf(word)).filter((index) => index >= 0);
  const first = found.length > 0 ? Math.min(...found) : 0;
  let start = Math.max(0, Math.min(first - Math.floor(size / 3), flat.length - size));
  if (start > 0 && first > start) {
    const space = flat.indexOf(" ", start);
    if (space !== -1 && space < first) start = space + 1;
  }
  let end = Math.min(flat.length, start + size);
  if (end < flat.length) {
    const space = flat.lastIndexOf(" ", end);
    if (space > Math.max(first, start)) end = space;
  }
  const piece = flat.slice(start, end).trim();
  return `${start > 0 ? "…" : ""}${piece}${end < flat.length ? "…" : ""}`;
}

/** Where a recording on this PC matches, or `null`. */
export function searchRecording(
  recording: MeetingRecording,
  transcript: string | null | undefined,
  words: readonly string[],
  locale: string,
): MeetingMatch | null {
  if (words.length === 0) return null;
  const parts: [string, string][] = [["title", recordingTitle(recording, locale)]];
  if (transcript) parts.push(["transcript", transcript]);
  const all = parts.map(([, text]) => text).join(" ");
  if (countIn(words, all) < words.length) return null;
  let best: [string, string, number] = ["title", parts[0]?.[1] ?? "", -1];
  for (const [where, text] of parts) {
    const count = countIn(words, text);
    if (count > best[2]) best = [where, text, count];
    if (count === words.length) break;
  }
  return { in: best[0], excerpt: excerpt(best[1], words) };
}

export interface MeetingSearch {
  /** The search in effect (debounced, trimmed); `""` when none. */
  query: string;
  /** Some transcripts or the platform's answer are still loading. */
  pending: boolean;
  /** The platform's search failed; the PC's recordings are still searched. */
  platformError: unknown;
  /** A recording's hit, `null` when it does not match. */
  recording: (recording: MeetingRecording) => MeetingMatch | null;
  /** A platform meeting's hit, `null` when it does not match. */
  platform: (id: string) => MeetingMatch | null;
}

/**
 * Searches the recordings on this PC and, while the recorder is switched
 * on, the platform's meetings. Transcripts load only once a search runs and
 * share their cache with the recording's page.
 */
export function useMeetingSearch(
  rawQuery: string,
  recordings: readonly MeetingRecording[],
  platformEnabled: boolean,
  locale: string,
): MeetingSearch {
  const { api, bridge } = useServices();
  const query = useDebounced(rawQuery.trim(), MEETING_SEARCH_DELAY_MS);
  const active = query !== "";
  const words = searchWords(query);
  const withText = recordings.filter((recording) => recording.transcript.chars > 0);
  const transcripts = useQueries({
    queries: withText.map((recording) => ({
      queryKey: queryKeys.meetingTranscript(recording.id, recording.transcript.chars),
      queryFn: () => bridge.meetings.transcript(recording.id),
      enabled: active,
    })),
  });
  const platform = useQuery({
    queryKey: queryKeys.platformMeetingSearch(query),
    queryFn: async () =>
      (await unwrap(api.GET("/api/v1/meetings/", { params: { query: { q: query } } }))).meetings,
    enabled: active && platformEnabled,
    staleTime: 30_000,
  });

  const textOf = new Map(withText.map((recording, index) => [recording.id, transcripts[index]]));
  const platformHits = new Map(
    (platform.data ?? []).map((meeting) => [meeting.id, meeting.match ?? null]),
  );

  return {
    query: active ? query : "",
    pending:
      active &&
      (transcripts.some((result) => result.isPending) || (platformEnabled && platform.isPending)),
    platformError: active && platform.isError ? platform.error : null,
    recording: (recording) => {
      const local = searchRecording(recording, textOf.get(recording.id)?.data, words, locale);
      if (local !== null) return local;
      const linked = recording.share.platformId;
      return linked === null ? null : (platformHits.get(linked) ?? null);
    },
    platform: (id) => platformHits.get(id) ?? null,
  };
}
