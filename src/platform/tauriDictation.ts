/**
 * Dictation in the Tauri app: the core's `dictation_*` commands and events.
 * Command names stay in step with `src-tauri/src/commands.rs` (and the app
 * manifest in `src-tauri/build.rs`), event names with `STATUS_EVENT` /
 * `MODEL_EVENT` / `STATE_EVENT` in `src-tauri/src/dictation/mod.rs`. The
 * core fetches the platform's settings itself; nothing here hands it a
 * catalog.
 */
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  DictationBridge,
  DictationModelProgress,
  DictationState,
  DictationStatus,
  MicLevel,
  Microphone,
} from "./dictation";

export const DICTATION_COMMANDS = {
  refreshConfig: "dictation_refresh_config",
  state: "dictation_state",
  setSettings: "dictation_set_settings",
  capture: "dictation_capture",
  microphones: "dictation_microphones",
  micTest: "dictation_mic_test",
  modelDownload: "dictation_model_download",
  modelCancel: "dictation_model_cancel",
  modelDelete: "dictation_model_delete",
} as const;

export const DICTATION_EVENTS = {
  status: "dictation:status",
  model: "dictation:model",
  state: "dictation:state",
  micLevel: "dictation:mic-level",
  /** To the overlay window only. */
  overlay: "dictation:overlay",
} as const;

/** The window the core sends app events to (`tray::MAIN_WINDOW`). */
export const MAIN_WINDOW = "main";

/**
 * `listen` is async; this hands back a plain unsubscribe that also works
 * before it settled. `target` is the window label the core emits to, so a
 * listener takes only events meant for its window.
 */
export function subscribeEvent<T>(
  event: string,
  listener: (payload: T) => void,
  target: string = MAIN_WINDOW,
): () => void {
  let stopped = false;
  let unlisten: UnlistenFn | undefined;
  void listen<T>(event, (e) => listener(e.payload), { target })
    .then((stop) => {
      if (stopped) stop();
      else unlisten = stop;
    })
    .catch((error: unknown) => console.warn(`cannot listen to ${event}`, error));
  return () => {
    stopped = true;
    unlisten?.();
  };
}

export function createTauriDictation(): DictationBridge {
  return {
    refreshConfig: () => invoke<DictationState>(DICTATION_COMMANDS.refreshConfig),
    state: () => invoke<DictationState>(DICTATION_COMMANDS.state),
    setSettings: (settings) => invoke<DictationState>(DICTATION_COMMANDS.setSettings, { settings }),
    capture: (active) => invoke<void>(DICTATION_COMMANDS.capture, { active }),
    microphones: () => invoke<Microphone[]>(DICTATION_COMMANDS.microphones),
    micTest: (active) => invoke<void>(DICTATION_COMMANDS.micTest, { active }),
    onMicLevel: (listener) => subscribeEvent<MicLevel>(DICTATION_EVENTS.micLevel, listener),
    downloadModel: (id) => invoke<void>(DICTATION_COMMANDS.modelDownload, { id }),
    cancelDownload: (id) => invoke<void>(DICTATION_COMMANDS.modelCancel, { id }),
    deleteModel: (id) => invoke<void>(DICTATION_COMMANDS.modelDelete, { id }),
    onStatus: (listener) => subscribeEvent<DictationStatus>(DICTATION_EVENTS.status, listener),
    onModelProgress: (listener) =>
      subscribeEvent<DictationModelProgress>(DICTATION_EVENTS.model, listener),
    onState: (listener) => subscribeEvent<DictationState>(DICTATION_EVENTS.state, listener),
  };
}
