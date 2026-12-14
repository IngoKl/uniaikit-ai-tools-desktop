/**
 * The overlay pill's only links to the core: it listens to its state events
 * (`dictation:overlay`, emitted to its window alone, and listened for with
 * that window as the target) and has two buttons. Its capability allows
 * listening and exactly `dictation_overlay_stop` / `dictation_overlay_cancel`.
 */
import { invoke, isTauri } from "@tauri-apps/api/core";
import type { OverlayState } from "./dictation";
import { DICTATION_EVENTS, subscribeEvent } from "./tauriDictation";

/** `OVERLAY_WINDOW` in `src-tauri/src/dictation/overlay.rs`. */
const OVERLAY_WINDOW = "dictation-overlay";

/** Command names in `src-tauri/src/commands.rs` (granted to the overlay only). */
export const OVERLAY_COMMANDS = {
  stop: "dictation_overlay_stop",
  cancel: "dictation_overlay_cancel",
} as const;

/** Calls `listener` with every state; returns the unsubscribe. A no-op outside the app. */
export function listenOverlayState(listener: (state: OverlayState) => void): () => void {
  if (!isTauri()) return () => {};
  return subscribeEvent<OverlayState>(DICTATION_EVENTS.overlay, listener, OVERLAY_WINDOW);
}

/** „Stopp“: ends the recording and recognises it. */
export function stopRecording(): void {
  if (isTauri()) void invoke(OVERLAY_COMMANDS.stop).catch(() => {});
}

/** „Abbrechen“: drops the recording unheard. */
export function cancelRecording(): void {
  if (isTauri()) void invoke(OVERLAY_COMMANDS.cancel).catch(() => {});
}
