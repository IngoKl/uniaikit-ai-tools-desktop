/**
 * „Als Datei speichern“ in the result view: the button and what it says
 * afterwards („Gespeichert als …“ with „Im Ordner zeigen“, or the error).
 */
import {
  Button,
  MessageBar,
  MessageBarActions,
  MessageBarBody,
  Spinner,
} from "@fluentui/react-components";
import { SaveRegular } from "@fluentui/react-icons";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { RunResult } from "@/api/types";
import { useServices } from "@/app/services";
import { saveErrorMessage } from "@/lib/errorMessage";
import type { SavedFile } from "@/platform/bridge";
import { useSaveResult } from "@/runs/saveResult";

type SaveStatus =
  | { kind: "idle" }
  | { kind: "saving" }
  | { kind: "saved"; file: SavedFile }
  | { kind: "failed"; message: string };

/** Runs a save (`null`: the person canceled) and tracks what to say about it. */
export function useSaveStatus(run: () => Promise<SavedFile | null>) {
  const { t } = useTranslation();
  const [status, setStatus] = useState<SaveStatus>({ kind: "idle" });

  const save = async () => {
    setStatus({ kind: "saving" });
    try {
      const file = await run();
      setStatus(file === null ? { kind: "idle" } : { kind: "saved", file });
    } catch (error) {
      setStatus({ kind: "failed", message: saveErrorMessage(t, error) });
    }
  };
  return { status, save };
}

export function useSaveAction(result: RunResult, fallbackName: string) {
  const saveResult = useSaveResult();
  return useSaveStatus(() => saveResult(result, fallbackName));
}

export function SaveButton({
  saving,
  onSave,
  size = "medium",
}: {
  saving: boolean;
  onSave: () => void;
  size?: "small" | "medium";
}) {
  const { t } = useTranslation();
  return (
    <Button
      size={size}
      icon={saving ? <Spinner size="tiny" /> : <SaveRegular />}
      disabledFocusable={saving}
      onClick={onSave}
    >
      {t("result.saveAsFile")}
    </Button>
  );
}

export function SaveStatusMessage({ status }: { status: SaveStatus }) {
  const { t } = useTranslation();
  const { bridge } = useServices();
  if (status.kind === "saved") {
    return (
      <MessageBar intent="success" role="status">
        <MessageBarBody>{t("save.saved", { name: status.file.fileName })}</MessageBarBody>
        <MessageBarActions>
          <Button onClick={() => void bridge.files.reveal(status.file)}>{t("save.reveal")}</Button>
        </MessageBarActions>
      </MessageBar>
    );
  }
  if (status.kind === "failed") {
    return (
      <MessageBar intent="error" role="alert">
        <MessageBarBody>{status.message}</MessageBarBody>
      </MessageBar>
    );
  }
  return null;
}
