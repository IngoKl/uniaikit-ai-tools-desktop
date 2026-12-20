/**
 * The files a drop or pick refused, each with its name and the reason, in an
 * alert so a screen reader announces them when they appear. Shared by the
 * tool form's drop zone and the chat composer.
 */
import { Caption1, makeStyles, tokens } from "@fluentui/react-components";
import type { TFunction } from "i18next";
import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { formatBytes } from "@/lib/format";
import type { FileRefusal } from "./dropRules";

const useStyles = makeStyles({
  list: { listStyle: "none", margin: 0, padding: 0, width: "100%" },
  item: { color: tokens.colorPaletteRedForeground1 },
});

/** The words for one refusal: the file's name, then why. */
export function refusalText(t: TFunction, language: string, refusal: FileRefusal): string {
  switch (refusal.kind) {
    case "file_type":
      return t("form.fileType", { file: refusal.file });
    case "file_too_large":
      return t("form.fileTooLarge", {
        file: refusal.file,
        size: formatBytes(refusal.maxBytes, language),
      });
    case "too_many_files":
      return t("form.fileTooMany", { file: refusal.file, count: refusal.max });
  }
}

/** What the last drop or pick refused; `round` renews the alert even for the same words. */
export interface Refusals {
  round: number;
  items: readonly FileRefusal[];
}

export function useRefusals() {
  const [refusals, setRefusals] = useState<Refusals>({ round: 0, items: [] });
  /** Replaces what was refused before; an empty list clears it. */
  const refuse = useCallback(
    (items: readonly FileRefusal[]) =>
      setRefusals((current) => ({ round: current.round + 1, items })),
    [],
  );
  const clear = useCallback(() => setRefusals((current) => ({ ...current, items: [] })), []);
  return { refusals, refuse, clear };
}

export function FileRefusals({ refusals }: { refusals: Refusals }) {
  const styles = useStyles();
  const { t, i18n } = useTranslation();
  if (refusals.items.length === 0) return null;
  const texts = [...new Set(refusals.items.map((item) => refusalText(t, i18n.language, item)))];
  return (
    <ul key={refusals.round} className={styles.list} role="alert">
      {texts.map((text) => (
        <li key={text} className={styles.item}>
          <Caption1>{text}</Caption1>
        </li>
      ))}
    </ul>
  );
}
