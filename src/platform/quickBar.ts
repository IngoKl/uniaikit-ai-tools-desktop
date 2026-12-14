/**
 * The quick bar window's own link to the core (`src-tauri/src/quick_bar.rs`):
 * hiding itself and hearing that it was shown again. Everything else it
 * does through the ordinary bridge, within its capability (`quick-bar`).
 */
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { subscribeEvent } from "./tauriDictation";

/** `QUICK_BAR_WINDOW` in `src-tauri/src/quick_bar.rs`. */
export const QUICK_BAR_WINDOW = "quick-bar";
/** `SHOWN_EVENT` in `src-tauri/src/quick_bar.rs`. */
const SHOWN_EVENT = "quickbar://shown";

export interface QuickBarWindow {
  /** Hides the window; a run keeps going and shows when it comes back. */
  hide(): Promise<void>;
  /** Called each time the shortcut or the tray brings the window up. */
  onShown(listener: () => void): () => void;
}

/** In the browser (dev, tests) the page is the window: nothing to hide. */
export function createQuickBarWindow(): QuickBarWindow {
  if (!isTauri()) {
    return { hide: () => Promise.resolve(), onShown: () => () => {} };
  }
  return {
    hide: () => getCurrentWindow().hide(),
    onShown: (listener) => subscribeEvent<unknown>(SHOWN_EVENT, () => listener(), QUICK_BAR_WINDOW),
  };
}
