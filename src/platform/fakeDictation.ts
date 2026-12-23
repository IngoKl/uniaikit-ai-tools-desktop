/**
 * Dictation without the native core: for `npm run dev:mock` and tests.
 * Keeps settings in memory, checks bindings like the core, "downloads"
 * models in a few progress steps and can play a dictation's status events
 * (`simulate`). Error codes are the core's. The core fetches the
 * platform's settings itself; here `setPlatformConfig` plays that fetch.
 */
import type { BridgeError } from "./bridge";
import {
  DEFAULT_DICTATION_SETTINGS,
  type DictationBenchmark,
  type DictationBridge,
  type DictationConfig,
  type DictationModelProgress,
  type DictationModelStatus,
  type DictationSettings,
  type DictationState,
  type DictationStatus,
  isUsableModel,
  type MicLevel,
  type Microphone,
} from "./dictation";
import { checkBinding } from "./dictationBinding";

export interface FakeDictationOptions {
  microphones?: Microphone[];
  /** Combos another app "holds": choosing one answers `shortcut_taken`. */
  takenShortcuts?: string[];
  /** Milliseconds between download steps; 0 in tests. */
  stepMs?: number;
  /** The speed check's result, as the core keeps it. */
  benchmark?: DictationBenchmark | null;
  /** Free bytes on the models' volume; too few answers `not_enough_disk_space`. */
  freeBytes?: number;
  /** Milliseconds between test meter levels; 0: none on a timer (tests use `emitMicLevel`). */
  levelMs?: number;
}

export interface FakeDictation extends DictationBridge {
  /** Plays a status event, as the core does during a dictation. */
  simulate(status: DictationStatus): void;
  /**
   * Plays the core receiving the platform's settings (`null`: off or
   * signed out) and announces the new state, as the core's poller does.
   */
  setPlatformConfig(config: DictationConfig | null): void;
  /** Plays a meter level of the microphone test, as the core does while it runs. */
  emitMicLevel(level: MicLevel): void;
  /** Whether the microphone test runs. */
  micTesting(): boolean;
}

const SAMPLE_MICROPHONES: Microphone[] = [
  { id: "wasapi:default-mic", name: "Mikrofon (Realtek Audio)", isDefault: true },
  { id: "wasapi:headset", name: "Headset (USB)", isDefault: false },
];

function bridgeError(code: string): BridgeError {
  return { code, message: code };
}

/** `DISK_MARGIN` in `src-tauri/src/dictation/models.rs`. */
const DISK_MARGIN = 256 * 1024 * 1024;

/** `space_needed` in the core: the rest of the archive, its unpacked copy, a margin. */
export function spaceNeeded(modelBytes: number, already: number): number {
  return Math.max(0, modelBytes - already) + modelBytes + Math.floor(modelBytes / 4) + DISK_MARGIN;
}

export function createFakeDictation(options: FakeDictationOptions = {}): FakeDictation {
  const stepMs = options.stepMs ?? 300;
  let config: DictationConfig | null = null;
  let settings: DictationSettings = { ...DEFAULT_DICTATION_SETTINGS };
  let capturing = false;
  const installed = new Set<string>();
  const progress = new Map<string, number>();
  const canceled = new Set<string>();
  const statusListeners = new Set<(status: DictationStatus) => void>();
  const modelListeners = new Set<(progress: DictationModelProgress) => void>();
  const stateListeners = new Set<(state: DictationState) => void>();
  const micLevelListeners = new Set<(level: MicLevel) => void>();
  const levelMs = options.levelMs ?? 60;
  let micTimer: ReturnType<typeof setInterval> | undefined;
  let micTesting = false;
  const emitMicLevel = (level: MicLevel) => {
    for (const listener of micLevelListeners) listener(level);
  };
  const stopMicTest = () => {
    if (micTimer !== undefined) clearInterval(micTimer);
    micTimer = undefined;
    if (micTesting) {
      micTesting = false;
      emitMicLevel({ level: 0, active: false });
    }
  };

  const models = (): DictationModelStatus[] =>
    (config?.models ?? []).filter(isUsableModel).map((model) => {
      const received = progress.get(model.id);
      return {
        id: model.id,
        label: model.label,
        languages: model.languages,
        license: model.license,
        bytes: model.bytes,
        recommended: model.recommended,
        state: installed.has(model.id)
          ? "installed"
          : received !== undefined
            ? "downloading"
            : "not_installed",
        received: installed.has(model.id) ? model.bytes : (received ?? 0),
      };
    });

  /** The first button of `of` another app holds, as `watch_button` in the core finds it. */
  const takenButton = (of: DictationSettings): string | undefined => {
    if (config === null || !of.enabled || capturing) return undefined;
    const cleanup = config.cleanup.available && config.cleanup.tool_id !== "";
    return [of.binding, cleanup ? of.cleanupBinding : null]
      .flatMap((button) => (button?.kind === "shortcut" ? [button.value] : []))
      .find((combo) => options.takenShortcuts?.includes(combo));
  };

  const state = (): DictationState => ({
    configured: config !== null,
    active:
      config !== null && settings.enabled && !capturing && takenButton(settings) === undefined,
    ...(takenButton(settings) !== undefined && { bindingError: "shortcut_taken" }),
    settings,
    models: models(),
    serverAvailable: config?.server.available === true && config.server.tool_id !== "",
    cleanupAvailable: config?.cleanup.available === true && config.cleanup.tool_id !== "",
    maxSeconds: config?.max_seconds ?? 300,
    benchmark: options.benchmark ?? null,
  });

  const emitModel = (event: DictationModelProgress) => {
    for (const listener of modelListeners) listener(event);
  };
  const wait = () => new Promise((resolve) => setTimeout(resolve, stepMs));
  const catalogModel = (id: string) => {
    const model = config?.models.filter(isUsableModel).find((m) => m.id === id);
    if (model === undefined) throw bridgeError("model_unknown");
    return model;
  };

  return {
    refreshConfig: async () => state(),
    state: async () => state(),
    setSettings: async (next) => {
      const check = checkBinding(next.binding);
      if (!check.ok) throw bridgeError(check.code);
      let cleanupBinding = null;
      if (next.cleanupBinding !== null) {
        const second = checkBinding(next.cleanupBinding);
        if (!second.ok) throw bridgeError(second.code);
        // One button cannot mean two things.
        if (JSON.stringify(second.binding) === JSON.stringify(check.binding)) {
          throw bridgeError("binding_invalid");
        }
        cleanupBinding = second.binding;
      }
      const checked = { ...next, binding: check.binding, cleanupBinding };
      const taken = takenButton(checked);
      // `asks_anew_for` in the core: a button already set holds nothing up.
      const known = [settings.binding, settings.cleanupBinding].some(
        (button) => button?.kind === "shortcut" && button.value === taken,
      );
      if (taken !== undefined && !(settings.enabled && known)) throw bridgeError("shortcut_taken");
      settings = checked;
      return state();
    },
    capture: async (active) => {
      capturing = active;
    },
    microphones: async () => options.microphones ?? SAMPLE_MICROPHONES,
    micTest: async (active) => {
      if (!active) {
        stopMicTest();
        return;
      }
      if (config === null) throw bridgeError("dictation_not_configured");
      micTesting = true;
      if (levelMs > 0 && micTimer === undefined) {
        // Something like speech: a wobbling level.
        micTimer = setInterval(
          () => emitMicLevel({ level: 0.2 + Math.random() * 0.6, active: true }),
          levelMs,
        );
      }
    },
    onMicLevel: (listener) => {
      micLevelListeners.add(listener);
      return () => micLevelListeners.delete(listener);
    },
    downloadModel: async (id) => {
      const model = catalogModel(id);
      if (progress.has(id)) throw bridgeError("model_busy");
      if (options.freeBytes !== undefined && options.freeBytes < spaceNeeded(model.bytes, 0)) {
        emitModel({
          id,
          state: "not_installed",
          received: 0,
          total: model.bytes,
          code: "not_enough_disk_space",
        });
        throw bridgeError("not_enough_disk_space");
      }
      canceled.delete(id);
      for (const share of [0, 0.25, 0.5, 0.75, 1]) {
        if (canceled.has(id)) {
          progress.delete(id);
          emitModel({
            id,
            state: "not_installed",
            received: 0,
            total: model.bytes,
            code: "model_download_canceled",
          });
          throw bridgeError("model_download_canceled");
        }
        const received = Math.round(model.bytes * share);
        progress.set(id, received);
        emitModel({ id, state: "downloading", received, total: model.bytes });
        await wait();
      }
      progress.delete(id);
      installed.add(id);
      emitModel({ id, state: "installed", received: model.bytes, total: model.bytes });
    },
    cancelDownload: async (id) => {
      catalogModel(id);
      canceled.add(id);
    },
    deleteModel: async (id) => {
      catalogModel(id);
      if (progress.has(id)) throw bridgeError("model_busy");
      installed.delete(id);
    },
    onStatus: (listener) => {
      statusListeners.add(listener);
      return () => statusListeners.delete(listener);
    },
    onModelProgress: (listener) => {
      modelListeners.add(listener);
      return () => modelListeners.delete(listener);
    },
    onState: (listener) => {
      stateListeners.add(listener);
      return () => stateListeners.delete(listener);
    },
    simulate: (status) => {
      // A dictation takes the microphone from the test, as in the core.
      if (status.phase === "listening") stopMicTest();
      for (const listener of statusListeners) listener(status);
    },
    emitMicLevel,
    micTesting: () => micTesting,
    setPlatformConfig: (next) => {
      config = next;
      const current = state();
      for (const listener of stateListeners) listener(current);
    },
  };
}
