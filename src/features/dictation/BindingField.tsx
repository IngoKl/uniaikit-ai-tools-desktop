/**
 * The capture field „Taste festlegen“: shows the bound button and, while
 * capturing, reads the next key, combo or mouse side button in this window
 * only. The core stops watching the current button meanwhile, so pressing
 * it records it instead of dictating.
 */
import {
  Button,
  Caption1,
  makeStyles,
  mergeClasses,
  shorthands,
  Text,
  tokens,
} from "@fluentui/react-components";
import { KeyboardRegular } from "@fluentui/react-icons";
import type { TFunction } from "i18next";
import { type KeyboardEvent, type MouseEvent, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { COPILOT_SHORTCUT, type DictationBinding } from "@/platform/dictation";
import { type BindingCheck, captureFromKey, captureFromMouse } from "@/platform/dictationBinding";

const useStyles = makeStyles({
  row: { display: "flex", flexWrap: "wrap", alignItems: "center", gap: tokens.spacingHorizontalS },
  keycap: {
    display: "inline-flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalXS,
    minHeight: "32px",
    padding: `0 ${tokens.spacingHorizontalM}`,
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorNeutralBackground3,
    ...shorthands.border(tokens.strokeWidthThin, "solid", tokens.colorNeutralStroke2),
    fontWeight: tokens.fontWeightSemibold,
  },
  capturing: {
    ...shorthands.borderColor(tokens.colorBrandStroke1),
    outlineStyle: "solid",
    outlineWidth: tokens.strokeWidthThick,
    outlineColor: tokens.colorBrandStroke1,
  },
  muted: { color: tokens.colorNeutralForeground3 },
});

/** The binding as people read it, e.g. „Strg + Alt + D“ or „Copilot-Taste“. */
export function bindingLabel(t: TFunction, binding: DictationBinding): string {
  if (binding.kind === "lone_key") return t(`dictation.keys.${binding.value}`);
  if (binding.kind === "mouse_button") return t(`dictation.keys.${binding.value}`);
  if (binding.value === COPILOT_SHORTCUT) return t("dictation.keys.copilot");
  return binding.value
    .split("+")
    .map((part) => {
      switch (part) {
        case "Ctrl":
          return t("dictation.keys.ctrl");
        case "Shift":
          return t("dictation.keys.shift");
        case "Super":
          return t("dictation.keys.win");
        case "Space":
          return t("dictation.keys.space");
        default:
          return part;
      }
    })
    .join(" + ");
}

export interface BindingFieldProps {
  /** `null`: no button yet (the optional „Diktieren + glätten“). */
  binding: DictationBinding | null;
  /** Makes the field's element ids unique when there are two. */
  idPrefix?: string;
  /** The capture button's visible text; default „Taste festlegen“. */
  captureLabel?: string;
  /** Offer „Copilot-Taste verwenden“ (the dictation button only). */
  offerCopilot?: boolean;
  /** Offer „Taste entfernen“ (the optional button only). */
  onRemove?: () => void;
  disabled?: boolean;
  /** The capture field opened or closed (the core rests the current button). */
  onCapturing: (active: boolean) => void;
  /** A new binding the person pressed (already checked like the core does). */
  onChange: (binding: DictationBinding) => void;
  /** The last refusal, worded by the parent (e.g. `shortcut_taken` from the core). */
  error?: string | undefined;
}

export function BindingField({
  binding,
  idPrefix = "dictation-binding",
  captureLabel,
  offerCopilot = true,
  onRemove,
  disabled,
  onCapturing,
  onChange,
  error,
}: BindingFieldProps) {
  const captureId = `${idPrefix}-button`;
  const valueId = `${idPrefix}-value`;
  const hintId = `${idPrefix}-capture`;
  const styles = useStyles();
  const { t } = useTranslation();
  const [capturing, setCapturing] = useState(false);
  const [refusal, setRefusal] = useState<BindingCheck | null>(null);
  // A lone Right Ctrl / Right Alt binds only when no other key came between.
  const lone = useRef<string | null>(null);

  const stop = (next?: DictationBinding) => {
    setCapturing(false);
    lone.current = null;
    onCapturing(false);
    if (next) onChange(next);
  };
  const start = () => {
    setRefusal(null);
    setCapturing(true);
    onCapturing(true);
  };
  useEffect(() => {
    if (capturing) document.getElementById(captureId)?.focus();
  }, [capturing, captureId]);

  const finish = (check: BindingCheck) => {
    if (check.ok) stop(check.binding);
    else setRefusal(check);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!capturing) return;
    if (event.code === "Escape" && !event.ctrlKey && !event.altKey && !event.metaKey) {
      event.preventDefault();
      stop();
      return;
    }
    if (event.code === "Tab" && !event.ctrlKey && !event.altKey) {
      stop();
      return;
    }
    event.preventDefault();
    const altGrCtrl = lone.current === "AltRight" && event.code === "ControlLeft";
    if (event.code === "ControlRight" || event.code === "AltRight") lone.current = event.code;
    else if (!altGrCtrl) lone.current = null;
    const step = captureFromKey(event.nativeEvent);
    if (step.kind === "done") {
      lone.current = null;
      finish(step.check);
    }
  };
  const onKeyUp = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!capturing) return;
    event.preventDefault();
    if (lone.current !== event.code) return;
    const step = captureFromKey(event.nativeEvent);
    if (step.kind === "done") finish(step.check);
  };
  const onMouse = (event: MouseEvent<HTMLButtonElement>) => {
    if (!capturing) return;
    const step = captureFromMouse(event.button);
    if (step.kind === "done") {
      // X1 would otherwise mean „Zurück“ in this window too.
      event.preventDefault();
      finish(step.check);
    }
  };

  const refusalText =
    refusal && !refusal.ok
      ? t(
          refusal.code === "shortcut_reserved"
            ? "dictation.errors.shortcut_reserved"
            : "dictation.errors.binding_invalid",
        )
      : undefined;
  const shown = refusalText ?? error;

  return (
    <div>
      <div className={styles.row}>
        <span className={mergeClasses(styles.keycap, capturing && styles.capturing)} id={valueId}>
          <KeyboardRegular aria-hidden />
          {binding === null ? t("dictation.cleanupButtonNone") : bindingLabel(t, binding)}
        </span>
        <Button
          id={captureId}
          disabled={disabled === true}
          aria-describedby={`${valueId} ${hintId}`}
          aria-pressed={capturing}
          onClick={() => (capturing ? stop() : start())}
          onKeyDown={onKeyDown}
          onKeyUp={onKeyUp}
          onMouseDown={onMouse}
          onMouseUp={(event) => {
            if (capturing && (event.button === 3 || event.button === 4)) event.preventDefault();
          }}
          onBlur={() => capturing && stop()}
        >
          {capturing ? t("dictation.captureStop") : (captureLabel ?? t("dictation.capture"))}
        </Button>
        {offerCopilot && (
          <Button
            appearance="subtle"
            disabled={disabled || capturing}
            onClick={() => onChange({ kind: "shortcut", value: COPILOT_SHORTCUT })}
          >
            {t("dictation.useCopilot")}
          </Button>
        )}
        {onRemove !== undefined && binding !== null && (
          <Button appearance="subtle" disabled={disabled || capturing} onClick={onRemove}>
            {t("dictation.cleanupButtonRemove")}
          </Button>
        )}
      </div>
      <Caption1 id={hintId} className={styles.muted} role="status">
        {capturing ? t("dictation.capturing") : ""}
      </Caption1>
      {shown !== undefined && <Text role="alert">{shown}</Text>}
    </div>
  );
}
