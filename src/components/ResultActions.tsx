/**
 * What can be done with a finished answer: Kopieren, Als Datei speichern and
 * the credits it cost. Shared by tool results and chat answers. Key it by the
 * answer, so „Kopiert“ and „Gespeichert als …“ belong to one answer.
 */
import { Button, Caption1, makeStyles, tokens } from "@fluentui/react-components";
import { CheckmarkRegular, CopyRegular } from "@fluentui/react-icons";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { RunResult } from "@/api/types";
import { creditCount, formatCredits } from "@/lib/format";
import { SaveButton, SaveStatusMessage, useSaveAction } from "./SaveResult";

const useStyles = makeStyles({
  root: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalM },
  row: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
  },
  grow: { flexGrow: 1 },
});

export function ResultActions({
  result,
  fileName,
  credits,
  size = "medium",
}: {
  result: RunResult;
  /** Name for „Als Datei speichern“ when the server suggests none. */
  fileName: string | undefined;
  credits?: string | null | undefined;
  size?: "small" | "medium";
}) {
  const styles = useStyles();
  const { t, i18n } = useTranslation();
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const saving = useSaveAction(result, fileName ?? t("save.defaultName"));

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(result.markdown);
      setCopyFailed(false);
      setCopied(true);
    } catch {
      setCopyFailed(true);
    }
  };

  return (
    <div className={styles.root}>
      <div className={styles.row}>
        <Button
          size={size}
          icon={copied ? <CheckmarkRegular /> : <CopyRegular />}
          onClick={() => void copy()}
        >
          {copied ? t("result.copied") : t("result.copy")}
        </Button>
        <SaveButton
          size={size}
          saving={saving.status.kind === "saving"}
          onSave={() => void saving.save()}
        />
        <span className={styles.grow} />
        {credits != null && (
          <Caption1>
            {t("result.credits", {
              count: creditCount(credits),
              credits: formatCredits(credits, i18n.language),
            })}
          </Caption1>
        )}
      </div>
      {copyFailed && <Caption1 role="alert">{t("result.copyFailed")}</Caption1>}
      <SaveStatusMessage status={saving.status} />
    </div>
  );
}
