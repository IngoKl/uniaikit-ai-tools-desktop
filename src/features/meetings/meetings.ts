/**
 * The meeting recorder's state (contract 1.4.0, docs/architecture.md#meeting-recorder).
 *
 * The platform names the tools (`getMeetingRecorder`): which one
 * transcribes a part, how large a part may be and which text tools analyse
 * the transcript. The recordings themselves live in the native core
 * (`bridge.meetings`); their list and details are queries that every
 * `meeting://changed` invalidates, and the running recording's live status
 * comes from `meeting://live`.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { unwrap } from "@/api/client";
import { queryKeys } from "@/app/queryClient";
import { useServices } from "@/app/services";
import type { MeetingLive, MeetingRecording, MeetingStopReason } from "@/platform/meetings";

/** The recorder's tools and limits; enabled while the switch is on. */
export function useMeetingRecorder(enabled: boolean) {
  const { api } = useServices();
  return useQuery({
    queryKey: queryKeys.meetingRecorder,
    queryFn: async () => (await unwrap(api.GET("/api/v1/meeting-recorder/"))).meeting_recorder,
    enabled,
    staleTime: 5 * 60_000,
  });
}

/**
 * Keeps the recording queries in step with the core: every change event
 * invalidates them. Returns the last reason the core gave for stopping a
 * recording by itself, so the view can say why.
 */
export function useMeetingEvents(): MeetingStopReason | null {
  const { bridge } = useServices();
  const queryClient = useQueryClient();
  const [stopReason, setStopReason] = useState<MeetingStopReason | null>(null);
  useEffect(
    () =>
      bridge.meetings.onChanged((changed) => {
        if (changed.stopReason !== undefined) setStopReason(changed.stopReason);
        void queryClient.invalidateQueries({ queryKey: queryKeys.meetings });
      }),
    [bridge, queryClient],
  );
  return stopReason;
}

export function useRecordings() {
  const { bridge } = useServices();
  return useQuery({
    queryKey: queryKeys.meetingList,
    queryFn: () => bridge.meetings.list(),
  });
}

export function useTranscript(id: string, chars: number) {
  const { bridge } = useServices();
  return useQuery({
    // The length is part of the key, so each finished part reloads the text.
    queryKey: queryKeys.meetingTranscript(id, chars),
    queryFn: () => bridge.meetings.transcript(id),
    enabled: chars > 0,
  });
}

export function useAnalysis(id: string, analysisId: string | null) {
  const { bridge } = useServices();
  return useQuery({
    queryKey: queryKeys.meetingAnalysis(id, analysisId ?? ""),
    queryFn: () => bridge.meetings.analysis(id, analysisId ?? ""),
    enabled: analysisId !== null,
  });
}

/** The running recording, `null` when none runs. */
export function useLiveRecording(): MeetingLive | null {
  const { bridge } = useServices();
  const [live, setLive] = useState<MeetingLive | null>(null);
  useEffect(() => {
    let current = true;
    const stop = bridge.meetings.onLive((next) => {
      if (current) setLive(next);
    });
    void bridge.meetings.live().then((next) => {
      if (current) setLive(next);
    });
    return () => {
      current = false;
      stop();
    };
  }, [bridge]);
  return live;
}

/** `1:05:09` or `5:09`. */
export function formatDuration(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = String(seconds % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

/** The title to show: the person's, else the start time. */
export function recordingTitle(recording: MeetingRecording, locale: string): string {
  if (recording.title.trim() !== "") return recording.title;
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(
    new Date(recording.createdAtMs),
  );
}

/** A file name stem for exports: the title without characters Windows refuses. */
export function fileStem(title: string): string {
  const cleaned = title
    // biome-ignore lint/suspicious/noControlCharactersInRegex: Windows refuses control characters in names.
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/, "");
  return cleaned.slice(0, 80) || "Meeting";
}

/** Whether a transcription can be started or resumed now. */
export function canTranscribe(recording: MeetingRecording): boolean {
  return (
    recording.state !== "recording" &&
    recording.state !== "paused" &&
    recording.durationSeconds > 0 &&
    recording.transcript.status !== "running"
  );
}
