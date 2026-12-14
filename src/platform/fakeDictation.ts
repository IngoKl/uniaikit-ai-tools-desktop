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
  type DictationBridge,
  type DictationConfig,
  type DictationModelProgress,
  type DictationModelStatus,
  type DictationSettings,
  type DictationState,
  type DictationStatus,
  isUsableModel,
  type Microphone,
} from "./dictation";
import { checkBinding } from "./dictationBinding";

export interface FakeDictationOptions {
  microphones?: Microphone[];
  /** Combos another app "holds": saving one answers `shortcut_taken`. */
  takenShortcuts?: string[];
  /** Milliseconds between download steps; 0 in tests. */
  stepMs?: number;
}

export interface FakeDictation extends DictationBridge {
  /** Plays a status event, as the core does during a dictation. */
  simulate(status: DictationStatus): void;
  /**
   * Plays the core receiving the platform's settings (`null`: off or
   * signed out) and announces the new state, as the core's poller does.
   */
  setPlatformConfig(config: DictationConfig | null): void;
}

const SAMPLE_MICROPHONES: Microphone[] = [
  { id: "wasapi:default-mic", name: "Mikrofon (Realtek Audio)", isDefault: true },
  { id: "wasapi:headset", name: "Headset (USB)", isDefault: false },
];

function bridgeError(code: string): BridgeError {
  return { code, message: code };
}

export function createFakeDictation(options: FakeDictationOptions = {}): FakeDictation {
  const stepMs = options.stepMs ?? 300;
  let config: DictationConfig | null = null;
  let settings: DictationSettings = { ...DEFAULT_DICTATION_SETTINGS };
  let capturing = false;
  const installed = new Set<string>();
  const progress = new Map<string, number>();
  const cancelled = new Set<string>();
  const statusListeners = new Set<(status: DictationStatus) => void>();
  const modelListeners = new Set<(progress: DictationModelProgress) => void>();
  const stateListeners = new Set<(state: DictationState) => void>();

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

  const state = (): DictationState => ({
    configured: config !== null,
    active: config !== null && settings.enabled && !capturing,
    settings,
    models: models(),
    serverAvailable: false,
    cleanupAvailable: false,
    maxSeconds: config?.max_seconds ?? 300,
    benchmark: null,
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
      if (
        next.enabled &&
        check.binding.kind === "shortcut" &&
        options.takenShortcuts?.includes(check.binding.value)
      ) {
        throw bridgeError("shortcut_taken");
      }
      settings = { ...next, binding: check.binding };
      return state();
    },
    capture: async (active) => {
      capturing = active;
    },
    microphones: async () => options.microphones ?? SAMPLE_MICROPHONES,
    downloadModel: async (id) => {
      const model = catalogModel(id);
      if (progress.has(id)) throw bridgeError("model_busy");
      cancelled.delete(id);
      for (const share of [0, 0.25, 0.5, 0.75, 1]) {
        if (cancelled.has(id)) {
          progress.delete(id);
          emitModel({
            id,
            state: "not_installed",
            received: 0,
            total: model.bytes,
            code: "model_download_cancelled",
          });
          throw bridgeError("model_download_cancelled");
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
      cancelled.add(id);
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
      for (const listener of statusListeners) listener(status);
    },
    setPlatformConfig: (next) => {
      config = next;
      const current = state();
      for (const listener of stateListeners) listener(current);
    },
  };
}
