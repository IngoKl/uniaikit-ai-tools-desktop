/**
 * The quick bar window's own link to the core (`src-tauri/src/quick_bar.rs`):
 * hiding itself, hearing that it was shown again and reading the
 * clipboard's text. Everything else it does through the ordinary bridge,
 * within its capability (`quick-bar`).
 */
import { invoke, isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { COMMANDS } from "./tauri";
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
  /**
   * The clipboard's text to offer, cleaned; `null` while the person's
   * setting is off, without text, or for a password manager's secret.
   */
  clipboardText(): Promise<string | null>;
}

/**
 * In the browser (dev, tests) the page is the window: nothing to hide, and
 * the clipboard is the browser's (it asks for permission; none: `null`).
 */
export function createQuickBarWindow(): QuickBarWindow {
  if (!isTauri()) {
    return {
      hide: () => Promise.resolve(),
      onShown: () => () => {},
      clipboardText: async () => {
        try {
          const text = (await navigator.clipboard?.readText()) ?? "";
          return text.trim() === "" ? null : text;
        } catch {
          return null;
        }
      },
    };
  }
  return {
    hide: () => getCurrentWindow().hide(),
    onShown: (listener) => subscribeEvent<unknown>(SHOWN_EVENT, () => listener(), QUICK_BAR_WINDOW),
    clipboardText: () => invoke<string | null>(COMMANDS.quickBarClipboard),
  };
}
