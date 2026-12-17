/**
 * The meeting recorder (contract 1.4.0, docs/architecture.md#meeting-recorder): the types the
 * native core speaks and the bridge to it.
 *
 * The core records the microphone and, if the person wants, the PC's own
 * sound (WASAPI loopback), mixes both to 16 kHz mono and writes the audio
 * to disk as it arrives, in WAV parts of ten minutes, so a crash or a
 * power cut loses at most a few seconds. Recordings are kept per instance
 * and account and are not wiped on sign-out; only the person deletes them
 * (to the Recycle Bin).
 *
 * Audio never enters the web view: the core cuts it into the parts the
 * platform takes and uploads them itself (`createRun` of the transcription
 * tool, `source: meeting_recorder`). The transcript is text and comes to
 * the UI, which runs the analyses on it like any other text tool and hands
 * their results back to keep them with the recording.
 */

/** A microphone or an output device (for the PC's own sound). */
export interface AudioDevice {
  /** Stable id, kept in the person's choice. */
  id: string;
  name: string;
  isDefault: boolean;
}

export interface MeetingDevices {
  microphones: AudioDevice[];
  /** Output devices whose sound can be recorded („Ton des PCs“). */
  outputs: AudioDevice[];
}

export interface StartMeeting {
  /** May be empty: the core then names it after its start time. */
  title: string;
  /** Record a microphone. At least one of `microphone` and `system`. */
  microphone: boolean;
  /** `null`: the default microphone. */
  microphoneId: string | null;
  /** Record the PC's own sound (what the other side says in a video call). */
  system: boolean;
  /** `null`: the default output device. */
  systemId: string | null;
}

/** Open set on the wire; the core sends these. */
export type MeetingState = "recording" | "paused" | "saved" | "interrupted";

/** Open set on the wire; the core sends these. */
export type TranscriptStatus = "none" | "running" | "partial" | "done" | "failed";

export interface TranscriptInfo {
  status: TranscriptStatus;
  /** Parts transcribed so far; with `partsTotal`, the progress. */
  partsDone: number;
  /** 0 until a transcription was started. */
  partsTotal: number;
  /** Length of the transcript text; 0 while there is none. */
  chars: number;
  /** Why the last transcription stopped (`failed`, `partial`); open set. */
  errorCode?: string;
  /** The platform's own words for it (German), when it sent any. */
  errorDetail?: string;
  /** The person edited the transcript by hand. */
  edited: boolean;
}

/** An analysis result kept with a recording. */
export interface SavedAnalysis {
  id: string;
  toolId: string;
  toolName: string;
  /** The platform run it came from; `null` when unknown. */
  runId: string | null;
  createdAtMs: number;
}

export interface MeetingRecording {
  /** Opaque, `^[A-Za-z0-9_-]{1,64}$`. */
  id: string;
  title: string;
  createdAtMs: number;
  durationSeconds: number;
  /** Size of the audio on disk. */
  bytes: number;
  sources: { microphone: boolean; system: boolean };
  state: MeetingState;
  transcript: TranscriptInfo;
  /** Newest first. */
  analyses: SavedAnalysis[];
}

/** Why the core stopped a recording by itself; open set. */
export type MeetingStopReason = "low_disk" | "max_duration" | "signed_out" | "device_failed";

/** The running recording, every ~200 ms (`meeting://live`). */
export interface MeetingLive {
  id: string;
  state: "recording" | "paused";
  elapsedSeconds: number;
  /** 0..1, `null` when that source is not recorded. */
  microphoneLevel: number | null;
  systemLevel: number | null;
  /** A source's device is gone; the core keeps trying to get it back and records silence meanwhile. */
  deviceLost: boolean;
  /** The disk is nearly full; the core stops before it is. */
  lowDisk: boolean;
}

/** What `meeting://changed` tells: a recording changed (state, transcript, analyses) or went away. */
export interface MeetingChanged {
  id: string;
  /** Set when the core stopped a recording by itself. */
  stopReason?: MeetingStopReason;
}

export interface TranscribeMeeting {
  /** `MeetingRecorder.transcription.id`. */
  toolId: string;
  /** `MeetingRecorder.transcription_fields`. */
  fields: Record<string, unknown>;
  maxPartBytes: number;
  maxPartSeconds: number;
  /** Start again from the first part; otherwise parts already done are kept. */
  restart: boolean;
}

export interface SaveAnalysis {
  toolId: string;
  toolName: string;
  runId: string | null;
  markdown: string;
}

/**
 * The recorder in the native core. Errors are `BridgeError`s; codes:
 * `meeting_busy` (a recording is already running), `meeting_unknown`,
 * `meeting_no_source`, `microphone_unavailable`, `system_audio_unavailable`,
 * `low_disk`, `not_signed_in`, `transcription_running`, `no_transcript`,
 * `file_read_failed`, `file_write_failed`, `invalid_argument`.
 */
export interface MeetingsBridge {
  devices(): Promise<MeetingDevices>;
  /** Starts recording; the recording is on disk from the first second. */
  start(request: StartMeeting): Promise<MeetingRecording>;
  pause(): Promise<void>;
  resume(): Promise<void>;
  /** Ends the running recording and answers it, saved; `null` when none runs. */
  stop(): Promise<MeetingRecording | null>;
  /** The running recording, `null` when none runs. */
  live(): Promise<MeetingLive | null>;
  /** This account's recordings on this instance, newest first. */
  list(): Promise<MeetingRecording[]>;
  get(id: string): Promise<MeetingRecording>;
  rename(id: string, title: string): Promise<MeetingRecording>;
  /** Moves the recording with its transcript and analyses to the Recycle Bin. */
  remove(id: string): Promise<void>;
  /**
   * Starts (or resumes) the transcription in the background; progress
   * arrives as `meeting://changed`. Each part is uploaded by the core.
   */
  transcribe(id: string, request: TranscribeMeeting): Promise<MeetingRecording>;
  /** Stops a running transcription after the current part; parts done are kept. */
  cancelTranscription(id: string): Promise<void>;
  /** The transcript so far (parts in order); `null` when there is none. */
  transcript(id: string): Promise<string | null>;
  /** Replaces the transcript with the person's edit. */
  setTranscript(id: string, text: string): Promise<MeetingRecording>;
  saveAnalysis(id: string, analysis: SaveAnalysis): Promise<SavedAnalysis>;
  analysis(id: string, analysisId: string): Promise<string>;
  removeAnalysis(id: string, analysisId: string): Promise<void>;
  /**
   * Shows the save dialog and writes the whole recording there as one WAV
   * file (to upload it elsewhere by hand); `null` when cancelled.
   */
  exportAudio(id: string, suggestedName: string): Promise<{ fileName: string } | null>;
  /** Shows the recording's folder in Explorer. */
  reveal(id: string): Promise<void>;
  /** Returns the unsubscribe. */
  onLive(listener: (live: MeetingLive | null) => void): () => void;
  /** Returns the unsubscribe. */
  onChanged(listener: (changed: MeetingChanged) => void): () => void;
}
