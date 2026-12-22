/**
 * The rules of the server-driven tool form, free of React.
 *
 * The server sends the form as `Tool.fields` (an ordered list) and the
 * accepted input as `Tool.accepts`. `Field.type` is an open set: a type
 * this client does not know is shown as a text field.
 */
import type { Field, Tool } from "@/api/types";

export const KNOWN_FIELD_TYPES = [
  "text",
  "textarea",
  "number",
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
  files: File[];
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

export function initialValues(fields: readonly Field[]): FieldValues {
  const values: FieldValues = {};
  for (const field of fields) {
    values[field.name] = field.default ?? emptyValue(fieldKind(field));
  }
  return values;
}

export function initialDraft(tool: Tool, previous?: FieldValues): FormDraft {
  return { text: "", files: [], values: { ...initialValues(tool.fields), ...previous } };
}

export function acceptsFiles(tool: Tool): boolean {
  return tool.accepts.files.extensions.length > 0 && tool.accepts.files.max_count > 0;
}

export function fileExtension(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "" : name.slice(dot).toLowerCase();
}

export function isAcceptedFile(tool: Tool, file: File): boolean {
  return tool.accepts.files.extensions.includes(fileExtension(file.name));
}

function isEmpty(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === "string") return value.trim() === "";
  if (Array.isArray(value)) return value.length === 0;
  return false;
}

export type FormProblem =
  | { kind: "missing_input" }
  | { kind: "required"; field: string }
  | { kind: "too_many_files"; max: number }
  | { kind: "file_type"; file: string }
  | { kind: "file_too_large"; file: string; maxBytes: number };

export interface ValidateOptions {
  maxFileBytes?: number | undefined;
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
  const hasText = tool.accepts.text && draft.text.trim() !== "";
  const hasFiles = draft.files.length > 0 || (options.extraFiles ?? 0) > 0;
  const needsInput = tool.accepts.text || acceptsFiles(tool);
  if (needsInput && !hasText && !hasFiles) problems.push({ kind: "missing_input" });

  if (draft.files.length > tool.accepts.files.max_count) {
    problems.push({ kind: "too_many_files", max: tool.accepts.files.max_count });
  }
  for (const file of draft.files) {
    if (!isAcceptedFile(tool, file)) problems.push({ kind: "file_type", file: file.name });
    if (options.maxFileBytes !== undefined && file.size > options.maxFileBytes) {
      problems.push({ kind: "file_too_large", file: file.name, maxBytes: options.maxFileBytes });
    }
  }
  for (const field of tool.fields) {
    if (field.required && isEmpty(draft.values[field.name]))
      problems.push({ kind: "required", field: field.name });
  }
  return problems;
}
