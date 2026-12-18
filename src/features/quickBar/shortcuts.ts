/**
 * The quick bar's shortcuts: `SHORTCUTS` in `src-tauri/src/quick_bar.rs`,
 * which validates them; the first is the default.
 */
import type { TFunction } from "i18next";

export const QUICK_BAR_SHORTCUTS = ["Ctrl+Alt+Space", "Ctrl+Shift+Space", "Ctrl+Shift+U"] as const;
export type QuickBarShortcut = (typeof QUICK_BAR_SHORTCUTS)[number];
export const DEFAULT_SHORTCUT: QuickBarShortcut = QUICK_BAR_SHORTCUTS[0];

export function parseShortcut(raw: unknown): QuickBarShortcut {
  return QUICK_BAR_SHORTCUTS.find((known) => known === raw) ?? DEFAULT_SHORTCUT;
}

const KEY_NAMES = ["Ctrl", "Alt", "Shift", "Space"] as const;

/** A combo as Windows names its keys in the person's language: „Strg+Alt+Leertaste“. */
export function shortcutLabel(t: TFunction, shortcut: string): string {
  return shortcut
    .split("+")
    .map((key) =>
      (KEY_NAMES as readonly string[]).includes(key)
        ? t(`quickBar.keys.${key as (typeof KEY_NAMES)[number]}`)
        : key,
    )
    .join("+");
}
