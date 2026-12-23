/**
 * The tool form, rendered from the server's schema.
 *
 * Shared by the tool page and the quick bar, so both behave the
 * same. It owns only the draft; running is the caller's job via `onRun`.
 */
import {
  Button,
  Caption1,
  Checkbox,
  Dropdown,
  Field as FluentField,
  Input,
  makeStyles,
  Option,
  Select,
  Switch,
  Textarea,
  tokens,
} from "@fluentui/react-components";
import { PlayRegular, StopRegular } from "@fluentui/react-icons";
import { type FormEvent, type KeyboardEvent, type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Field, Tool } from "@/api/types";
import { totalTooLargeText } from "@/lib/errorMessage";
import { formatBytes } from "@/lib/format";
import { visuallyHidden } from "../visuallyHidden";
import { FileDropZone } from "./FileDropZone";
import {
  type FieldValues,
  type FormDraft,
  type FormProblem,
  fieldKind,
  fileZones,
  validateDraft,
  withZoneFiles,
  zoneFiles,
} from "./model";

const useStyles = makeStyles({
  form: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalL },
  actions: { display: "flex", gap: tokens.spacingHorizontalS },
  group: { border: "none", margin: 0, padding: 0, minWidth: 0 },
  slot: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalS,
    border: "none",
    margin: 0,
    padding: 0,
    minWidth: 0,
  },
  slotLabel: {
    padding: 0,
    marginBottom: tokens.spacingVerticalXS,
    fontWeight: tokens.fontWeightSemibold,
  },
  slotError: { color: tokens.colorPaletteRedForeground1 },
  // The Field above already shows the label; the legend names the group for screen readers.
  srOnly: visuallyHidden,
});

export interface ToolFormProps {
  tool: Tool;
  draft: FormDraft;
  onDraftChange: (draft: FormDraft) => void;
  onRun: (draft: FormDraft) => void;
  onCancel?: () => void;
  running: boolean;
  maxFileBytes?: number | undefined;
  /** What files and text may have together. */
  maxContentBytes?: number | undefined;
  /** The caller supplies the text (a transcript): only the tool's fields are shown. */
  fieldsOnly?: boolean;
  /** The submit button's label; default „Ausführen“. */
  runLabel?: string;
  /** Shown under the file drop zone: more ways to bring in files (folders). */
  inputExtras?: ReactNode;
  /** Files that come from `inputExtras` (not in the draft): they count as input. */
  extraFiles?: number;
  /** The run cannot start now; the caller says why next to the form. */
  runBlocked?: boolean;
}

export function ToolForm({
  tool,
  draft,
  onDraftChange,
  onRun,
  onCancel,
  running,
  maxFileBytes,
  maxContentBytes,
  fieldsOnly = false,
  runLabel,
  inputExtras,
  extraFiles,
  runBlocked = false,
}: ToolFormProps) {
  const styles = useStyles();
  const { t, i18n } = useTranslation();
  const [showProblems, setShowProblems] = useState(false);
  const problems = validateDraft(tool, draft, { maxFileBytes, maxContentBytes, extraFiles });

  const setValue = (name: string, value: unknown) =>
    onDraftChange({ ...draft, values: { ...draft.values, [name]: value } });

  const problemText = (problem: FormProblem): string => {
    switch (problem.kind) {
      case "missing_input":
        return t(tool.accepts.text ? "form.needInput" : "form.needFile");
      case "missing_file":
        return t("form.needFile");
      case "required":
        return t("form.required");
      case "too_many_files":
        return t("form.tooManyFiles", { count: problem.max });
      case "file_type":
        return t("form.fileType", { file: problem.file });
      case "file_too_large":
        return t("form.fileTooLarge", {
          file: problem.file,
          size: formatBytes(problem.maxBytes, i18n.language),
        });
      case "total_too_large":
        return totalTooLargeText(t, problem, i18n.language);
    }
  };

  const fieldError = (name: string) => {
    if (!showProblems) return undefined;
    const problem = problems.find((p) => p.kind === "required" && p.field === name);
    return problem ? problemText(problem) : undefined;
  };
  // A missing document is named at its own zone. Too much together shows at
  // once: the file or text just added made it so.
  const inputProblems = problems.filter(
    (p) =>
      p.kind === "total_too_large" ||
      (showProblems && p.kind !== "required" && p.kind !== "missing_file"),
  );
  const missingFile = (slot: string | null) =>
    showProblems && problems.some((p) => p.kind === "missing_file" && p.slot === slot);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    // Enter in a form's only line submits it even while Stopp has the submit button's place.
    if (running || runBlocked) return;
    if (problems.length > 0) {
      setShowProblems(true);
      return;
    }
    setShowProblems(false);
    onRun(draft);
  };

  // Strg+Eingabe runs the tool from every field of the form, as on the web.
  const runByKey = (event: KeyboardEvent<HTMLFormElement>) => {
    if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey)) return;
    if (event.nativeEvent.isComposing || event.repeat || running || runBlocked) return;
    event.preventDefault();
    event.currentTarget.requestSubmit();
  };
  const runText = runLabel ?? t("form.run");

  return (
    <form className={styles.form} onSubmit={submit} onKeyDown={runByKey} noValidate>
      {tool.accepts.text && !fieldsOnly && (
        <FluentField label={t("form.text")}>
          <Textarea
            value={draft.text}
            onChange={(_, data) => onDraftChange({ ...draft, text: data.value })}
            placeholder={t("form.textPlaceholder")}
            resize="vertical"
            rows={6}
          />
        </FluentField>
      )}

      {!fieldsOnly &&
        fileZones(tool).map((zone) => {
          const dropZone = (
            <FileDropZone
              key={zone.slot}
              single={zone.label !== null}
              files={zoneFiles(draft.files, zone)}
              extensions={zone.extensions}
              maxCount={zone.maxCount}
              maxBytes={maxFileBytes}
              onChange={(files) =>
                onDraftChange({ ...draft, files: withZoneFiles(draft.files, zone, files) })
              }
            />
          );
          if (zone.label === null) return dropZone;
          return (
            <fieldset key={zone.slot} className={styles.slot}>
              <legend className={styles.slotLabel}>
                {zone.label}
                {zone.required ? " *" : ""}
              </legend>
              {dropZone}
              {missingFile(zone.slot) && (
                <Caption1 role="alert" className={styles.slotError}>
                  {t("form.needFile")}
                </Caption1>
              )}
            </fieldset>
          );
        })}

      {!fieldsOnly && inputExtras}

      {inputProblems.length > 0 && (
        <div role="alert">
          {inputProblems.map((problem) => (
            <div key={JSON.stringify(problem)}>{problemText(problem)}</div>
          ))}
        </div>
      )}

      {tool.fields.map((field) => (
        <SchemaField
          key={field.name}
          field={field}
          values={draft.values}
          onChange={setValue}
          error={fieldError(field.name)}
        />
      ))}

      {/* The buttons take each other's place under the pointer: the second click of a
          double-click (`detail` 2) was not meant for the other one. */}
      <div className={styles.actions}>
        {running ? (
          <Button
            icon={<StopRegular />}
            onClick={(event) => {
              if (event.detail <= 1) onCancel?.();
            }}
            disabled={onCancel === undefined}
          >
            {t("form.stop")}
          </Button>
        ) : (
          <Button
            type="submit"
            appearance="primary"
            icon={<PlayRegular />}
            onClick={(event) => {
              if (event.detail > 1) event.preventDefault();
            }}
            disabledFocusable={runBlocked}
            aria-keyshortcuts="Control+Enter"
            title={t("form.runShortcut", { label: runText })}
          >
            {runText}
          </Button>
        )}
      </div>
    </form>
  );
}

export interface SchemaFieldProps {
  field: Field;
  values: FieldValues;
  onChange: (name: string, value: unknown) => void;
  error: string | undefined;
}

/** One field of the server's form; an unknown type is a text field. */
export function SchemaField({ field, values, onChange, error }: SchemaFieldProps) {
  const styles = useStyles();
  const { t } = useTranslation();
  const value = values[field.name];
  const common = {
    label: field.label,
    required: field.required,
    hint: field.help_text ?? null,
    validationMessage: error ?? null,
    validationState: error ? ("error" as const) : ("none" as const),
  };

  const kind = fieldKind(field);
  switch (kind) {
    case "textarea":
      return (
        <FluentField {...common}>
          <Textarea
            value={typeof value === "string" ? value : ""}
            onChange={(_, data) => onChange(field.name, data.value)}
            placeholder={field.placeholder ?? undefined}
            maxLength={field.max_length ?? undefined}
            resize="vertical"
          />
        </FluentField>
      );
    case "number":
      return (
        <FluentField {...common}>
          <Input
            type="number"
            value={typeof value === "number" ? String(value) : ""}
            min={field.min ?? undefined}
            max={field.max ?? undefined}
            onChange={(_, data) =>
              onChange(field.name, data.value === "" ? null : Number(data.value))
            }
          />
        </FluentField>
      );
    case "date":
    case "time":
      // Windows shows them as the person writes them; the value is ISO, which the platform reads.
      return (
        <FluentField {...common}>
          <Input
            type={kind}
            value={typeof value === "string" ? value : ""}
            onChange={(_, data) => onChange(field.name, data.value)}
          />
        </FluentField>
      );
    case "boolean":
      return (
        <FluentField hint={common.hint} validationMessage={common.validationMessage}>
          <Switch
            label={field.label}
            checked={value === true}
            onChange={(_, data) => onChange(field.name, data.checked)}
          />
        </FluentField>
      );
    case "select": {
      const selected = typeof value === "string" ? value : "";
      return (
        <FluentField {...common}>
          <Select value={selected} onChange={(_, data) => onChange(field.name, data.value)}>
            {!field.required && <option value="" />}
            {/* Without it the list would show its first option as if it were chosen. */}
            {field.required && selected === "" && (
              <option value="" disabled>
                {t("form.choose")}
              </option>
            )}
            {(field.options ?? []).map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
        </FluentField>
      );
    }
    case "multiselect": {
      const selected = Array.isArray(value)
        ? value.filter((v): v is string => typeof v === "string")
        : [];
      const options = field.options ?? [];
      return (
        <FluentField {...common}>
          {options.length <= 6 ? (
            <fieldset className={styles.group}>
              <legend className={styles.srOnly}>{field.label}</legend>
              {options.map((option) => (
                <Checkbox
                  key={option.value}
                  label={option.label}
                  checked={selected.includes(option.value)}
                  onChange={(_, data) =>
                    onChange(
                      field.name,
                      data.checked
                        ? [...selected, option.value]
                        : selected.filter((v) => v !== option.value),
                    )
                  }
                />
              ))}
            </fieldset>
          ) : (
            <Dropdown
              multiselect
              selectedOptions={selected}
              value={options
                .filter((o) => selected.includes(o.value))
                .map((o) => o.label)
                .join(", ")}
              onOptionSelect={(_, data) => onChange(field.name, data.selectedOptions)}
            >
              {options.map((option) => (
                <Option key={option.value} value={option.value}>
                  {option.label}
                </Option>
              ))}
            </Dropdown>
          )}
        </FluentField>
      );
    }
    default:
      return (
        <FluentField {...common}>
          <Input
            value={typeof value === "string" ? value : ""}
            onChange={(_, data) => onChange(field.name, data.value)}
            placeholder={field.placeholder ?? undefined}
            maxLength={field.max_length ?? undefined}
          />
        </FluentField>
      );
  }
}
