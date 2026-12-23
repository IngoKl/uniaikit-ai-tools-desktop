/**
 * The web side and the Rust core name each command by a string, so neither
 * compiler sees a wrong name, a wrong argument key or a missing right: the
 * call only fails at runtime, in the real app. This reads both sides as text
 * and compares them.
 */
import buildRs from "../../src-tauri/build.rs?raw";
import commandsRs from "../../src-tauri/src/commands.rs?raw";
import libRs from "../../src-tauri/src/lib.rs?raw";
import miniTimerTs from "./miniTimer.ts?raw";
import nibPetTs from "./nibPet.ts?raw";
import { OVERLAY_COMMANDS } from "./overlay";
import overlayTs from "./overlay.ts?raw";
import quickBarTs from "./quickBar.ts?raw";
import { COMMANDS } from "./tauri";
import tauriTs from "./tauri.ts?raw";
import { DICTATION_COMMANDS } from "./tauriDictation";
import tauriDictationTs from "./tauriDictation.ts?raw";
import { MEETING_COMMANDS } from "./tauriMeetings";
import tauriMeetingsTs from "./tauriMeetings.ts?raw";

const capabilities = Object.values(
  import.meta.glob<{ windows: string[]; permissions: (string | { identifier: string })[] }>(
    "../../src-tauri/capabilities/*.json",
    { import: "default", eager: true },
  ),
);

/** The name a source file uses for a command map, and the map. */
const MAPS: Record<string, Record<string, string>> = {
  COMMANDS,
  DICTATION_COMMANDS,
  OVERLAY_COMMANDS,
  // `const c = MEETING_COMMANDS;` in tauriMeetings.ts.
  c: MEETING_COMMANDS,
};

/** The first group of `pattern` in `text`; the test cannot go on without it. */
function find(pattern: RegExp, text: string): string {
  const found = pattern.exec(text)?.[1];
  if (found === undefined) throw new Error(`no ${pattern} in ${text.slice(0, 80)}`);
  return found;
}

const sorted = (names: Iterable<string>) => [...new Set(names)].sort();
const matches = (text: string, pattern: RegExp) =>
  [...text.matchAll(pattern)].map((m) => m[1] ?? "");

/** `text` split at its commas outside brackets, without comments. */
function splitTopLevel(text: string): string[] {
  const parts = [""];
  let depth = 0;
  for (const char of text.replace(/\/\/[^\n]*/g, "")) {
    if ("([{<".includes(char)) depth += 1;
    if (")]}>".includes(char)) depth -= 1;
    if (char === "," && depth === 0) parts.push("");
    else parts[parts.length - 1] += char;
  }
  return parts.map((part) => part.trim()).filter(Boolean);
}

/** The text from the opening bracket at `start` up to its partner. */
function bracketed(text: string, start: number): string {
  let depth = 0;
  for (let i = start; i < text.length; i += 1) {
    if ("([{".includes(text.charAt(i))) depth += 1;
    if (")]}".includes(text.charAt(i))) depth -= 1;
    if (depth === 0) return text.slice(start + 1, i);
  }
  throw new Error("unbalanced brackets");
}

interface RustCommand {
  required: string[];
  optional: string[];
  /** Takes the raw request instead of named arguments. */
  raw: boolean;
}

/** What Tauri passes in itself; the web side never sends it. */
const INJECTED = /^(tauri::)?(State<|AppHandle|WebviewWindow|Webview|Window)/;

/** A name the core lacks fails the comparison of the names. */
const UNKNOWN: RustCommand = { required: [], optional: [], raw: false };

const rust = new Map<string, RustCommand>();
for (const match of commandsRs.matchAll(
  /#\[tauri::command[^\]]*\]\s*(?:#\[[^\]]*\]\s*)*pub (?:async )?fn (\w+)\(/g,
)) {
  const command: RustCommand = { required: [], optional: [], raw: false };
  for (const parameter of splitTopLevel(bracketed(commandsRs, match.index + match[0].length - 1))) {
    const name = find(/^(?:mut )?(\w+):/, parameter);
    const type = find(/:\s*([\s\S]+)$/, parameter);
    if (INJECTED.test(type)) continue;
    if (/\bRequest</.test(type)) {
      command.raw = true;
      continue;
    }
    const key = name.replace(/_(\w)/g, (_all, letter: string) => letter.toUpperCase());
    (type.startsWith("Option<") ? command.optional : command.required).push(key);
  }
  rust.set(match[1] ?? "", command);
}

/** Every `invoke` of a source file: the command and the argument keys it sends. */
function calls(source: string) {
  return [...source.matchAll(/\binvoke(?:<[^(]*>)?\(/g)].map((match) => {
    const [target = "", args] = splitTopLevel(bracketed(source, match.index + match[0].length - 1));
    const [map = "", key = ""] = target.split(".");
    const command = MAPS[map]?.[key];
    if (!command) throw new Error(`cannot resolve ${target}`);
    const keys = args?.startsWith("{")
      ? splitTopLevel(args.slice(1, -1)).map((part) => find(/^(\w+)/, part))
      : [];
    return { command, keys, raw: args !== undefined && !args.startsWith("{") };
  });
}

const granted = (window: string) =>
  capabilities
    .filter((capability) => capability.windows.includes(window))
    .flatMap(({ permissions }) =>
      permissions.map((p) => (typeof p === "string" ? p : p.identifier)),
    )
    .filter((permission) => permission.startsWith("allow-"))
    .map((permission) => permission.slice("allow-".length).replaceAll("-", "_"));

const SOURCES = {
  "tauri.ts": tauriTs,
  "tauriDictation.ts": tauriDictationTs,
  "tauriMeetings.ts": tauriMeetingsTs,
  "overlay.ts": overlayTs,
  "miniTimer.ts": miniTimerTs,
  "nibPet.ts": nibPetTs,
  "quickBar.ts": quickBarTs,
};

describe("the commands of the Rust core", () => {
  const declared = sorted(rust.keys());

  it("are all registered and in the app manifest", () => {
    const handler = find(/generate_handler!\[([\s\S]*?)\]/, libRs);
    const manifest = find(/const COMMANDS: &\[&str\] = &\[([\s\S]*?)\];/, buildRs);

    expect(declared.length).toBeGreaterThan(0);
    expect(sorted(matches(handler, /commands::(\w+)/g))).toEqual(declared);
    expect(sorted(matches(manifest, /"(\w+)"/g))).toEqual(declared);
  });

  it("have the names the web side uses", () => {
    expect(sorted(Object.values(MAPS).flatMap((map) => Object.values(map)))).toEqual(declared);
  });

  it("are each granted to a window, and no window is granted an unknown one", () => {
    const windows = capabilities.flatMap((capability) => capability.windows);

    expect(sorted(windows.flatMap(granted))).toEqual(declared);
  });
});

describe.each(Object.entries(SOURCES))("%s", (_file, source) => {
  it("sends the arguments each command takes", () => {
    const found = calls(source);

    expect(found.length).toBeGreaterThan(0);
    for (const { command, keys, raw } of found) {
      const { required, optional, raw: takesRaw } = rust.get(command) ?? UNKNOWN;
      expect(raw, `${command}: raw body`).toBe(takesRaw);
      expect(
        keys.filter((key) => !required.includes(key) && !optional.includes(key)),
        `${command}: unknown to the core`,
      ).toEqual([]);
      expect(
        required.filter((key) => !keys.includes(key)),
        `${command}: missing`,
      ).toEqual([]);
    }
  });
});

describe("a small window", () => {
  it.each([
    ["dictation-overlay", overlayTs],
    ["learning-timer", miniTimerTs],
    ["nib-pet", nibPetTs],
    ["quick-bar", quickBarTs],
  ])("%s may call what its own bridge calls", (window, source) => {
    const rights = granted(window);

    expect(calls(source).filter(({ command }) => !rights.includes(command))).toEqual([]);
  });
});
