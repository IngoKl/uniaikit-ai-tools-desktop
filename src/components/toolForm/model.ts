/**
 * The rules of the server-driven tool form, free of React.
 *
 * The server sends the form as `Tool.fields` (an ordered list) and the
 * accepted input as `Tool.accepts`. `Field.type` is an open set: a type
 * this client does not know is shown as a text field.
 */
import type { Field, Tool } from "@/api/types";
import { type TotalTooLarge, totalProblem } from "@/lib/uploadLimits";
import type { RunFile } from "@/runs/useToolRun";

export const KNOWN_FIELD_TYPES = [
  "text",
  "textarea",
  "number",
  "date",
  "time",
  "boolean",
  "select",
  "multiselect",
] as const;
export type KnownFieldType = (typeof KNOWN_FIELD_TYPES)[number];

export function fieldKind(field: Field): KnownFieldType {
  return (KNOWN_FIELD_TYPES as readonly string[]).includes(field.type)
    ? (field.type as KnownFieldType)
    : "text";
}

export type FieldValues = Record<string, unknown>;

export interface FormDraft {
  text: string;
  files: RunFile[];
  values: FieldValues;
}

function emptyValue(kind: KnownFieldType): unknown {
  switch (kind) {
    case "boolean":
      return false;
    case "multiselect":
      return [];
    case "number":
      return null;
    default:
      return "";
  }
}

/**
 * What is left of an earlier value in the field as it is now: a choice the
 * list no longer offers would not be on the screen. `undefined` for nothing.
 */
function stillOffered(field: Field, value: unknown): unknown {
  const kind = fieldKind(field);
  if (kind !== "select" && kind !== "multiselect") return value;
  const offered = (choice: unknown) =>
    choice === "" || (field.options ?? []).some((option) => option.value === choice);
  if (Array.isArray(value)) return value.filter(offered);
  return offered(value) ? value : undefined;
}

/** The server's defaults, or what was set earlier where the fields still take it. */
export function initialValues(fields: readonly Field[], previous: FieldValues = {}): FieldValues {
  const values: FieldValues = {};
  for (const field of fields) {
    const kept = stillOffered(field, previous[field.name]);
    values[field.name] =
      kept !== undefined ? kept : (field.default ?? emptyValue(fieldKind(field)));
  }
  return values;
}

export function initialDraft(tool: Tool, previous?: FieldValues): FormDraft {
  return { text: "", files: [], values: initialValues(tool.fields, previous) };
}

export function acceptsFiles(tool: Tool): boolean {
  return tool.accepts.files.extensions.length > 0 && tool.accepts.files.max_count > 0;
}

/** One place of the form that takes files. */
export interface FileZone {
  /** The slot its files are sent in; `null` for a tool without slots. */
  slot: string | null;
  /** The document's name where a tool asks for several; `null` when one zone takes every file. */
  label: string | null;
  /** Only for a named document: the run needs it. */
  required: boolean;
  extensions: readonly string[];
  maxCount: number;
}

/**
 * Where the tool takes files, in the form's order. Several slots are
 * different documents (the original and the version to compare), one file
 * each. A single slot is a repeated upload: it takes every file, like the
 * one zone of a tool without slots.
 */
export function fileZones(tool: Tool): FileZone[] {
  if (!acceptsFiles(tool)) return [];
  const { extensions, max_count: maxCount, slots = [] } = tool.accepts.files;
  // A slot that names no types takes the tool's.
  const typesOf = (slot: { extensions: string[] } | undefined) =>
    slot !== undefined && slot.extensions.length > 0 ? slot.extensions : extensions;
  if (slots.length <= 1) {
    const [only] = slots;
    return [
      {
        slot: only?.name ?? null,
        label: null,
        required: false,
        extensions: typesOf(only),
        maxCount,
      },
    ];
  }
  return slots.map((slot) => ({
    slot: slot.name,
    label: slot.label,
    required: slot.required,
    extensions: typesOf(slot),
    maxCount: 1,
  }));
}

/** The files picked for one zone. */
export function zoneFiles(files: readonly RunFile[], zone: FileZone): File[] {
  return files.filter((picked) => picked.slot === zone.slot).map((picked) => picked.file);
}

/** The draft in the form of a tool that has changed since: what still has a place there. */
export function fitDraft(tool: Tool, draft: FormDraft): FormDraft {
  const slots = fileZones(tool).map((zone) => zone.slot);
  return {
    ...draft,
    files: draft.files.filter((picked) => slots.includes(picked.slot)),
    values: initialValues(tool.fields, draft.values),
  };
}

/** `files` with the zone's own replaced by `next`. */
export function withZoneFiles(
  files: readonly RunFile[],
  zone: FileZone,
  next: readonly File[],
): RunFile[] {
  return [
    ...files.filter((picked) => picked.slot !== zone.slot),
    ...next.map((file) => ({ slot: zone.slot, file })),
  ];
}

export function fileExtension(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "" : name.slice(dot).toLowerCase();
}

/** A required field without a value. A required checkbox has to be ticked. */
export function isUnanswered(field: Field, value: unknown): boolean {
  return field.required && (fieldKind(field) === "boolean" ? value !== true : isEmpty(value));
}

function isEmpty(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === "string") return value.trim() === "";
  if (Array.isArray(value)) return value.length === 0;
  return false;
}

export type FormProblem =
  | { kind: "missing_input" }
  | { kind: "missing_file"; slot: string | null }
  | { kind: "required"; field: string }
  | { kind: "too_many_files"; max: number }
  | { kind: "file_type"; file: string }
  | { kind: "file_too_large"; file: string; maxBytes: number }
  | TotalTooLarge;

export interface ValidateOptions {
  maxFileBytes?: number | undefined;
  /** What files and text may have together (`maxContentBytes`). */
  maxContentBytes?: number | undefined;
  /** Files that come from elsewhere than the draft (an input folder): they count as input. */
  extraFiles?: number | undefined;
}

/** Problems that stop the form from running; empty when it may run. */
export function validateDraft(
  tool: Tool,
  draft: FormDraft,
  options: ValidateOptions = {},
): FormProblem[] {
  const problems: FormProblem[] = [];
  const zones = fileZones(tool);
  const hasText = tool.accepts.text && draft.text.trim() !== "";
  const hasFiles = draft.files.length > 0 || (options.extraFiles ?? 0) > 0;
  const needsInput = tool.accepts.text || zones.length > 0;
  const missing = zones.filter(
    (zone) => zone.required && zoneFiles(draft.files, zone).length === 0,
  );
  for (const zone of missing) problems.push({ kind: "missing_file", slot: zone.slot });
  if (needsInput && missing.length === 0 && !hasText && !hasFiles) {
    problems.push({ kind: "missing_input" });
  }

  for (const zone of zones) {
    const files = zoneFiles(draft.files, zone);
    if (files.length > zone.maxCount) problems.push({ kind: "too_many_files", max: zone.maxCount });
    for (const file of files) {
      if (!zone.extensions.includes(fileExtension(file.name))) {
        problems.push({ kind: "file_type", file: file.name });
      }
      if (options.maxFileBytes !== undefined && file.size > options.maxFileBytes) {
        problems.push({ kind: "file_too_large", file: file.name, maxBytes: options.maxFileBytes });
      }
    }
  }
  for (const field of tool.fields) {
    if (isUnanswered(field, draft.values[field.name]))
      problems.push({ kind: "required", field: field.name });
  }
  const picked = draft.files.map(({ file }) => file);
  const total =
    totalProblem(picked, "", tool.accepts.files.max_total_bytes) ??
    totalProblem(picked, tool.accepts.text ? draft.text : "", options.maxContentBytes);
  if (total !== null) problems.push(total);
  return problems;
}
