/**
 * The files of a files run (`RunResult.kind` `files`, e.g. the literature
 * renamer): the person's own files under new names. Each file is listed by
 * name with its own „Speichern“; „Alle speichern …“ asks for a folder and
 * writes them all. The report text above stays saveable as Markdown through
 * `ResultActions`. Nothing is written to the PC until the person saves.
 *
 * Info and controls sit on separate rows; every action is a button.
 */
import {
  Body1,
  Button,
  MessageBar,
  MessageBarActions,
  MessageBarBody,
  makeStyles,
  Spinner,
  tokens,
} from "@fluentui/react-components";
import { DocumentRegular, FolderArrowRightRegular, SaveRegular } from "@fluentui/react-icons";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { ResultFile, RunResult } from "@/api/types";
import { useServices } from "@/app/services";
import { saveErrorMessage } from "@/lib/errorMessage";
import { type SaveAllOutcome, useSaveAllFiles, useSaveResultFile } from "@/runs/saveResult";
import { ResultActions } from "./ResultActions";
import { SaveStatusMessage, useSaveStatus } from "./SaveResult";

const useStyles = makeStyles({
  root: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalM },
  list: {
    listStyle: "none",
    margin: 0,
    padding: 0,
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalM,
  },
  file: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalXS },
  name: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
    overflowWrap: "anywhere",
    minWidth: 0,
  },
  row: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
  },
});

function FileRow({ file, size }: { file: ResultFile; size: "small" | "medium" }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const saveFile = useSaveResultFile();
  const saving = useSaveStatus(() => saveFile(file));
  return (
    <li className={styles.file}>
      <div className={styles.name}>
        <DocumentRegular aria-hidden />
        <Body1>{file.filename}</Body1>
      </div>
      <div className={styles.row}>
        <Button
          size={size}
          icon={saving.status.kind === "saving" ? <Spinner size="tiny" /> : <SaveRegular />}
          disabledFocusable={saving.status.kind === "saving"}
          aria-label={t("result.saveFileNamed", { name: file.filename })}
          onClick={() => void saving.save()}
        >
          {t("result.saveFile")}
        </Button>
      </div>
      <SaveStatusMessage status={saving.status} />
    </li>
  );
}

type AllStatus =
  | { kind: "idle" }
  | { kind: "saving" }
  | { kind: "done"; outcome: SaveAllOutcome }
  | { kind: "failed"; message: string };

function SaveAll({
  files,
  toolId,
  size,
}: {
  files: readonly ResultFile[];
  toolId: string;
  size: "small" | "medium";
}) {
  const { t } = useTranslation();
  const { bridge } = useServices();
  const saveAll = useSaveAllFiles(toolId);
  const [status, setStatus] = useState<AllStatus>({ kind: "idle" });

  const run = async () => {
    setStatus({ kind: "saving" });
    try {
      const outcome = await saveAll(files);
      setStatus(outcome === null ? { kind: "idle" } : { kind: "done", outcome });
    } catch (error) {
      setStatus({ kind: "failed", message: saveErrorMessage(t, error) });
    }
  };

  return (
    <>
      <div>
        <Button
          size={size}
          icon={status.kind === "saving" ? <Spinner size="tiny" /> : <FolderArrowRightRegular />}
          disabledFocusable={status.kind === "saving"}
          onClick={() => void run()}
        >
          {t("result.saveAll")}
        </Button>
      </div>
      <div role="status" aria-live="polite">
        {status.kind === "done" && status.outcome.written.length > 0 && (
          <MessageBar intent="success">
            <MessageBarBody>
              {t("toolFolders.written", {
                count: status.outcome.written.length,
                folder: status.outcome.folder.name,
              })}
            </MessageBarBody>
            <MessageBarActions>
              <Button onClick={() => void bridge.toolFolders.open(status.outcome.folder)}>
                {t("toolFolders.openOutput")}
              </Button>
            </MessageBarActions>
          </MessageBar>
        )}
      </div>
      {status.kind === "done" && status.outcome.failed.length > 0 && (
        <MessageBar intent="error" role="alert">
          <MessageBarBody>
            {t("result.saveAllFailed", {
              count: status.outcome.failed.length,
              names: status.outcome.failed.map((failed) => failed.name).join(", "),
            })}{" "}
            {status.outcome.failed[0]?.message}
          </MessageBarBody>
        </MessageBar>
      )}
      {status.kind === "failed" && (
        <MessageBar intent="error" role="alert">
          <MessageBarBody>{status.message}</MessageBarBody>
        </MessageBar>
      )}
    </>
  );
}

export function FilesResult({
  result,
  fileName,
  toolId,
  credits,
  size = "medium",
}: {
  result: RunResult;
  fileName: string | undefined;
  /** The tool that ran; „Alle speichern …“ needs it to remember the folder. */
  toolId: string | undefined;
  credits?: string | null | undefined;
  size?: "small" | "medium";
}) {
  const styles = useStyles();
  const { t } = useTranslation();
  return (
    <div className={styles.root}>
      <ul className={styles.list} aria-label={t("result.files")}>
        {result.files.map((file) => (
          <FileRow key={file.id} file={file} size={size} />
        ))}
      </ul>
      {toolId !== undefined && <SaveAll files={result.files} toolId={toolId} size={size} />}
      <ResultActions result={result} fileName={fileName} credits={credits} size={size} />
    </div>
  );
}
