/**
 * The meeting recorder's state (docs/architecture.md#meeting-recorder).
 *
 * The platform names the tools (`getMeetingRecorder`): which one
 * transcribes a part, how large a part may be and which text tools analyze
 * the transcript. The recordings themselves live in the native core
 * (`bridge.meetings`); their list and details are queries that every
 * `meeting://changed` invalidates, and the running recording's live status
 * comes from `meeting://live`.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { useEffect, useState } from "react";
import { unwrap } from "@/api/client";
import { queryKeys } from "@/app/queryClient";
import { useServices } from "@/app/services";
import type { DictationState } from "@/platform/dictation";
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
    bridge.meetings
      .live()
      .then((next) => {
        if (current) setLive(next);
      })
      .catch(() => {});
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

/** How long the core keeps a recording's audio (`storage::KEEP_AUDIO`). */
export const AUDIO_KEPT_DAYS = 30;

/** The day from which the app deletes the audio of a recording made at `createdAtMs`. */
export function audioDeletionDay(createdAtMs: number, locale: string): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: "long" }).format(
    new Date(createdAtMs + AUDIO_KEPT_DAYS * 24 * 3600 * 1000),
  );
}

/** Whether a transcription can be started or resumed now. */
export function canTranscribe(recording: MeetingRecording): boolean {
  return (
    recording.state !== "recording" &&
    recording.state !== "paused" &&
    recording.durationSeconds > 0 &&
    // The audio itself: after the age sweep a recording keeps its length but not its sound.
    recording.bytes > 0 &&
    recording.transcript.status !== "running"
  );
}

/**
 * The dictation model a transcription on this PC uses, as the core picks
 * it (`Dictation::meeting_model`): the chosen one, else the recommended,
 * else any installed one. `null` when none is installed or dictation has
 * no platform settings.
 */
export function localTranscriptionModel(state: DictationState | undefined): string | null {
  if (!state?.configured) return null;
  const installed = state.models.filter((model) => model.state === "installed");
  const chosen =
    installed.find((model) => model.id === state.settings.modelId) ??
    installed.find((model) => model.recommended) ??
    installed[0];
  return chosen?.label ?? null;
}

/** Where a transcription runs: dictation's model on this PC or the platform's tool. */
export type TranscriptionPlace = "local" | "platform";

/**
 * Part limits for a transcription on this PC when the platform names none
 * (`MeetingRecorder` missing). With the platform's limits at hand, those are
 * used, so a transcription can switch places without starting over.
 */
export const LOCAL_PART_SECONDS = 600;
export const LOCAL_PART_BYTES = 44 + LOCAL_PART_SECONDS * 32_000;

/** Why the core stopped the last recording by itself. */
export function stopReasonText(t: TFunction, reason: MeetingStopReason): string {
  return reason === "low_disk" ||
    reason === "max_duration" ||
    reason === "signed_out" ||
    reason === "device_failed"
    ? t(`meetings.stopReason.${reason}`)
    : t("meetings.stopReason.other");
}
