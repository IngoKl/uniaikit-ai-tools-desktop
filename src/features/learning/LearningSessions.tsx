/**
 * „Lerneinheiten“: the logged sessions, newest first, with this week's and
 * the last 30 days' totals (`listStudySessions`). Labels, projects and key
 * points are the learner's own text, shown as plain text.
 */
import { Body1, Caption1, makeStyles, Spinner, tokens } from "@fluentui/react-components";
import { useTranslation } from "react-i18next";
import type { StudySession, StudySessions } from "@/api/types";

type StudyTotals = StudySessions["totals"]["week"];

import { ErrorState } from "@/components/ErrorState";
import { Surface } from "@/components/Surface";
import { visuallyHidden } from "@/components/visuallyHidden";
import { useStudySessions } from "./learning";

const useStyles = makeStyles({
  srOnly: visuallyHidden,
  root: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalL },
  totals: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 200px), 1fr))",
    gap: tokens.spacingHorizontalL,
    margin: 0,
  },
  total: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalXXS, margin: 0 },
  figure: {
    margin: 0,
    fontSize: tokens.fontSizeHero700,
    lineHeight: tokens.lineHeightHero700,
    fontWeight: tokens.fontWeightSemibold,
    fontVariantNumeric: "tabular-nums",
  },
  title: { margin: 0, fontSize: tokens.fontSizeBase400, fontWeight: tokens.fontWeightSemibold },
  list: {
    listStyle: "none",
    margin: 0,
    padding: 0,
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalM,
  },
  session: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalXS,
    paddingBottom: tokens.spacingVerticalM,
    borderBottom: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
  },
  muted: { color: tokens.colorNeutralForeground3 },
  points: { margin: 0, paddingLeft: tokens.spacingHorizontalXL },
});

function Total({ label, totals }: { label: string; totals: StudyTotals }) {
  const styles = useStyles();
  const { t } = useTranslation();
  return (
    <div className={styles.total}>
      <dt>
        <Caption1 className={styles.muted}>{label}</Caption1>
      </dt>
      <dd className={styles.figure}>{t("learning.sessions.minutes", { count: totals.minutes })}</dd>
      <dd className={styles.total}>
        <Caption1 className={styles.muted}>
          {t("learning.sessions.count", { count: totals.count })}
        </Caption1>
      </dd>
    </div>
  );
}

function SessionItem({ session }: { session: StudySession }) {
  const styles = useStyles();
  const { t, i18n } = useTranslation();
  const start = new Date(session.started_at);
  const end = new Date(session.ended_at);
  const when = Number.isNaN(start.getTime())
    ? session.date
    : `${new Intl.DateTimeFormat(i18n.language, { dateStyle: "medium" }).format(start)}, ${new Intl.DateTimeFormat(i18n.language, { timeStyle: "short" }).format(start)}${Number.isNaN(end.getTime()) ? "" : `–${new Intl.DateTimeFormat(i18n.language, { timeStyle: "short" }).format(end)}`}`;
  return (
    <li className={styles.session}>
      <Body1>
        <strong>{session.label || t("learning.sessions.unnamed")}</strong>
        {" · "}
        {t("learning.sessions.minutes", { count: session.minutes })}
      </Body1>
      <Caption1 className={styles.muted}>
        {session.project === "" ? when : `${when} · ${session.project}`}
      </Caption1>
      {session.points.length > 0 && (
        <ul className={styles.points} aria-label={t("learning.sessions.points")}>
          {session.points.map((point) => (
            <li key={point}>
              <Body1>{point}</Body1>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

export function LearningSessions() {
  const styles = useStyles();
  const { t } = useTranslation();
  const sessions = useStudySessions();
  if (sessions.isPending) return <Spinner label={t("app.loading")} />;
  if (sessions.data === undefined) {
    return <ErrorState error={sessions.error} onRetry={() => void sessions.refetch()} />;
  }
  const { totals } = sessions.data;
  return (
    <div className={styles.root}>
      <Surface as="div" compact>
        <h2 className={styles.srOnly}>{t("learning.sessions.totals")}</h2>
        <dl className={styles.totals}>
          <Total label={t("learning.sessions.week")} totals={totals.week} />
          <Total label={t("learning.sessions.recent")} totals={totals.recent} />
        </dl>
      </Surface>
      <Surface as="div" compact>
        <h2 className={styles.title}>{t("learning.sessions.title")}</h2>
        {sessions.data.sessions.length === 0 ? (
          <Body1 className={styles.muted}>{t("learning.sessions.empty")}</Body1>
        ) : (
          <ul className={styles.list}>
            {sessions.data.sessions.map((session) => (
              <SessionItem key={`${session.started_at}-${session.label}`} session={session} />
            ))}
          </ul>
        )}
      </Surface>
    </div>
  );
}
