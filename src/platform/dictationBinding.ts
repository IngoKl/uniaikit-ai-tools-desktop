/**
 * The dictation button's rules, mirrored from `src-tauri/src/dictation/binding.rs`
 * (same cases in the tests), and reading a binding from a key or mouse event
 * in the capture field „Taste festlegen“.
 */
import type { DictationBinding } from "./dictation";

export type BindingCheck =
  | { ok: true; binding: DictationBinding }
  | { ok: false; code: "binding_invalid" | "shortcut_reserved" };

const MODIFIERS = ["Ctrl", "Alt", "Shift", "Super"] as const;
type Modifier = (typeof MODIFIERS)[number];

const MODIFIER_NAMES: Record<string, Modifier> = {
  CTRL: "Ctrl",
  CONTROL: "Ctrl",
  STRG: "Ctrl",
  ALT: "Alt",
  OPTION: "Alt",
  SHIFT: "Shift",
  UMSCHALT: "Shift",
  SUPER: "Super",
  WIN: "Super",
  META: "Super",
  CMD: "Super",
  COMMAND: "Super",
};

const NAMED_KEYS: Record<string, string> = {
  PAUSE: "Pause",
  PAUSEBREAK: "Pause",
  SCROLLLOCK: "ScrollLock",
  SPACE: "Space",
  INSERT: "Insert",
  HOME: "Home",
  END: "End",
  PAGEUP: "PageUp",
  PAGEDOWN: "PageDown",
};

function canonicalKey(token: string): string | null {
  const upper = token.trim().toUpperCase();
  const named = NAMED_KEYS[upper];
  if (named !== undefined) return named;
  const fn = /^F(\d{1,2})$/.exec(upper);
  if (fn?.[1] !== undefined) {
    const n = Number(fn[1]);
    return n >= 1 && n <= 24 ? `F${n}` : null;
  }
  const single = upper.replace(/^(KEY|DIGIT)/, "");
  return /^[A-Z0-9]$/.test(single) ? single : null;
}

/** Checks a combo and writes it canonically (`Ctrl+Alt+D`), as the core does. */
export function normalizeShortcut(raw: string): BindingCheck {
  const invalid = { ok: false, code: "binding_invalid" } as const;
  const reserved = { ok: false, code: "shortcut_reserved" } as const;
  const mods = new Set<Modifier>();
  let key: string | null = null;
  for (const token of raw.split("+")) {
    if (token.trim() === "") return invalid;
    const modifier = MODIFIER_NAMES[token.trim().toUpperCase()];
    if (modifier !== undefined) {
      mods.add(modifier);
      continue;
    }
    if (key !== null) return invalid;
    key = canonicalKey(token);
    if (key === null) return invalid;
  }
  if (key === null) return invalid;
  const [ctrl, alt, shift, sup] = MODIFIERS.map((m) => mods.has(m));
  const fnMatch = /^F(\d+)$/.exec(key);
  const fn = fnMatch?.[1] === undefined ? null : Number(fnMatch[1]);
  const loneOk = (fn !== null && fn >= 13) || key === "Pause" || key === "ScrollLock";
  const needsTwo = fn === null && !loneOk;
  if (mods.size === 0 && !loneOk) return invalid;
  if (sup && key.length === 1 && !ctrl && !alt) return reserved;
  if (
    (alt && !ctrl && !shift && !sup && (key === "F4" || key === "Space")) ||
    (ctrl && !alt && !shift && !sup && key === "F4")
  ) {
    return reserved;
  }
  if (needsTwo && mods.size < 2) return invalid;
  const value = [...MODIFIERS.filter((m) => mods.has(m)), key].join("+");
  return { ok: true, binding: { kind: "shortcut", value } };
}

/** Checks any binding; only combos need it. */
export function checkBinding(binding: DictationBinding): BindingCheck {
  return binding.kind === "shortcut" ? normalizeShortcut(binding.value) : { ok: true, binding };
}

/** The key name of a `KeyboardEvent.code` for a combo, or `null`. */
function keyFromCode(code: string): string | null {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit\d$/.test(code)) return code.slice(5);
  if (/^F\d{1,2}$/.test(code)) return code;
  const named: Record<string, string> = {
    Pause: "Pause",
    ScrollLock: "ScrollLock",
    Space: "Space",
    Insert: "Insert",
    Home: "Home",
    End: "End",
    PageUp: "PageUp",
    PageDown: "PageDown",
  };
  return named[code] ?? null;
}

/** What a key-down in the capture field means. */
export type CaptureStep =
  /** A modifier alone so far: wait for the next key or its release. */
  | { kind: "pending" }
  /** A full binding (checked). */
  | { kind: "done"; check: BindingCheck }
  /** A key that can never be bound (Escape cancels in the UI, Tab moves on). */
  | { kind: "ignored" };

type KeyLike = Pick<KeyboardEvent, "code" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey" | "type">;

/** Reads a key event of the capture field. */
export function captureFromKey(event: KeyLike): CaptureStep {
  const { code } = event;
  // A lone Right Ctrl / Right Alt counts when released; the capture field
  // makes sure no other key was pressed in between.
  if (event.type === "keyup") {
    if (code === "ControlRight" || code === "AltRight") {
      const value = code === "ControlRight" ? "right_ctrl" : "right_alt";
      return { kind: "done", check: { ok: true, binding: { kind: "lone_key", value } } };
    }
    return { kind: "ignored" };
  }
  if (/^(Control|Alt|Shift|Meta|OS)(Left|Right)?$/.test(code)) return { kind: "pending" };
  const key = keyFromCode(code);
  if (key === null) return { kind: "ignored" };
  const mods = [
    event.ctrlKey && "Ctrl",
    event.altKey && "Alt",
    event.shiftKey && "Shift",
    event.metaKey && "Super",
  ].filter((m): m is string => typeof m === "string");
  return { kind: "done", check: normalizeShortcut([...mods, key].join("+")) };
}

/** Reads a mouse button in the capture field: only the side buttons bind. */
export function captureFromMouse(button: number): CaptureStep {
  if (button === 3)
    return { kind: "done", check: { ok: true, binding: { kind: "mouse_button", value: "x1" } } };
  if (button === 4)
    return { kind: "done", check: { ok: true, binding: { kind: "mouse_button", value: "x2" } } };
  return { kind: "ignored" };
}
