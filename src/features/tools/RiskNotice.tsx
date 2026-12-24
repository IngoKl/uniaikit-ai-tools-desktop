/**
 * A tool's risk classifications, as the platform's web page shows them: one
 * badge per entry with the level in words, and what each level means behind
 * a button. The kinds and levels are open sets; the words are the server's.
 */
import { Badge, Button, Caption1, makeStyles, tokens } from "@fluentui/react-components";
import { ChevronDownRegular, ChevronUpRegular } from "@fluentui/react-icons";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Risk } from "@/api/types";

const useStyles = makeStyles({
  root: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: tokens.spacingVerticalS,
  },
  badges: {
    display: "flex",
    flexWrap: "wrap",
    gap: tokens.spacingHorizontalS,
    margin: 0,
    padding: 0,
    listStyleType: "none",
  },
  // A long label wraps in a narrow window instead of being cut off.
  badge: { height: "auto", minHeight: "20px", whiteSpace: "normal", textAlign: "start" },
  hint: { color: tokens.colorNeutralForeground3 },
  details: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalS,
    margin: 0,
  },
  term: { fontWeight: tokens.fontWeightSemibold },
  definition: { margin: 0 },
});

type BadgeColor = "danger" | "warning" | "success" | "informative";

/** The color only supports the words; a level the app does not know stays neutral. */
const levelColors: Readonly<Record<string, BadgeColor>> = {
  unacceptable: "danger",
  high: "danger",
  limited: "warning",
  medium: "warning",
  low: "success",
  minimal: "success",
};

export function RiskNotice({ risks }: { risks: Risk[] | undefined }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const detailsId = useId();

  if (risks === undefined || risks.length === 0) return null;

  return (
    <section className={styles.root} aria-label={t("tools.risk.title")}>
      <ul className={styles.badges}>
        {risks.map((risk) => (
          <li key={risk.kind}>
            <Badge
              className={styles.badge}
              appearance="tint"
              size="large"
              color={levelColors[risk.level] ?? "informative"}
            >
              {risk.label}
            </Badge>
          </li>
        ))}
      </ul>
      <Caption1 className={styles.hint}>{t("tools.risk.disclaimer")}</Caption1>
      <Button
        size="small"
        appearance="subtle"
        icon={open ? <ChevronUpRegular /> : <ChevronDownRegular />}
        aria-expanded={open}
        aria-controls={open ? detailsId : undefined}
        onClick={() => setOpen(!open)}
      >
        {t("tools.risk.explain")}
      </Button>
      {open && (
        <dl id={detailsId} className={styles.details}>
          {risks.map((risk) => (
            <div key={risk.kind}>
              <dt className={styles.term}>{risk.label}</dt>
              <dd className={styles.definition}>{risk.text}</dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}
