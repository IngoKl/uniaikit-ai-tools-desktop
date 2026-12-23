/**
 * Dictation (docs/architecture.md#dictation): the types the native core speaks and the
 * bridge to it. Push-to-talk runs entirely in the core (button, microphone,
 * recognition, paste); the UI edits settings, manages models and shows
 * progress. Audio and transcripts never pass through here.
 */

/**
 * The platform's dictation settings (`GET /api/v1/dictation/config/`,
 * contract `DictationConfig`, without the envelope). The native core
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
/** Where the „Hört zu …“ pill sits (`OverlayPosition` in the core). */
export type OverlayPosition =
  | "bottom_center"
  | "bottom_left"
  | "bottom_right"
  | "top_center"
  | "top_left"
  | "top_right";

export const OVERLAY_POSITIONS: readonly OverlayPosition[] = [
  "bottom_center",
  "bottom_left",
  "bottom_right",
  "top_center",
  "top_left",
  "top_right",
];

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
  /**
   * An optional second button „Diktieren + glätten“: dictates and always
   * tidies (watched only while the platform offers the cleanup).
   */
  cleanupBinding: DictationBinding | null;
  /** Where the overlay pill sits on the screen. */
  overlayPosition: OverlayPosition;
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
  /** Why the button cannot be watched (`shortcut_taken`, …); absent while it can. */
  bindingError?: string;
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
  /** Open set: `listening`, `recognizing`, `cleaning`, `idle`. */
  phase: "listening" | "recognizing" | "cleaning" | "idle" | (string & {});
  /** While `recognizing`: `server` when the recording is being sent to the platform. */
  route?: "local" | "server";
  /**
   * Open set: `pasted`, `focus_changed`, `password_field`, `elevated`, `blocked`, `failed`, `empty`,
   * `too_short`, `canceled` (Abbrechen in the overlay), `error`.
   */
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

/** The microphone test's meter (event `dictation:mic-level`); no audio. */
export interface MicLevel {
  /** 0..1. */
  level: number;
  /** `false` once the test stopped (by itself after a minute, by a dictation, on request). */
  active: boolean;
}

/** What the overlay pill shows (event `dictation:overlay`). */
export type OverlayState =
  | {
      phase: "listening";
      level: number;
      /** Whole seconds since the recording started. */
      elapsed?: number;
      secondsLeft?: number;
      lang?: string;
    }
  | { phase: "recognizing"; lang?: string }
  /** The recording is being sent to the platform and recognized there. */
  | { phase: "recognizing_remote"; lang?: string }
  /** The transcript is being tidied by the platform. */
  | { phase: "cleaning"; lang?: string }
  | { phase: "hidden"; lang?: string };

export interface DictationBridge {
  /**
   * Asks the core to fetch the platform's dictation settings now (the
   * settings view opened); the core's poller keeps them current otherwise.
   * Resolves with the new state. Models are named by id only.
   */
  refreshConfig(): Promise<DictationState>;
  state(): Promise<DictationState>;
  /**
   * Saves settings; refuses a newly chosen button another app holds, and
   * turning dictation on with one (`shortcut_taken`). One already set shows
   * as `bindingError` and does not hold up the other settings.
   */
  setSettings(settings: DictationSettings): Promise<DictationState>;
  /** The capture field opened or closed: the current button rests meanwhile. */
  capture(active: boolean): Promise<void>;
  microphones(): Promise<Microphone[]>;
  /**
   * Starts or stops the test of the chosen microphone; levels come through
   * `onMicLevel`. Refused while a dictation records (`microphone_busy`).
   */
  micTest(active: boolean): Promise<void>;
  /** Returns the unsubscribe. */
  onMicLevel(listener: (level: MicLevel) => void): () => void;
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
  cleanupBinding: null,
  overlayPosition: "bottom_center",
};

/** `MAX_REAL_TIME_FACTOR` in `src-tauri/src/dictation/engine.rs`: Automatisch stays local up to it. */
export const MAX_REAL_TIME_FACTOR = 0.3;

/** Whether the speed check found this PC fast enough (mirrors `Benchmark::fast_enough`). */
export function isFastEnough(benchmark: DictationBenchmark): boolean {
  return benchmark.realTimeFactor <= MAX_REAL_TIME_FACTOR;
}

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
