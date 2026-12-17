/**
 * The meeting recorder in a plain browser (mock dev build, tests). Plays
 * the core's part (`src-tauri/src/meetings/`) in memory: one recording at a
 * time, pause and resume, the same error codes, a transcription that turns
 * the recording into parts and finishes them one after another, analyses
 * kept with the recording. No audio is recorded; the elapsed time comes
 * from the clock (`now`) and the live status from `schedule`.
 */
import type { BridgeError } from "./bridge";
import type {
  MeetingChanged,
  MeetingDevices,
  MeetingLive,
  MeetingRecording,
  MeetingsBridge,
  SavedAnalysis,
  StartMeeting,
  TranscribeMeeting,
} from "./meetings";

/** What the fake's transcription answers for one part. */
export type FakeTranscribePart = (index: number) => Promise<string>;

export interface FakeMeetingsOptions {
  /** Defaults to `Date.now`. */
  now?: () => number;
  /** Runs `tick` every ~200 ms while recording; returns the stop. Defaults to `setInterval`. */
  schedule?: (tick: () => void) => () => void;
  /** Defaults to a sentence per part. */
  transcribePart?: FakeTranscribePart;
  /** Recordings to start with (newest first). */
  recordings?: MeetingRecording[];
  /** Transcripts of those recordings, by id. */
  transcripts?: Record<string, string>;
  /** Stands in for the save dialog of „Audio exportieren“; `null` cancels. */
  chooseExportName?: (suggested: string) => string | null;
}

const DEVICES: MeetingDevices = {
  microphones: [
    { id: "mic-default", name: "Mikrofon (Realtek Audio)", isDefault: true },
    { id: "mic-headset", name: "Headset-Mikrofon", isDefault: false },
  ],
  outputs: [{ id: "out-default", name: "Lautsprecher (Realtek Audio)", isDefault: true }],
};
/** 16 kHz mono 16-bit, as the core writes it. */
const BYTES_PER_SECOND = 32_000;
const TITLE_MAX_CHARS = 120;

function fail(code: string, message = code): BridgeError {
  return { code, message };
}

function defaultSchedule(tick: () => void): () => void {
  const timer = setInterval(tick, 200);
  return () => clearInterval(timer);
}

interface Live {
  id: string;
  paused: boolean;
  recordedMs: number;
  resumedAt: number;
  stopTicks: () => void;
}

export function createFakeMeetings(options: FakeMeetingsOptions = {}): MeetingsBridge {
  const now = options.now ?? Date.now;
  const schedule = options.schedule ?? defaultSchedule;
  const transcribePart =
    options.transcribePart ??
    (async (index: number) => `Teil ${index + 1}: Wir besprechen den Projektstand.`);
  const recordings = new Map<string, MeetingRecording>(
    (options.recordings ?? []).map((recording) => [recording.id, structuredClone(recording)]),
  );
  const transcripts = new Map(Object.entries(options.transcripts ?? {}));
  const analyses = new Map<string, string>();
  const cancelled = new Set<string>();
  const liveListeners = new Set<(live: MeetingLive | null) => void>();
  const changeListeners = new Set<(changed: MeetingChanged) => void>();
  let live: Live | null = null;
  let counter = 0;

  const known = (id: string): MeetingRecording => {
    const recording = recordings.get(id);
    if (!recording) throw fail("meeting_unknown");
    return recording;
  };
  const changed = (id: string) => {
    for (const listener of changeListeners) listener({ id });
  };
  const elapsedMs = (current: Live) =>
    current.recordedMs + (current.paused ? 0 : now() - current.resumedAt);
  const snapshot = (): MeetingLive | null => {
    if (!live) return null;
    const recording = known(live.id);
    return {
      id: live.id,
      state: live.paused ? "paused" : "recording",
      elapsedSeconds: Math.floor(elapsedMs(live) / 1000),
      microphoneLevel: recording.sources.microphone ? (live.paused ? 0 : 0.4) : null,
      systemLevel: recording.sources.system ? (live.paused ? 0 : 0.3) : null,
      deviceLost: false,
      lowDisk: false,
    };
  };
  const emitLive = () => {
    const current = snapshot();
    for (const listener of liveListeners) listener(current);
  };
  const updateSize = (recording: MeetingRecording, seconds: number) => {
    recording.durationSeconds = seconds;
    recording.bytes = 44 + seconds * BYTES_PER_SECOND;
  };

  const runTranscription = async (id: string, request: TranscribeMeeting) => {
    const recording = known(id);
    const partSeconds = Math.max(
      1,
      Math.min(request.maxPartSeconds, Math.floor((request.maxPartBytes - 44) / BYTES_PER_SECOND)),
    );
    const total = Math.max(1, Math.ceil(recording.durationSeconds / partSeconds));
    const parts: string[] = [];
    recording.transcript = {
      status: "running",
      partsDone: 0,
      partsTotal: total,
      chars: 0,
      edited: false,
    };
    changed(id);
    for (let index = 0; index < total; index += 1) {
      if (cancelled.delete(id)) {
        recording.transcript = {
          ...recording.transcript,
          status: index === 0 ? "none" : "partial",
          errorCode: "cancelled",
        };
        changed(id);
        return;
      }
      try {
        parts.push(await transcribePart(index));
      } catch (error) {
        const detail = (error as { detail?: unknown }).detail;
        recording.transcript = {
          ...recording.transcript,
          status: index === 0 ? "failed" : "partial",
          errorCode: (error as { code?: string }).code ?? "run_failed",
          ...(typeof detail === "string" && { errorDetail: detail }),
        };
        changed(id);
        return;
      }
      const text = parts.join("\n\n");
      transcripts.set(id, text);
      recording.transcript = { ...recording.transcript, partsDone: index + 1, chars: text.length };
      changed(id);
    }
    recording.transcript = { ...recording.transcript, status: "done" };
    changed(id);
  };

  return {
    devices: async () => structuredClone(DEVICES),
    start: async (request: StartMeeting) => {
      if (live) throw fail("meeting_busy");
      if (!request.microphone && !request.system) throw fail("meeting_no_source");
      counter += 1;
      const id = `fake-${now().toString(36)}-${counter}`;
      const recording: MeetingRecording = {
        id,
        title: request.title.trim().slice(0, TITLE_MAX_CHARS),
        createdAtMs: now(),
        durationSeconds: 0,
        bytes: 44,
        sources: { microphone: request.microphone, system: request.system },
        state: "recording",
        transcript: { status: "none", partsDone: 0, partsTotal: 0, chars: 0, edited: false },
        analyses: [],
      };
      recordings.set(id, recording);
      live = { id, paused: false, recordedMs: 0, resumedAt: now(), stopTicks: () => {} };
      live.stopTicks = schedule(emitLive);
      changed(id);
      emitLive();
      return structuredClone(recording);
    },
    pause: async () => {
      if (!live || live.paused) return;
      live.recordedMs = elapsedMs(live);
      live.paused = true;
      known(live.id).state = "paused";
      emitLive();
    },
    resume: async () => {
      if (!live?.paused) return;
      live.paused = false;
      live.resumedAt = now();
      known(live.id).state = "recording";
      emitLive();
    },
    stop: async () => {
      if (!live) return null;
      const current = live;
      live = null;
      current.stopTicks();
      const recording = known(current.id);
      updateSize(recording, Math.floor(elapsedMs(current) / 1000));
      recording.state = "saved";
      for (const listener of liveListeners) listener(null);
      changed(current.id);
      return structuredClone(recording);
    },
    live: async () => snapshot(),
    list: async () =>
      [...recordings.values()]
        .sort((a, b) => b.createdAtMs - a.createdAtMs)
        .map((recording) => structuredClone(recording)),
    get: async (id) => structuredClone(known(id)),
    rename: async (id, title) => {
      const recording = known(id);
      recording.title = title.trim().slice(0, TITLE_MAX_CHARS);
      changed(id);
      return structuredClone(recording);
    },
    remove: async (id) => {
      known(id);
      if (live?.id === id) throw fail("meeting_busy");
      recordings.delete(id);
      transcripts.delete(id);
      changed(id);
    },
    transcribe: async (id, request) => {
      const recording = known(id);
      if (live?.id === id) throw fail("meeting_busy");
      if (recording.transcript.status === "running") throw fail("transcription_running");
      if (recording.durationSeconds === 0) throw fail("no_audio");
      void runTranscription(id, request);
      return structuredClone(known(id));
    },
    cancelTranscription: async (id) => {
      if (known(id).transcript.status === "running") cancelled.add(id);
    },
    transcript: async (id) => {
      known(id);
      return transcripts.get(id) ?? null;
    },
    setTranscript: async (id, text) => {
      const recording = known(id);
      if (recording.transcript.status === "running") throw fail("transcription_running");
      transcripts.set(id, text);
      recording.transcript = {
        status: "done",
        partsDone: recording.transcript.partsDone,
        partsTotal: recording.transcript.partsTotal,
        chars: text.length,
        edited: true,
      };
      changed(id);
      return structuredClone(recording);
    },
    saveAnalysis: async (id, analysis) => {
      const recording = known(id);
      counter += 1;
      const saved: SavedAnalysis = {
        id: `analysis-${counter}`,
        toolId: analysis.toolId,
        toolName: analysis.toolName,
        runId: analysis.runId,
        createdAtMs: now(),
      };
      analyses.set(`${id}/${saved.id}`, analysis.markdown);
      recording.analyses = [saved, ...recording.analyses];
      changed(id);
      return structuredClone(saved);
    },
    analysis: async (id, analysisId) => {
      known(id);
      const markdown = analyses.get(`${id}/${analysisId}`);
      if (markdown === undefined) throw fail("meeting_unknown");
      return markdown;
    },
    removeAnalysis: async (id, analysisId) => {
      const recording = known(id);
      analyses.delete(`${id}/${analysisId}`);
      recording.analyses = recording.analyses.filter((analysis) => analysis.id !== analysisId);
      changed(id);
    },
    exportAudio: async (id, suggestedName) => {
      known(id);
      if (live?.id === id) throw fail("meeting_busy");
      const name = (options.chooseExportName ?? ((s: string) => s))(`${suggestedName}.wav`);
      return name === null ? null : { fileName: name };
    },
    reveal: async (id) => {
      known(id);
    },
    onLive: (listener) => {
      liveListeners.add(listener);
      return () => liveListeners.delete(listener);
    },
    onChanged: (listener) => {
      changeListeners.add(listener);
      return () => changeListeners.delete(listener);
    },
  };
}
