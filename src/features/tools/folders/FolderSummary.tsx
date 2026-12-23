/**
 * What a folder run did: the files written into the output folder (with a
 * button to open it in Explorer), the files that were skipped or failed
 * with the reason, and the progress while it runs. The progress and the
 * outcome are announced politely.
 */
import {
  Button,
  Caption1,
  MessageBar,
  MessageBarBody,
  makeStyles,
  Spinner,
  Subtitle2,
  Text,
  tokens,
} from "@fluentui/react-components";
import { FolderOpenRegular } from "@fluentui/react-icons";
import type { TFunction } from "i18next";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useServices } from "@/app/services";
import type { ToolFolder } from "@/platform/bridge";
import { formatSize } from "./plan";
import type { BatchOutcome, BatchProgress, ProblemReason } from "./runBatch";

const useStyles = makeStyles({
  root: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalM,
    padding: tokens.spacingHorizontalXL,
    borderRadius: tokens.borderRadiusLarge,
    border: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
    backgroundColor: tokens.colorNeutralBackground3,
  },
  list: {
    margin: 0,
    paddingLeft: tokens.spacingHorizontalL,
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalXXS,
    overflowWrap: "anywhere",
  },
  status: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalXXS },
  info: { color: tokens.colorNeutralForeground3 },
  controls: { display: "flex", flexWrap: "wrap", gap: tokens.spacingHorizontalS },
});

/** The words for one reason a file was not processed or its result not written. */
export function reasonText(t: TFunction, language: string, reason: ProblemReason): string {
  switch (reason.kind) {
    case "too_large":
      return t("toolFolders.reason.too_large", { size: formatSize(reason.maxBytes, language) });
    case "link":
    case "unreadable":
    case "too_deep":
    case "read_failed":
      return t(`toolFolders.reason.${reason.kind}`);
    case "run_failed":
    case "download_failed":
    case "write_failed":
      return t(`toolFolders.reason.${reason.kind}`, { message: reason.message });
    case "not_run":
      return t(`toolFolders.reason.not_run_${reason.why}`);
  }
}

export interface FolderSummaryProps {
  /** `null` while the first part is being prepared. */
  progress: BatchProgress | null;
  running: boolean;
  outcome: BatchOutcome | null;
  output: ToolFolder | null;
}

export function FolderSummary({ progress, running, outcome, output }: FolderSummaryProps) {
  const styles = useStyles();
  const { t, i18n } = useTranslation();
  const { bridge } = useServices();
  const [openFailed, setOpenFailed] = useState(false);

  if (!running && outcome === null) return null;
  const problems = outcome?.problems ?? [];
  const folderName = output?.name ?? "";

  return (
    <section className={styles.root} aria-label={t("toolFolders.summary")} aria-busy={running}>
      <Subtitle2>{t("toolFolders.summary")}</Subtitle2>

      <div role="status" aria-live="polite" className={styles.status}>
        {running && progress !== null && (
          <Spinner
            size="tiny"
            labelPosition="after"
            label={t("toolFolders.working", {
              part: progress.part,
              parts: progress.parts,
              step: t(`toolFolders.steps.${progress.step}`),
            })}
          />
        )}
        {!running && outcome !== null && (
          <>
            <Text>
              {outcome.written.length > 0
                ? t("toolFolders.written", { count: outcome.written.length, folder: folderName })
                : t("toolFolders.nothingWritten", { folder: folderName })}
            </Text>
            {outcome.parts.total > 1 && (
              <Caption1 className={styles.info}>
                {t("toolFolders.partsDone", {
                  done: outcome.parts.done,
                  total: outcome.parts.total,
                })}
              </Caption1>
            )}
          </>
        )}
      </div>

      {!running && outcome !== null && (
        <>
          {outcome.canceled && (
            <MessageBar intent="info">
              <MessageBarBody>{t("toolFolders.canceled")}</MessageBarBody>
            </MessageBar>
          )}
          {outcome.withoutFiles > 0 && outcome.written.length === 0 && (
            <MessageBar intent="info">
              <MessageBarBody>{t("toolFolders.noFiles")}</MessageBarBody>
            </MessageBar>
          )}

          {outcome.written.length > 0 && (
            <>
              <Text weight="semibold">{t("toolFolders.writtenList")}</Text>
              <ul className={styles.list}>
                {outcome.written.map((file) => (
                  <li key={file.id}>{file.fileName}</li>
                ))}
              </ul>
            </>
          )}

          {problems.length > 0 && (
            <>
              <Text weight="semibold">{t("toolFolders.problems")}</Text>
              <ul className={styles.list}>
                {problems.map((problem, index) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: the same name can fail twice
                  <li key={`${problem.name}:${index}`}>
                    {problem.name}: {reasonText(t, i18n.language, problem.reason)}
                  </li>
                ))}
              </ul>
            </>
          )}

          {output !== null && (
            <div className={styles.controls}>
              <Button
                icon={<FolderOpenRegular />}
                onClick={() => {
                  setOpenFailed(false);
                  bridge.toolFolders.open(output).catch(() => setOpenFailed(true));
                }}
              >
                {t("toolFolders.openOutput")}
              </Button>
            </div>
          )}
          {openFailed && (
            <MessageBar intent="error" role="alert">
              <MessageBarBody>{t("toolFolders.openFailed")}</MessageBarBody>
            </MessageBar>
          )}
        </>
      )}
    </section>
  );
}
