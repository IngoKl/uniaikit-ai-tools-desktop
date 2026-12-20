/** The speech models the platform offers: download (resumable), progress, use, delete. */
import {
  Badge,
  Body1Strong,
  Button,
  Caption1,
  makeStyles,
  ProgressBar,
  Radio,
  Text,
  tokens,
} from "@fluentui/react-components";
import { ArrowDownloadRegular, DeleteRegular, DismissRegular } from "@fluentui/react-icons";
import { useTranslation } from "react-i18next";
import { SURFACE_GRAIN } from "@/app/atmosphere";
import { dictationErrorMessage } from "@/lib/errorMessage";
import type { DictationModelProgress, DictationModelStatus } from "@/platform/dictation";
import { useModelActions, useModelProgress } from "./useDictation";

const useStyles = makeStyles({
  list: {
    listStyleType: "none",
    margin: 0,
    padding: 0,
    display: "grid",
    gap: tokens.spacingVerticalS,
  },
  item: {
    display: "grid",
    gap: tokens.spacingVerticalXS,
    padding: tokens.spacingHorizontalM,
    borderRadius: tokens.borderRadiusLarge,
    backgroundColor: tokens.colorNeutralBackground3,
    backgroundImage: SURFACE_GRAIN,
  },
  head: { display: "flex", flexWrap: "wrap", alignItems: "center", gap: tokens.spacingHorizontalS },
  actions: { display: "flex", flexWrap: "wrap", gap: tokens.spacingHorizontalS },
  muted: { color: tokens.colorNeutralForeground3 },
});

/** `1,2 GB` / `640 MB` in the person's language. */
export function formatBytes(bytes: number, locale: string): string {
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit += 1;
  }
  const digits = unit >= 2 && value < 10 ? 1 : 0;
  return `${value.toLocaleString(locale, { maximumFractionDigits: digits })} ${units[unit]}`;
}

export interface ModelListProps {
  models: DictationModelStatus[];
  /** The model in use (the chosen one, else the recommended one). */
  selectedId: string | null;
  onSelect: (id: string) => void;
}

function current(model: DictationModelStatus, progress: DictationModelProgress | undefined) {
  // Events lead while a download runs; afterwards the core's state is the truth.
  const running = progress?.state === "downloading" || progress?.state === "installing";
  if (progress === undefined || !running) return { state: model.state, received: model.received };
  return { state: progress.state, received: progress.received };
}

export function ModelList({ models, selectedId, onSelect }: ModelListProps) {
  const styles = useStyles();
  const { t, i18n } = useTranslation();
  const progress = useModelProgress();
  const { download, cancel, remove } = useModelActions();
  const size = (bytes: number) => formatBytes(bytes, i18n.language);

  if (models.length === 0) return <Body1Strong>{t("dictation.noModels")}</Body1Strong>;

  return (
    <ul className={styles.list} aria-label={t("dictation.models")}>
      {models.map((model) => {
        const { state, received } = current(model, progress[model.id]);
        const busy = state === "downloading" || state === "installing";
        const failedCode = progress[model.id]?.code;
        const labelId = `dictation-model-${model.id}`;
        return (
          <li key={model.id} className={styles.item} aria-labelledby={labelId}>
            <div className={styles.head}>
              <Body1Strong id={labelId}>{model.label}</Body1Strong>
              {model.recommended && (
                <Badge appearance="tint" color="brand">
                  {t("dictation.recommended")}
                </Badge>
              )}
              {state === "installed" && (
                <Badge appearance="outline" color="success">
                  {t("dictation.installed")}
                </Badge>
              )}
            </div>
            <Caption1 className={styles.muted}>
              {t("dictation.modelFacts", { size: size(model.bytes), license: model.license })}
            </Caption1>
            {busy && (
              <div role="status">
                <ProgressBar
                  {...(state === "installing"
                    ? {}
                    : { value: model.bytes > 0 ? received / model.bytes : 0 })}
                  aria-label={t("dictation.downloadProgressLabel", { model: model.label })}
                />
                <Caption1>
                  {state === "installing"
                    ? t("dictation.installing")
                    : t("dictation.downloadProgress", {
                        received: size(received),
                        total: size(model.bytes),
                      })}
                </Caption1>
              </div>
            )}
            {failedCode !== undefined &&
              !busy &&
              state !== "installed" &&
              failedCode !== "model_download_canceled" && (
                <Text role="alert">
                  {dictationErrorMessage(t, { code: failedCode, message: "" })}
                </Text>
              )}
            <div className={styles.actions}>
              {state === "installed" && (
                <Radio
                  name="dictation-model"
                  value={model.id}
                  checked={selectedId === model.id}
                  onChange={() => onSelect(model.id)}
                  label={t("dictation.useModel")}
                  aria-describedby={labelId}
                />
              )}
              {state === "not_installed" && (
                <Button
                  icon={<ArrowDownloadRegular />}
                  aria-describedby={labelId}
                  onClick={() => download.mutate(model.id)}
                >
                  {received > 0 ? t("dictation.resume") : t("dictation.download")}
                </Button>
              )}
              {state === "downloading" && (
                <Button
                  icon={<DismissRegular />}
                  aria-describedby={labelId}
                  onClick={() => cancel.mutate(model.id)}
                >
                  {t("dictation.cancelDownload")}
                </Button>
              )}
              {state === "installed" && (
                <Button
                  appearance="subtle"
                  icon={<DeleteRegular />}
                  aria-describedby={labelId}
                  onClick={() => remove.mutate(model.id)}
                >
                  {t("dictation.deleteModel")}
                </Button>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
