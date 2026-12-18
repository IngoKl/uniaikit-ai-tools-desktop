/**
 * The editor's „KI-Hilfe“: the platform's writing tool (`getWritingHelp`,
 * today the Schreibassistenz) run through `createRun`, as the web's folder
 * editor runs it. Everything that makes a suggestion — the tasks and their
 * labels, the tones, the prompt, the model, credits and screening — comes
 * from the server; this module turns the tool's form into the panel and the
 * panel's request into the tool's fields, and fits a suggestion back into
 * the text (the web panel's `folder-editor-ai.js`, ported).
 */
import type { Field, Tool } from "@/api/types";

/** The task field and the values the panel gives their own controls. */
export const TASK_FIELD = "aktion";
export const TONE_FIELD = "tonfall";
export const INSTRUCTION_FIELD = "anweisung";
export const TASK_TONE = "tonfall";
export const TASK_OWN = "eigene";
export const TASK_CONTINUE = "weiterschreiben";

export interface Option {
  value: string;
  label: string;
}

/** The panel as the tool's form describes it. */
export interface WritingTasks {
  /** Tasks on the selected text, in the server's order (the open set: a new one shows up here). */
  selection: Option[];
  /** „Weiterschreiben“ at the caret, when the tool offers it. */
  continuation: Option | null;
  /** „Tonfall ändern“ and its tones, when offered. */
  tone: { task: Option; tones: Option[]; defaultTone: string } | null;
  /** „Eigene Anweisung“ and its field's placeholder, when offered. */
  own: { task: Option; label: string; placeholder: string } | null;
}

function field(tool: Tool, name: string): Field | undefined {
  return tool.fields.find((candidate) => candidate.name === name);
}

function options(item: Field | undefined): Option[] {
  return (item?.options ?? []).map(({ value, label }) => ({ value, label }));
}

/** Reads the tasks from the tool's form; a tool without a task field offers its default task only. */
export function writingTasks(tool: Tool): WritingTasks {
  const tasks = options(field(tool, TASK_FIELD));
  const find = (value: string) => tasks.find((task) => task.value === value) ?? null;
  const toneTask = find(TASK_TONE);
  const ownTask = find(TASK_OWN);
  const toneField = field(tool, TONE_FIELD);
  const tones = options(toneField);
  const instruction = field(tool, INSTRUCTION_FIELD);
  return {
    selection: tasks.filter((task) => ![TASK_TONE, TASK_OWN, TASK_CONTINUE].includes(task.value)),
    continuation: find(TASK_CONTINUE),
    tone:
      toneTask !== null && tones.length > 0
        ? {
            task: toneTask,
            tones,
            defaultTone:
              typeof toneField?.default === "string" ? toneField.default : (tones[0]?.value ?? ""),
          }
        : null,
    own:
      ownTask !== null && instruction !== undefined
        ? { task: ownTask, label: instruction.label, placeholder: instruction.placeholder ?? "" }
        : null,
  };
}

/** What the panel asks for. */
export interface WritingRequest {
  task: string;
  tone?: string;
  instruction?: string;
  /** For „Neuer Vorschlag“: the suggestion the new one should differ from. */
  previous?: string;
}

/** Where a request was made, to check the suggestion still fits before it goes in. */
export interface Anchor {
  documentKey: number;
  task: string;
  from: number;
  to: number;
  /** The selected text (empty for a continuation). */
  original: string;
  /** For a continuation: the text before the caret that was sent. */
  before: string;
}

export interface Selection {
  from: number;
  to: number;
}

export interface PreparedRequest {
  text: string;
  fields: Record<string, string>;
  anchor: Anchor;
}

/**
 * The run's `text` and `fields` for a request on `value` at `selection`,
 * as the web panel posts them; `null` when there is nothing to send.
 */
export function prepareRequest(
  value: string,
  selection: Selection,
  request: WritingRequest,
  limits: { maxChars: number; contextChars: number },
  documentKey: number,
): PreparedRequest | null {
  const continuing = request.task === TASK_CONTINUE;
  const from = Math.min(selection.from, selection.to);
  const to = continuing ? from : Math.max(selection.from, selection.to);
  const original = continuing ? "" : value.slice(from, to);
  const text = continuing ? value.slice(Math.max(0, from - limits.maxChars), from) : original;
  if (text.trim() === "") return null;
  const context = Math.max(0, limits.contextChars);
  const fields: Record<string, string> = {
    [TASK_FIELD]: request.task,
    [TONE_FIELD]: request.tone ?? "",
    [INSTRUCTION_FIELD]: request.instruction ?? "",
    text_davor: continuing || context === 0 ? "" : value.slice(Math.max(0, from - context), from),
    text_danach: context === 0 ? "" : value.slice(to, to + context),
    bisheriger_vorschlag: request.previous ?? "",
  };
  // An unset tone keeps the tool's default rather than sending an empty one.
  if (fields[TONE_FIELD] === "") delete fields[TONE_FIELD];
  return {
    text,
    fields,
    anchor: { documentKey, task: request.task, from, to, original, before: continuing ? text : "" },
  };
}

/** The selection as the panel describes it. */
export type Target = "caret" | "selection" | "tooLong";

export function targetOf(value: string, selection: Selection, maxChars: number): Target {
  const length = Math.abs(selection.to - selection.from);
  if (length === 0 || value.slice(selection.from, selection.to).trim() === "") return "caret";
  return length > maxChars ? "tooLong" : "selection";
}

/**
 * The passage in a line, shortened in the middle: the panel quotes it,
 * because a text field shows no selection while focus is elsewhere.
 */
export function excerpt(text: string, max = 90): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  const head = Math.ceil((max - 1) * 0.65);
  return `${flat.slice(0, head).trimEnd()} … ${flat.slice(flat.length - (max - 1 - head)).trimStart()}`;
}

function leadingSpace(text: string): string {
  return /^\s*/.exec(text)?.[0] ?? "";
}

function trailingSpace(text: string): string {
  return /\s*$/.exec(text)?.[0] ?? "";
}

/**
 * The suggestion as it goes into the text: a code fence or quotes the
 * model wrapped around the whole answer are removed unless the selection
 * itself was fenced or quoted, and the selection's own leading and
 * trailing whitespace is kept. A continuation is only trimmed.
 */
export function fitSuggestion(
  suggestion: string,
  anchor: Pick<Anchor, "task" | "original">,
): string {
  let text = suggestion.trim();
  if (anchor.task === TASK_CONTINUE) return text;
  const source = anchor.original;
  const fence = /^(`{3,}|~{3,})[^\n]*\n([\s\S]*?)\n\1\s*$/.exec(text);
  if (fence && !/^\s*(`{3,}|~{3,})/.test(source)) text = (fence[2] ?? "").trim();
  const quoted = /^(?:„([\s\S]*)“|"([\s\S]*)"|“([\s\S]*)”)$/.exec(text);
  if (quoted && !/^\s*[„"“]/.test(source)) {
    text = (quoted[1] ?? quoted[2] ?? quoted[3] ?? "").trim();
  }
  if (source === "") return text;
  return leadingSpace(source) + text + trailingSpace(source);
}

/** The edit that puts a suggestion in, or `null` when the text changed where it was asked for. */
export interface Insertion {
  from: number;
  to: number;
  text: string;
}

export function insertion(
  value: string,
  documentKey: number,
  anchor: Anchor,
  suggestion: string,
  mode: "replace" | "below",
): Insertion | null {
  if (anchor.documentKey !== documentKey) return null;
  if (anchor.task === TASK_CONTINUE) {
    if (value.slice(anchor.from - anchor.before.length, anchor.from) !== anchor.before) return null;
    const previous = value.slice(Math.max(0, anchor.from - 1), anchor.from);
    const separator = previous === "" || /\s/.test(previous) ? "" : " ";
    return { from: anchor.from, to: anchor.from, text: separator + suggestion };
  }
  if (value.slice(anchor.from, anchor.to) !== anchor.original) return null;
  if (mode === "below") return { from: anchor.to, to: anchor.to, text: `\n\n${suggestion.trim()}` };
  return { from: anchor.from, to: anchor.to, text: suggestion };
}

export type DiffPart = { op: "same" | "del" | "add"; text: string };

const MAX_DIFF_TOKENS = 3000;

/** A word diff; `null` when either side is too long to compare here. */
export function wordDiff(before: string, after: string): DiffPart[] | null {
  const a = before.split(/(\s+)/).filter(Boolean);
  const b = after.split(/(\s+)/).filter(Boolean);
  if (a.length > MAX_DIFF_TOKENS || b.length > MAX_DIFF_TOKENS) return null;
  const cols = b.length + 1;
  const lcs = new Uint16Array((a.length + 1) * cols);
  const at = (i: number, j: number) => lcs[i * cols + j] ?? 0;
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      lcs[i * cols + j] =
        a[i] === b[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
    }
  }
  const parts: DiffPart[] = [];
  const push = (op: DiffPart["op"], text: string) => {
    const last = parts[parts.length - 1];
    if (last && last.op === op) last.text += text;
    else parts.push({ op, text });
  };
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      push("same", a[i] ?? "");
      i += 1;
      j += 1;
    } else if (at(i + 1, j) >= at(i, j + 1)) {
      push("del", a[i] ?? "");
      i += 1;
    } else {
      push("add", b[j] ?? "");
      j += 1;
    }
  }
  for (; i < a.length; i += 1) push("del", a[i] ?? "");
  for (; j < b.length; j += 1) push("add", b[j] ?? "");
  return parts;
}
