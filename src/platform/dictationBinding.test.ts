import { describe, expect, it } from "vitest";
import { COPILOT_SHORTCUT } from "./dictation";
import {
  captureFromKey,
  captureFromMouse,
  checkBinding,
  normalizeShortcut,
} from "./dictationBinding";

/** The same cases as `src-tauri/src/dictation/binding.rs`. */
function ok(raw: string): string {
  const check = normalizeShortcut(raw);
  return check.ok ? check.binding.value : `ERR ${check.code}`;
}

describe("normalizeShortcut", () => {
  it("writes combos canonically", () => {
    expect(ok("ctrl+alt+d")).toBe("Ctrl+Alt+D");
    expect(ok("Alt+Control+KeyD")).toBe("Ctrl+Alt+D");
    expect(ok("Win+Shift+F23")).toBe(COPILOT_SHORTCUT);
    expect(ok("F13")).toBe("F13");
    expect(ok("f24")).toBe("F24");
    expect(ok("Pause")).toBe("Pause");
    expect(ok("Ctrl+Shift+Space")).toBe("Ctrl+Shift+Space");
    expect(ok("Ctrl+F9")).toBe("Ctrl+F9");
    expect(ok("Strg+Alt+Digit5")).toBe("Ctrl+Alt+5");
  });

  it("refuses combos that would take keys from other apps", () => {
    for (const bad of [
      "D",
      "Ctrl+D",
      "Alt+D",
      "Shift+D",
      "F5",
      "Space",
      "Ctrl+Space",
      "",
      "Ctrl+",
      "Ctrl+Alt",
      "Ctrl+A+B",
      "Ctrl+Alt+Ä",
      "F25",
    ]) {
      expect(ok(bad), bad).toBe("ERR binding_invalid");
    }
  });

  it("keeps the combos Windows uses reserved", () => {
    for (const reserved of ["Super+L", "Super+Shift+S", "Alt+F4", "Alt+Space", "Ctrl+F4"]) {
      expect(ok(reserved), reserved).toBe("ERR shortcut_reserved");
    }
  });
});

describe("checkBinding", () => {
  it("only checks combos", () => {
    expect(checkBinding({ kind: "lone_key", value: "right_alt" }).ok).toBe(true);
    expect(checkBinding({ kind: "mouse_button", value: "x1" }).ok).toBe(true);
    expect(checkBinding({ kind: "shortcut", value: "alt+ctrl+d" })).toEqual({
      ok: true,
      binding: { kind: "shortcut", value: "Ctrl+Alt+D" },
    });
  });
});

const key = (
  code: string,
  mods: Partial<Record<"ctrl" | "alt" | "shift" | "meta", boolean>> = {},
) => ({
  code,
  type: "keydown",
  ctrlKey: mods.ctrl ?? false,
  altKey: mods.alt ?? false,
  shiftKey: mods.shift ?? false,
  metaKey: mods.meta ?? false,
});

describe("captureFromKey", () => {
  it("reads a combo from the pressed modifiers and key", () => {
    expect(captureFromKey(key("KeyD", { ctrl: true, alt: true }))).toEqual({
      kind: "done",
      check: { ok: true, binding: { kind: "shortcut", value: "Ctrl+Alt+D" } },
    });
    expect(captureFromKey(key("F23", { shift: true, meta: true }))).toEqual({
      kind: "done",
      check: { ok: true, binding: { kind: "shortcut", value: COPILOT_SHORTCUT } },
    });
  });

  it("waits while only modifiers are down", () => {
    expect(captureFromKey(key("ControlLeft", { ctrl: true }))).toEqual({ kind: "pending" });
    expect(captureFromKey(key("ShiftRight", { shift: true }))).toEqual({ kind: "pending" });
  });

  it("binds a lone Right Ctrl or Right Alt on release", () => {
    expect(captureFromKey({ ...key("ControlRight"), type: "keyup" })).toEqual({
      kind: "done",
      check: { ok: true, binding: { kind: "lone_key", value: "right_ctrl" } },
    });
    expect(captureFromKey({ ...key("AltRight"), type: "keyup" })).toEqual({
      kind: "done",
      check: { ok: true, binding: { kind: "lone_key", value: "right_alt" } },
    });
    expect(captureFromKey({ ...key("ControlLeft"), type: "keyup" })).toEqual({ kind: "ignored" });
  });

  it("passes refusals on and ignores keys that never bind", () => {
    expect(captureFromKey(key("KeyD", { ctrl: true }))).toEqual({
      kind: "done",
      check: { ok: false, code: "binding_invalid" },
    });
    expect(captureFromKey(key("KeyL", { meta: true }))).toEqual({
      kind: "done",
      check: { ok: false, code: "shortcut_reserved" },
    });
    expect(captureFromKey(key("Escape"))).toEqual({ kind: "ignored" });
    expect(captureFromKey(key("Tab"))).toEqual({ kind: "ignored" });
  });
});

describe("captureFromMouse", () => {
  it("binds only the side buttons", () => {
    expect(captureFromMouse(3)).toEqual({
      kind: "done",
      check: { ok: true, binding: { kind: "mouse_button", value: "x1" } },
    });
    expect(captureFromMouse(4)).toEqual({
      kind: "done",
      check: { ok: true, binding: { kind: "mouse_button", value: "x2" } },
    });
    expect(captureFromMouse(0)).toEqual({ kind: "ignored" });
    expect(captureFromMouse(2)).toEqual({ kind: "ignored" });
  });
});
