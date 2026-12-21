/**
 * Nibdive's shortcuts: `SHORTCUTS` in
 * `src-tauri/src/screen_agent/pill.rs`, which validates them; the first is
 * the default.
 */
import type { TFunction } from "i18next";

export const AGENT_SHORTCUTS = ["Ctrl+Alt+K", "Ctrl+Alt+J", "Ctrl+Alt+G"] as const;
export type AgentShortcut = (typeof AGENT_SHORTCUTS)[number];
export const DEFAULT_AGENT_SHORTCUT: AgentShortcut = AGENT_SHORTCUTS[0];

export function parseAgentShortcut(raw: unknown): AgentShortcut {
  return AGENT_SHORTCUTS.find((known) => known === raw) ?? DEFAULT_AGENT_SHORTCUT;
}

const KEY_NAMES = ["Ctrl", "Alt", "Shift", "Space"] as const;

/** A combo as Windows names its keys in the person's language: „Strg+Alt+K“. */
export function agentShortcutLabel(t: TFunction, shortcut: string): string {
  return shortcut
    .split("+")
    .map((key) =>
      (KEY_NAMES as readonly string[]).includes(key)
        ? t(`desktopAgent.keys.${key as (typeof KEY_NAMES)[number]}`)
        : key,
    )
    .join("+");
}
