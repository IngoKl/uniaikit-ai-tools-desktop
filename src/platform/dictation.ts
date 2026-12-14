/**
 * Dictation (decision 0008): the types the native core speaks and the
 * bridge to it. Push-to-talk runs entirely in the core (button, microphone,
 * recognition, paste); the UI edits settings, manages models and shows
 * progress. Audio and transcripts never pass through here.
 */

/**
 * The platform's dictation settings (`GET /api/v1/dictation/config/`,
 * contract 1.2.0 `DictationConfig`, without the envelope). The native core
 * fetches them itself and never takes them from the web view; the UI sees
 * only the resulting `DictationState`. This type stays for the browser
 * stand-in (`fakeDictation.ts`), which plays the core's part.
 */
export interface DictationConfig {
  local: boolean;
  server: { available: boolean; tool_id: string };
  cleanup: { available: boolean; tool_id: string };
  max_seconds: number;
  models: DictationCatalogModel[];
}

export interface DictationCatalogModel {
  id: string;
  /** Open set: `sherpa_onnx`, `whisper_cpp`. */
  engine: string;
  /** Open set: `tar_bz2`, `file`. */
  packaging: string;
  label: string;
  languages: string[];
  url: string;
  sha256: string;
  bytes: number;
  license: string;
  recommended: boolean;
}

/** The bound button: a combo, a lone modifier or a mouse side button. */
export type DictationBinding =
  | { kind: "shortcut"; value: string }
  | { kind: "lone_key"; value: "right_ctrl" | "right_alt" }
  | { kind: "mouse_button"; value: "x1" | "x2" };

export const COPILOT_SHORTCUT = "Shift+Super+F23";

export type DictationTriggerMode = "hold" | "toggle";
export type DictationEngineMode = "local" | "server" | "auto";
export type DictationLanguage = "auto" | "de" | "en";

export interface DictationSettings {
  enabled: boolean;
  binding: DictationBinding;
  triggerMode: DictationTriggerMode;
  /** A microphone id; `null`: the default microphone. */
  microphone: string | null;
  language: DictationLanguage;
  engine: DictationEngineMode;
  /** A catalog model id; `null`: the recommended one. */
  modelId: string | null;
  cleanup: boolean;
}

export type DictationModelState = "not_installed" | "downloading" | "installing" | "installed";

export interface DictationModelStatus {
  id: string;
  label: string;
  languages: string[];
  license: string;
  bytes: number;
  recommended: boolean;
  state: DictationModelState;
  received: number;
}

export interface DictationBenchmark {
  realTimeFactor: number;
  loadSeconds: number;
}

export interface DictationState {
  /** The core has the platform's settings (dictation is on there). */
  configured: boolean;
  /** The button is being watched. */
  active: boolean;
  settings: DictationSettings;
  models: DictationModelStatus[];
  serverAvailable: boolean;
  cleanupAvailable: boolean;
  maxSeconds: number;
  benchmark: DictationBenchmark | null;
}

export interface Microphone {
  id: string;
  name: string;
  isDefault: boolean;
}

/** The phase and outcome of a dictation (never its text). */
export interface DictationStatus {
  phase: "listening" | "recognizing" | "idle";
  /** Open set: `pasted`, `focus_changed`, `blocked`, `failed`, `empty`, `too_short`, `error`. */
  outcome?: string;
  /** The error code with `outcome: "error"`. */
  code?: string;
}

export interface DictationModelProgress {
  id: string;
  state: DictationModelState;
  received: number;
  total: number;
  /** Why the download stopped, when it did. */
  code?: string;
}

/** What the overlay pill shows (event `dictation:overlay`). */
export type OverlayState =
  | { phase: "listening"; level: number; secondsLeft?: number; lang?: string }
  | { phase: "recognizing"; lang?: string }
  | { phase: "hidden"; lang?: string };

export interface DictationBridge {
  /**
   * Asks the core to fetch the platform's dictation settings now (the
   * settings view opened); the core's poller keeps them current otherwise.
   * Resolves with the new state. Models are named by id only.
   */
  refreshConfig(): Promise<DictationState>;
  state(): Promise<DictationState>;
  /** Saves settings; refuses a button another app holds (`shortcut_taken`). */
  setSettings(settings: DictationSettings): Promise<DictationState>;
  /** The capture field opened or closed: the current button rests meanwhile. */
  capture(active: boolean): Promise<void>;
  microphones(): Promise<Microphone[]>;
  /** Resolves once the model is downloaded, verified and unpacked. */
  downloadModel(id: string): Promise<void>;
  cancelDownload(id: string): Promise<void>;
  deleteModel(id: string): Promise<void>;
  /** Returns the unsubscribe. */
  onStatus(listener: (status: DictationStatus) => void): () => void;
  /** Returns the unsubscribe. */
  onModelProgress(listener: (progress: DictationModelProgress) => void): () => void;
  /** The state, whenever the platform's settings change (fetched, or cleared on sign-out). */
  onState(listener: (state: DictationState) => void): () => void;
}

export const DEFAULT_DICTATION_SETTINGS: DictationSettings = {
  enabled: false,
  binding: { kind: "lone_key", value: "right_ctrl" },
  triggerMode: "hold",
  microphone: null,
  language: "auto",
  engine: "local",
  modelId: null,
  cleanup: false,
};

/** `MAX_MODEL_BYTES` in `src-tauri/src/dictation/catalog.rs`. */
export const MAX_MODEL_BYTES = 3 * 1024 * 1024 * 1024;

/** The models this build can run (mirrors `CatalogModel::is_usable` in the core). */
export function isUsableModel(model: DictationCatalogModel): boolean {
  return (
    model.engine === "sherpa_onnx" &&
    model.packaging === "tar_bz2" &&
    /^[0-9a-f]{64}$/.test(model.sha256) &&
    model.bytes > 0 &&
    model.bytes <= MAX_MODEL_BYTES &&
    model.url.startsWith("https://")
  );
}
