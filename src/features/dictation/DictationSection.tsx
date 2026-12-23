/**
 * Einstellungen › Diktieren: on/off, the dictation button, hold or toggle,
 * microphone (with a level test), language, where the „Hört zu …“ pill
 * sits, where speech is recognized, the models, the
 * optional cleanup and a field to try it out.
 */
import {
  Body1,
  Button,
  Caption1,
  Dropdown,
  Field,
  MessageBar,
  MessageBarBody,
  makeStyles,
  mergeClasses,
  Option,
  ProgressBar,
  Radio,
  RadioGroup,
  Subtitle2,
  Switch,
  Text,
  Textarea,
  tokens,
} from "@fluentui/react-components";
import { MicRegular, StopRegular } from "@fluentui/react-icons";
import type { TFunction } from "i18next";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useServices } from "@/app/services";
import { Surface } from "@/components/Surface";
import { dictationErrorMessage } from "@/lib/errorMessage";
import {
  COPILOT_SHORTCUT,
  type DictationEngineMode,
  type DictationLanguage,
  type DictationSettings,
  type DictationState,
  type DictationStatus,
  type DictationTriggerMode,
  isFastEnough,
  OVERLAY_POSITIONS,
  type OverlayPosition,
} from "@/platform/dictation";
import { BindingField, bindingLabel } from "./BindingField";
import { ModelList } from "./ModelList";
import {
  useDictationStatus,
  useMicrophones,
  useMicTest,
  useSaveDictationSettings,
} from "./useDictation";

const useStyles = makeStyles({
  root: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalL },
  stack: { display: "grid", gap: tokens.spacingVerticalS },
  muted: { color: tokens.colorNeutralForeground3 },
  fieldset: {
    border: "none",
    margin: 0,
    padding: 0,
    display: "grid",
    gap: tokens.spacingVerticalXS,
  },
  legend: { padding: 0, marginBottom: tokens.spacingVerticalXS },
  micTest: {
    display: "grid",
    gridTemplateColumns: "auto 1fr",
    alignItems: "center",
    columnGap: tokens.spacingHorizontalM,
    rowGap: tokens.spacingVerticalXS,
  },
  meter: { minWidth: "120px" },
  meterHint: { gridColumn: "1 / -1" },
});

const DEFAULT_MIC = "__default__";

/** What „Automatisch“ will do on this PC, after the speed check (or before it). */
function autoText(t: TFunction, state: DictationState): string {
  if (!state.serverAvailable) return t("dictation.autoLocalOnly");
  if (state.benchmark === null) return t("dictation.autoPending");
  return isFastEnough(state.benchmark) ? t("dictation.autoFast") : t("dictation.autoSlow");
}

function statusText(t: TFunction, status: DictationStatus): string {
  if (status.phase === "listening") return t("dictation.status.listening");
  if (status.phase === "recognizing")
    return status.route === "server"
      ? t("dictation.status.recognizingServer")
      : t("dictation.status.recognizing");
  if (status.phase === "cleaning") return t("dictation.status.cleaning");
  if (status.outcome === "error")
    return dictationErrorMessage(t, { code: status.code ?? "", message: "" });
  switch (status.outcome) {
    case "pasted":
    case "focus_changed":
    case "password_field":
    case "elevated":
    case "blocked":
    case "failed":
    case "empty":
    case "too_short":
    case "canceled":
      return t(`dictation.status.${status.outcome}`);
    default:
      return "";
  }
}

export interface DictationSectionProps {
  state: DictationState;
}

export function DictationSection({ state }: DictationSectionProps) {
  const styles = useStyles();
  const { t } = useTranslation();
  const save = useSaveDictationSettings();
  const status = useDictationStatus();
  const microphones = useMicrophones(state.configured);
  const micTest = useMicTest();
  const [capturing, setCapturing] = useState(false);
  const [capturingSecond, setCapturingSecond] = useState(false);
  const { settings } = state;
  const { bridge } = useServices();

  const update = (patch: Partial<DictationSettings>) => save.mutate({ ...settings, ...patch });
  const onCapturing = (active: boolean) => {
    void bridge.dictation.capture(active).catch(() => {});
  };
  // Audio leaves the PC with Server, and with Automatisch when it falls back.
  const audioLeaves =
    state.serverAvailable && (settings.engine === "server" || settings.engine === "auto");
  const error = save.isError ? dictationErrorMessage(t, save.error) : undefined;
  const selectedModel =
    settings.modelId ??
    state.models.find((m) => m.recommended && m.state === "installed")?.id ??
    state.models.find((m) => m.state === "installed")?.id ??
    null;
  const anyInstalled = state.models.some((m) => m.state === "installed");
  const lone = settings.binding.kind === "lone_key";
  const mouse = settings.binding.kind === "mouse_button";
  const copilot =
    settings.binding.kind === "shortcut" && settings.binding.value === COPILOT_SHORTCUT;
  const ready = state.active && (anyInstalled || state.serverAvailable);

  const micOptions = microphones.data ?? [];
  const micValue = settings.microphone ?? DEFAULT_MIC;
  const micLabel =
    micValue === DEFAULT_MIC
      ? t("dictation.defaultMicrophone")
      : (micOptions.find((m) => m.id === micValue)?.name ?? t("dictation.defaultMicrophone"));
  // The chosen microphone is unplugged: the core falls back to the default one.
  const micMissing =
    settings.microphone !== null &&
    microphones.isSuccess &&
    !micOptions.some((m) => m.id === settings.microphone);
  const micTestError = micTest.error !== null ? dictationErrorMessage(t, micTest.error) : undefined;

  return (
    <div className={styles.root}>
      <Surface compact aria-labelledby="dictation-general">
        <Subtitle2 id="dictation-general">{t("dictation.general")}</Subtitle2>
        <Switch
          label={t("dictation.enable")}
          checked={settings.enabled}
          disabled={save.isPending}
          aria-describedby="dictation-enable-hint"
          onChange={(_, data) => update({ enabled: data.checked })}
        />
        <Caption1 id="dictation-enable-hint" className={styles.muted}>
          {t("dictation.enableHint")}
        </Caption1>
        {settings.enabled && state.bindingError !== undefined && (
          <MessageBar intent="warning" layout="multiline" role="alert">
            <MessageBarBody>
              {dictationErrorMessage(t, { code: state.bindingError, message: "" })}
            </MessageBarBody>
          </MessageBar>
        )}
        {settings.enabled && state.bindingError === undefined && (
          <Body1 role="status">
            {ready
              ? t(
                  settings.triggerMode === "hold" ? "dictation.readyHold" : "dictation.readyToggle",
                  {
                    binding: bindingLabel(t, settings.binding),
                  },
                )
              : t("dictation.needsModel")}
          </Body1>
        )}
        {error !== undefined && !capturing && <Text role="alert">{error}</Text>}
      </Surface>

      <Surface compact aria-labelledby="dictation-button">
        <Subtitle2 id="dictation-button">{t("dictation.button")}</Subtitle2>
        <BindingField
          binding={settings.binding}
          disabled={save.isPending}
          onCapturing={(active) => {
            setCapturing(active);
            onCapturing(active);
          }}
          onChange={(binding) => update({ binding })}
          error={capturing || capturingSecond ? undefined : error}
        />
        {lone && <Caption1 className={styles.muted}>{t("dictation.loneKeyNote")}</Caption1>}
        {mouse && <Caption1 className={styles.muted}>{t("dictation.mouseNote")}</Caption1>}
        {copilot && <Caption1 className={styles.muted}>{t("dictation.copilotNote")}</Caption1>}
        {state.cleanupAvailable && (
          <div className={styles.stack}>
            <Body1 id="dictation-cleanup-button">{t("dictation.cleanupButton")}</Body1>
            <Caption1 className={styles.muted}>{t("dictation.cleanupButtonHint")}</Caption1>
            <BindingField
              binding={settings.cleanupBinding}
              idPrefix="dictation-cleanup-binding"
              captureLabel={t("dictation.cleanupCapture")}
              offerCopilot={false}
              onRemove={() => update({ cleanupBinding: null })}
              disabled={save.isPending}
              onCapturing={(active) => {
                setCapturingSecond(active);
                onCapturing(active);
              }}
              onChange={(cleanupBinding) => update({ cleanupBinding })}
            />
          </div>
        )}
        <fieldset className={styles.fieldset}>
          <legend className={styles.legend}>
            <Body1>{t("dictation.mode")}</Body1>
          </legend>
          <RadioGroup
            value={settings.triggerMode}
            onChange={(_, data) => update({ triggerMode: data.value as DictationTriggerMode })}
          >
            <Radio value="hold" label={t("dictation.hold")} />
            <Radio value="toggle" label={t("dictation.toggle")} />
          </RadioGroup>
        </fieldset>
      </Surface>

      <Surface compact aria-labelledby="dictation-input">
        <Subtitle2 id="dictation-input">{t("dictation.input")}</Subtitle2>
        <Field
          label={t("dictation.microphone")}
          hint={micMissing ? t("dictation.microphoneMissing") : t("dictation.microphoneHint")}
        >
          <Dropdown
            value={micLabel}
            selectedOptions={[micValue]}
            onOptionSelect={(_, data) =>
              update({
                microphone: data.optionValue === DEFAULT_MIC ? null : (data.optionValue ?? null),
              })
            }
          >
            <Option value={DEFAULT_MIC}>{t("dictation.defaultMicrophone")}</Option>
            {micOptions.map((mic) => (
              <Option key={mic.id} value={mic.id}>
                {mic.name}
              </Option>
            ))}
          </Dropdown>
        </Field>
        <div className={styles.micTest}>
          <Button
            icon={micTest.active ? <StopRegular /> : <MicRegular />}
            aria-pressed={micTest.active}
            disabled={!state.configured}
            onClick={() => micTest.set(!micTest.active)}
          >
            {micTest.active ? t("dictation.micTestStop") : t("dictation.micTest")}
          </Button>
          <ProgressBar
            className={styles.meter}
            aria-label={t("dictation.micLevel")}
            value={micTest.active ? micTest.level : 0}
            max={1}
            thickness="large"
          />
          <Caption1 className={mergeClasses(styles.muted, styles.meterHint)} role="status">
            {micTest.active ? t("dictation.micTestRunning") : ""}
          </Caption1>
          {micTestError !== undefined && (
            <Text className={styles.meterHint} role="alert">
              {micTestError}
            </Text>
          )}
        </div>
        <Field label={t("dictation.language")} hint={t("dictation.languageHint")}>
          <Dropdown
            value={t(`dictation.languages.${settings.language}`)}
            selectedOptions={[settings.language]}
            onOptionSelect={(_, data) =>
              update({ language: (data.optionValue ?? "auto") as DictationLanguage })
            }
          >
            {(["auto", "de", "en"] as const).map((language) => (
              <Option key={language} value={language}>
                {t(`dictation.languages.${language}`)}
              </Option>
            ))}
          </Dropdown>
        </Field>
        <Field label={t("dictation.overlayPosition")} hint={t("dictation.overlayPositionHint")}>
          <Dropdown
            value={t(`dictation.overlayPositions.${settings.overlayPosition}`)}
            selectedOptions={[settings.overlayPosition]}
            onOptionSelect={(_, data) =>
              update({ overlayPosition: (data.optionValue ?? "bottom_center") as OverlayPosition })
            }
          >
            {OVERLAY_POSITIONS.map((position) => (
              <Option key={position} value={position}>
                {t(`dictation.overlayPositions.${position}`)}
              </Option>
            ))}
          </Dropdown>
        </Field>
      </Surface>

      <Surface compact aria-labelledby="dictation-engine">
        <Subtitle2 id="dictation-engine">{t("dictation.engine")}</Subtitle2>
        <RadioGroup
          aria-labelledby="dictation-engine"
          value={settings.engine}
          onChange={(_, data) => update({ engine: data.value as DictationEngineMode })}
        >
          <Radio value="local" label={t("dictation.engineLocal")} />
          <Radio
            value="server"
            label={t("dictation.engineServer")}
            disabled={!state.serverAvailable}
          />
          <Radio value="auto" label={t("dictation.engineAuto")} />
        </RadioGroup>
        {!state.serverAvailable && (
          <Caption1 className={styles.muted}>{t("dictation.serverUnavailable")}</Caption1>
        )}
        {audioLeaves && (
          <MessageBar intent="warning" layout="multiline">
            <MessageBarBody>
              {settings.engine === "server"
                ? t("dictation.serverAudioLeaves")
                : t("dictation.autoAudioLeaves")}
            </MessageBarBody>
          </MessageBar>
        )}
        {settings.engine === "auto" && (
          <Caption1 className={styles.muted}>{autoText(t, state)}</Caption1>
        )}
        <Subtitle2 id="dictation-models">{t("dictation.models")}</Subtitle2>
        <Caption1 className={styles.muted}>{t("dictation.modelsHint")}</Caption1>
        <ModelList
          models={state.models}
          selectedId={selectedModel}
          onSelect={(modelId) => update({ modelId })}
        />
      </Surface>

      <Surface compact aria-labelledby="dictation-cleanup">
        <Subtitle2 id="dictation-cleanup">{t("dictation.cleanupTitle")}</Subtitle2>
        <Switch
          label={t("dictation.cleanup")}
          checked={settings.cleanup && state.cleanupAvailable}
          disabled={!state.cleanupAvailable || save.isPending}
          aria-describedby="dictation-cleanup-hint"
          onChange={(_, data) => update({ cleanup: data.checked })}
        />
        <Caption1 id="dictation-cleanup-hint" className={styles.muted}>
          {state.cleanupAvailable ? t("dictation.cleanupHint") : t("dictation.cleanupUnavailable")}
        </Caption1>
      </Surface>

      <Surface compact aria-labelledby="dictation-test">
        <Subtitle2 id="dictation-test">{t("dictation.test")}</Subtitle2>
        <Field label={t("dictation.testLabel")} hint={t("dictation.testHint")}>
          <Textarea resize="vertical" rows={4} />
        </Field>
        <Text role="status" aria-live="polite">
          {status ? statusText(t, status) : ""}
        </Text>
      </Surface>
    </div>
  );
}
