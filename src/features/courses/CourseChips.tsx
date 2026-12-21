/**
 * The chips of a course's facts: its language, in that language's own name
 * („Deutsch“, „English“), as the web's course cards show it. A screen reader
 * hears „Sprache:“ first; the chip carries the course's `lang`.
 */
import { Badge, makeStyles } from "@fluentui/react-components";
import { useTranslation } from "react-i18next";
import { visuallyHidden } from "@/components/visuallyHidden";
import { languageName } from "./courses";

const useStyles = makeStyles({ hidden: visuallyHidden });

export function LanguageChip({ code }: { code: string }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const name = languageName(code);
  if (name === null) return null;
  return (
    <>
      <span className={styles.hidden}>{t("courses.language")} </span>
      <Badge appearance="outline" color="informative" lang={code}>
        {name}
      </Badge>
    </>
  );
}
