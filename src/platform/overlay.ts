/**
 * The overlay pill's only link to the core: it listens to its state events
 * (`dictation:overlay`, emitted to its window alone, and listened for with
 * that window as the target). Its capability allows listening and nothing
 * else; no app command is granted to it.
 */
import { isTauri } from "@tauri-apps/api/core";
import type { OverlayState } from "./dictation";
import { DICTATION_EVENTS, subscribeEvent } from "./tauriDictation";

/** `OVERLAY_WINDOW` in `src-tauri/src/dictation/overlay.rs`. */
const OVERLAY_WINDOW = "dictation-overlay";

/** Calls `listener` with every state; returns the unsubscribe. A no-op outside the app. */
export function listenOverlayState(listener: (state: OverlayState) => void): () => void {
  if (!isTauri()) return () => {};
  return subscribeEvent<OverlayState>(DICTATION_EVENTS.overlay, listener, OVERLAY_WINDOW);
}
