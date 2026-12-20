/**
 * The meeting recorder in the Tauri app: the core's `meeting_*` commands
 * and events. Command names stay in step with `src-tauri/src/commands.rs`
 * (and the app manifest in `src-tauri/build.rs`), event names with
 * `LIVE_EVENT` / `CHANGED_EVENT` in `src-tauri/src/meetings/mod.rs`.
 * Audio never passes through here; the core uploads it itself.
 */
import { invoke } from "@tauri-apps/api/core";
import type {
  MeetingChanged,
  MeetingDevices,
  MeetingDocumentInfo,
  MeetingLive,
  MeetingRecording,
  MeetingsBridge,
  SavedAnalysis,
} from "./meetings";
import { subscribeEvent } from "./tauriDictation";

export const MEETING_COMMANDS = {
  devices: "meeting_devices",
  start: "meeting_start",
  pause: "meeting_pause",
  resume: "meeting_resume",
  stop: "meeting_stop",
  live: "meeting_live",
  list: "meeting_list",
  get: "meeting_get",
  rename: "meeting_rename",
  remove: "meeting_delete",
  transcribe: "meeting_transcribe",
  cancelTranscription: "meeting_cancel_transcription",
  transcript: "meeting_transcript",
  setTranscript: "meeting_set_transcript",
  saveAnalysis: "meeting_save_analysis",
  analysis: "meeting_analysis",
  removeAnalysis: "meeting_delete_analysis",
  exportAudio: "meeting_export_audio",
  reveal: "meeting_reveal",
  document: "meeting_document",
  setShared: "meeting_set_shared",
  synced: "meeting_synced",
  settle: "meeting_settle",
  applyDocument: "meeting_apply_document",
  unlink: "meeting_unlink",
} as const;

export const MEETING_EVENTS = {
  live: "meeting://live",
  changed: "meeting://changed",
} as const;

export function createTauriMeetings(): MeetingsBridge {
  const c = MEETING_COMMANDS;
  return {
    devices: () => invoke<MeetingDevices>(c.devices),
    start: (request) => invoke<MeetingRecording>(c.start, { request }),
    pause: () => invoke<void>(c.pause),
    resume: () => invoke<void>(c.resume),
    stop: () => invoke<MeetingRecording | null>(c.stop),
    live: () => invoke<MeetingLive | null>(c.live),
    list: () => invoke<MeetingRecording[]>(c.list),
    get: (id) => invoke<MeetingRecording>(c.get, { id }),
    rename: (id, title) => invoke<MeetingRecording>(c.rename, { id, title }),
    remove: (id) => invoke<void>(c.remove, { id }),
    transcribe: (id, request) => invoke<MeetingRecording>(c.transcribe, { id, request }),
    cancelTranscription: (id) => invoke<void>(c.cancelTranscription, { id }),
    transcript: (id) => invoke<string | null>(c.transcript, { id }),
    setTranscript: (id, text) => invoke<MeetingRecording>(c.setTranscript, { id, text }),
    saveAnalysis: (id, analysis) => invoke<SavedAnalysis>(c.saveAnalysis, { id, analysis }),
    analysis: (id, analysisId) => invoke<string>(c.analysis, { id, analysisId }),
    removeAnalysis: (id, analysisId) => invoke<void>(c.removeAnalysis, { id, analysisId }),
    exportAudio: (id, suggestedName) =>
      invoke<{ fileName: string } | null>(c.exportAudio, { id, suggestedName }),
    reveal: (id) => invoke<void>(c.reveal, { id }),
    document: (id) => invoke<MeetingDocumentInfo>(c.document, { id }),
    setShared: (id, shared) => invoke<MeetingRecording>(c.setShared, { id, shared }),
    synced: (id, revision) => invoke<MeetingRecording>(c.synced, { id, revision }),
    settle: (id, document) => invoke<MeetingRecording | null>(c.settle, { id, document }),
    applyDocument: (id, document) => invoke<MeetingRecording>(c.applyDocument, { id, document }),
    unlink: (id) => invoke<MeetingRecording>(c.unlink, { id }),
    onLive: (listener) => subscribeEvent<MeetingLive | null>(MEETING_EVENTS.live, listener),
    onChanged: (listener) => subscribeEvent<MeetingChanged>(MEETING_EVENTS.changed, listener),
  };
}
