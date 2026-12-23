/**
 * The language of a window without an account of its own (the mini timer,
 * Nib's desktop window): the core names it in the page's address and, when
 * it changes, by an event to the window (`src-tauri/src/window_titles.rs`).
 */
import { isTauri } from "@tauri-apps/api/core";
import { subscribeEvent } from "./tauriDictation";

/** `LANGUAGE_EVENT` in `src-tauri/src/window_titles.rs`. */
const LANGUAGE_EVENT = "window://language";

/** What the page was opened with; `null` outside the app. */
export function openedLanguage(): string | null {
  return new URLSearchParams(window.location.search).get("lang");
}

/** Told the new language whenever it changes, for the window named `label`. */
export function onWindowLanguage(label: string, listener: (lang: string) => void): () => void {
  if (!isTauri()) return () => {};
  return subscribeEvent<{ lang: string }>(LANGUAGE_EVENT, ({ lang }) => listener(lang), label);
}
