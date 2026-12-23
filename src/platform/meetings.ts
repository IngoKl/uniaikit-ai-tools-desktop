/**
 * The meeting recorder (docs/architecture.md#meeting-recorder): the types the
 * native core speaks and the bridge to it.
 *
 * The core records the microphone and, if the person wants, the PC's own
 * sound (WASAPI loopback), mixes both to 16 kHz mono and writes the audio
 * to disk as it arrives, in WAV parts of ten minutes, so a crash or a
 * power cut loses at most a few seconds. Recordings are kept per instance
 * and account and are not wiped on sign-out; only the person deletes them
 * (for good).
 *
 * Audio never enters the web view: the core cuts it into the parts the
 * platform takes and uploads them itself (`createRun` of the transcription
 * tool, `source: meeting_recorder`), or, with `local`, recognizes them on
 * this PC with dictation's installed model. The transcript is text and comes to
 * the UI, which runs the analyses on it like any other text tool and hands
 * their results back to keep them with the recording.
 */
import type { components } from "@/api/generated/schema";

type Schemas = components["schemas"];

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
  /** Share the recording with the platform once it has a transcript (the person's default). */
  share?: boolean;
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
  /** A new run stopped part way (`partial`): the text is still the earlier one. */
  previousKept?: boolean;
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
  /** The audio was deleted after its 30 days; the length and the texts stay. */
  audioRemoved?: boolean;
  sources: { microphone: boolean; system: boolean };
  state: MeetingState;
  transcript: TranscriptInfo;
  /** Newest first. */
  analyses: SavedAnalysis[];
  share: ShareInfo;
}

/** Whether a recording is shared with the platform's „Meetings“. */
export interface ShareInfo {
  shared: boolean;
  /** The meeting's id on the platform, once it has one. */
  platformId: string | null;
  /** The platform's revision at the last sync; `null` before the first. */
  revision: number | null;
}

/** A meeting in the platform's file format (`uniaikit.meeting`, version 1). */
export type MeetingDocument = Schemas["MeetingDocument"];

/** The recording in the platform's format, with what a sync needs. */
export interface MeetingDocumentInfo {
  document: MeetingDocument;
  shared: boolean;
  /** The platform's revision at the last sync; `null` before the first. */
  revision: number | null;
  /** The recording changed here since the last sync (always before the first). */
  localChanged: boolean;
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
  /**
   * Transcribe on this PC with dictation's installed model (the audio stays
   * here; `toolId` and `fields` are not used). Fails with `model_not_installed`
   * when there is none.
   */
  local?: boolean;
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
  /** Deletes the recording with its transcript and analyses for good; the platform's copy stays. */
  remove(id: string): Promise<void>;
  /**
   * Starts (or resumes) the transcription in the background; progress
   * arrives as `meeting://changed`. Each part is uploaded by the core.
   */
  transcribe(id: string, request: TranscribeMeeting): Promise<MeetingRecording>;
  /**
   * Stops a running transcription (on this PC after the current slice of a
   * part); parts done are kept. A transcript from an earlier run stays until
   * a new one is complete.
   */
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
   * file (to upload it elsewhere by hand); `null` when canceled.
   */
  exportAudio(id: string, suggestedName: string): Promise<{ fileName: string } | null>;
  /** Shows the recording's folder in Explorer. */
  reveal(id: string): Promise<void>;
  /**
   * The recording as a meeting document (written next to it), with its sync
   * state; `no_transcript` while it has no transcript.
   */
  document(id: string): Promise<MeetingDocumentInfo>;
  /** Shares the recording with the platform or keeps it on this PC only. */
  setShared(id: string, shared: boolean): Promise<MeetingRecording>;
  /** The platform took the recording's document at `revision`. */
  synced(id: string, revision: number): Promise<MeetingRecording>;
  /**
   * When the platform's copy holds the same content as the recording (the
   * core's content hash), records its revision as synced and answers the
   * recording; `null` when they differ. `invalid_argument` for another
   * meeting's document.
   */
  settle(id: string, document: MeetingDocument): Promise<MeetingRecording | null>;
  /**
   * Takes the platform's copy: title, transcript (speakers kept in the
   * document) and notes as the analyses. `invalid_argument` for another
   * meeting's document; `meeting_busy`/`transcription_running` while busy.
   */
  applyDocument(id: string, document: MeetingDocument): Promise<MeetingRecording>;
  /** The platform no longer has the meeting; the recording stays here, not shared. */
  unlink(id: string): Promise<MeetingRecording>;
  /** Returns the unsubscribe. */
  onLive(listener: (live: MeetingLive | null) => void): () => void;
  /** Returns the unsubscribe. */
  onChanged(listener: (changed: MeetingChanged) => void): () => void;
}
