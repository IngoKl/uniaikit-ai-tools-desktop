/**
 * What the platform answered to a hand-in: for a quiz whether it was right,
 * the points, its explanation and (once no attempt follows) the solution; for
 * an essay the points, whether it passed, the criteria and, under the policy
 * `human`, that Lehrende grade it later. The text is the platform's and the
 * model's, so Markdown renders through `MarkdownView` only. The panel sits in
 * a live region so a screen reader hears the answer without moving focus.
 */
import {
  Badge,
  Body1,
  Caption1,
  makeStyles,
  mergeClasses,
  Subtitle2,
  tokens,
} from "@fluentui/react-components";
import {
  CheckmarkCircleRegular,
  ClockRegular,
  DismissCircleRegular,
  ErrorCircleRegular,
} from "@fluentui/react-icons";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { MarkdownView } from "@/components/MarkdownView";
import { isPartlyRight, type VerdictView } from "./courseBlocks";

const useStyles = makeStyles({
  panel: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalS,
    backgroundColor: tokens.colorNeutralBackground3,
    borderRadius: tokens.borderRadiusLarge,
    padding: tokens.spacingHorizontalL,
  },
  head: { display: "flex", flexWrap: "wrap", alignItems: "center", gap: tokens.spacingHorizontalS },
  good: { color: tokens.colorPaletteGreenForeground1 },
  bad: { color: tokens.colorPaletteMarigoldForeground1 },
  wait: { color: tokens.colorNeutralForeground3 },
  muted: { color: tokens.colorNeutralForeground3 },
  list: { margin: 0, paddingInlineStart: tokens.spacingHorizontalXL },
  criterion: { display: "flex", flexDirection: "column" },
  criteria: {
    listStyleType: "none",
    margin: 0,
    padding: 0,
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalXS,
  },
});

/** A number of points as the person reads it: no trailing zeros. */
export function formatPoints(value: number, locale: string): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(value);
}

export function VerdictPanel({
  verdict,
  kind,
  locale,
  children,
}: {
  verdict: VerdictView;
  kind: "quiz" | "essay";
  locale: string;
  /** What the kind adds right under the headline (which options of a partly right answer belong). */
  children?: ReactNode;
}) {
  const styles = useStyles();
  const { t } = useTranslation();
  const waiting = verdict.status === "pending";
  const partly = kind === "quiz" && isPartlyRight(verdict);
  const right = kind === "quiz" ? (verdict.correct ?? verdict.passed) : verdict.passed;
  const points =
    verdict.score !== null && verdict.maxScore !== null
      ? t("courses.verdict.points", {
          score: formatPoints(verdict.score, locale),
          max: formatPoints(verdict.maxScore, locale),
        })
      : null;
  return (
    <div className={styles.panel}>
      <div className={styles.head}>
        {waiting ? (
          <ClockRegular className={styles.wait} aria-hidden />
        ) : right === true ? (
          <CheckmarkCircleRegular className={styles.good} aria-hidden />
        ) : partly ? (
          <ErrorCircleRegular className={styles.bad} aria-hidden />
        ) : right === false ? (
          <DismissCircleRegular className={styles.bad} aria-hidden />
        ) : null}
        <Subtitle2 as="p">
          {waiting
            ? t("courses.verdict.waiting")
            : kind === "quiz"
              ? right === true
                ? t("courses.verdict.right")
                : partly
                  ? t("courses.verdict.partly")
                  : t("courses.verdict.wrong")
              : right === true
                ? t("courses.verdict.passed")
                : right === false
                  ? t("courses.verdict.notPassed")
                  : t("courses.verdict.graded")}
        </Subtitle2>
        {points !== null && <Badge appearance="tint">{points}</Badge>}
        {kind === "essay" && verdict.statusLabel !== "" && (
          <Badge appearance="outline">{verdict.statusLabel}</Badge>
        )}
      </div>
      {children}
      {verdict.feedback.trim() !== "" && <MarkdownView markdown={verdict.feedback} />}
      {verdict.criteria.length > 0 && (
        <ul className={styles.criteria} aria-label={t("courses.verdict.criteria")}>
          {verdict.criteria.map((criterion) => (
            <li key={`${criterion.label}-${criterion.levelLabel}`} className={styles.criterion}>
              <Body1>
                <strong>{criterion.label}</strong>
                {criterion.levelLabel !== "" && ` (${criterion.levelLabel})`}
              </Body1>
              {criterion.justification !== "" && (
                <Caption1 className={styles.muted} as="p">
                  {criterion.justification}
                </Caption1>
              )}
            </li>
          ))}
        </ul>
      )}
      {verdict.explanation.trim() !== "" && (
        <div>
          <Caption1 className={mergeClasses(styles.muted)}>
            {t("courses.verdict.explanation")}
          </Caption1>
          <MarkdownView markdown={verdict.explanation} />
        </div>
      )}
      {verdict.solution.length > 0 && (
        <div>
          <Caption1 className={styles.muted}>{t("courses.verdict.solution")}</Caption1>
          <ul className={styles.list}>
            {verdict.solution.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
      )}
      {verdict.attemptsLeft !== null && (
        <Caption1 className={styles.muted}>
          {verdict.attemptsLeft > 0
            ? t("courses.verdict.attemptsLeft", { count: verdict.attemptsLeft })
            : t("courses.verdict.attemptsUsed")}
        </Caption1>
      )}
    </div>
  );
}
