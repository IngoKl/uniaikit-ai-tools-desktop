/**
 * The side panel of the Lernbegleitung's chat, from `getLearningOverview`
 * (what the web page's panel fragments render): „Jetzt dran“, the
 * Lerneinheit's timer (the server's minute choices), the check-ins the
 * learner may start, the open projects and „Demnächst“ from the study
 * calendars. Every text comes from the server and is shown as plain text.
 */
import {
  Badge,
  Body1,
  Button,
  Caption1,
  makeStyles,
  Spinner,
  tokens,
} from "@fluentui/react-components";
import { OpenRegular } from "@fluentui/react-icons";
import type { UseQueryResult } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type {
  LearningAssistantState,
  LearningOverview,
  LearningProject,
  PlannedStudySession,
} from "@/api/types";
import { useServices } from "@/app/services";
import { ErrorState } from "@/components/ErrorState";
import { Surface } from "@/components/Surface";
import type { StartTimer } from "@/platform/bridge";
import { type LearningTimerControls, type SessionLogEntry, TimerCard } from "./timer";

const useStyles = makeStyles({
  panel: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalL, minWidth: 0 },
  title: { margin: 0, fontSize: tokens.fontSizeBase400, fontWeight: tokens.fontWeightSemibold },
  list: {
    listStyle: "none",
    margin: 0,
    padding: 0,
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalS,
  },
  item: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalXXS },
  row: { display: "flex", alignItems: "center", flexWrap: "wrap", gap: tokens.spacingHorizontalS },
  actions: { display: "flex", flexWrap: "wrap", gap: tokens.spacingHorizontalS },
  muted: { color: tokens.colorNeutralForeground3 },
});

function useTime() {
  const { i18n } = useTranslation();
  return (iso: string) => {
    const date = new Date(iso);
    return Number.isNaN(date.getTime())
      ? iso
      : new Intl.DateTimeFormat(i18n.language, { timeStyle: "short" }).format(date);
  };
}

function useDay() {
  const { i18n } = useTranslation();
  return (isoDate: string) => {
    const date = new Date(`${isoDate}T12:00:00`);
    return Number.isNaN(date.getTime())
      ? isoDate
      : new Intl.DateTimeFormat(i18n.language, {
          weekday: "short",
          day: "numeric",
          month: "short",
        }).format(date);
  };
}

/** A small card of the panel: a heading, not a landmark of its own. */
function Section({ title, children }: { title: string; children: ReactNode }) {
  const styles = useStyles();
  return (
    <Surface as="div" compact>
      <h2 className={styles.title}>{title}</h2>
      {children}
    </Surface>
  );
}

function SessionLine({ session }: { session: PlannedStudySession }) {
  const { t } = useTranslation();
  const time = useTime();
  return (
    <Body1>
      {t("learning.panel.sessionLine", {
        label: session.label || t("learning.panel.sessionUnnamed"),
        start: time(session.starts_at),
        end: time(session.ends_at),
        minutes: session.minutes,
      })}
    </Body1>
  );
}

function ProjectLine({ project }: { project: LearningProject }) {
  const styles = useStyles();
  const { t } = useTranslation();
  return (
    <div className={styles.item}>
      <div className={styles.row}>
        <Body1>{project.title}</Body1>
        {project.deadline_label !== "" && (
          <Badge
            appearance="tint"
            color={project.deadline_soon ? "danger" : "informative"}
            size="small"
          >
            {project.deadline_label}
          </Badge>
        )}
      </div>
      {project.milestones.total > 0 && (
        <Caption1 className={styles.muted}>
          {t("learning.panel.milestones", {
            done: project.milestones.done,
            total: project.milestones.total,
          })}
        </Caption1>
      )}
      {project.next_step !== "" && (
        <Caption1 className={styles.muted}>
          {t("learning.panel.nextStep", { step: project.next_step })}
        </Caption1>
      )}
    </div>
  );
}

function plannedRequest(session: PlannedStudySession): StartTimer {
  return {
    label: session.label,
    minutes: session.minutes,
    ...(session.project !== "" && { project: session.project }),
  };
}

function NowCard({
  overview,
  busy,
  onCheckin,
  onStartPlanned,
}: {
  overview: LearningOverview;
  busy: boolean;
  onCheckin: () => void;
  onStartPlanned: (request: StartTimer) => void;
}) {
  const styles = useStyles();
  const { t } = useTranslation();
  const { bridge } = useServices();
  const now = overview.now;
  if (now === null) return null;
  let body: ReactNode = null;
  switch (now.kind) {
    case "checkin":
      body = (
        <>
          <Body1>{t("learning.checkins.due")}</Body1>
          <div className={styles.actions}>
            <Button appearance="primary" disabledFocusable={busy} onClick={onCheckin}>
              {t("learning.checkins.startDue")}
            </Button>
          </div>
        </>
      );
      break;
    case "session_now":
    case "session_today":
      if (now.session !== undefined) {
        const session = now.session;
        body = (
          <>
            <Caption1 className={styles.muted}>
              {now.kind === "session_now"
                ? t("learning.panel.sessionNow")
                : t("learning.panel.sessionToday")}
            </Caption1>
            <SessionLine session={session} />
            <div className={styles.actions}>
              <Button
                appearance="primary"
                // While a turn runs the opener could not follow the clock: wait.
                disabledFocusable={busy}
                // Apart from the timer card's „Lerneinheit starten“.
                aria-label={t("learning.panel.startPlanned", {
                  label: session.label || t("learning.panel.sessionUnnamed"),
                })}
                onClick={() => onStartPlanned(plannedRequest(session))}
              >
                {t("learningTimer.start")}
              </Button>
            </div>
          </>
        );
      }
      break;
    case "deadline":
      if (now.project !== undefined) body = <ProjectLine project={now.project} />;
      break;
    case "onboarding":
      if (now.url !== undefined) {
        const url = now.url;
        body = (
          <>
            <Body1>{t("learning.panel.onboarding")}</Body1>
            <div className={styles.actions}>
              <Button icon={<OpenRegular />} onClick={() => void bridge.openExternal(url)}>
                {t("learning.panel.onboardingOpen")}
              </Button>
            </div>
          </>
        );
      }
      break;
    // An unknown kind (open set) shows nothing.
  }
  if (body === null) return null;
  return <Section title={t("learning.panel.now")}>{body}</Section>;
}

function CheckinsCard({
  state,
  overview,
  busy,
  onCheckin,
}: {
  state: LearningAssistantState;
  overview: LearningOverview;
  busy: boolean;
  onCheckin: (kind?: string) => void;
}) {
  const styles = useStyles();
  const { t } = useTranslation();
  const day = useDay();
  const { checkins } = overview;
  // No check-in button while the platform's check-ins are off.
  if (state.site.checkins === false) return null;
  const kindLabel = (kind: string) =>
    kind === "learning"
      ? t("learning.checkins.startLearning")
      : kind === "wellbeing"
        ? t("learning.checkins.startWellbeing")
        : t("learning.checkins.startKind", { kind });
  return (
    <Section title={t("learning.checkins.title")}>
      {checkins.next_date !== null && (
        <Caption1 className={styles.muted}>
          {t("learning.checkins.next", { date: day(checkins.next_date) })}
        </Caption1>
      )}
      {!checkins.can_start && <Body1>{t("learning.checkins.off")}</Body1>}
      <div className={styles.actions}>
        {checkins.due && (
          <Button appearance="primary" disabledFocusable={busy} onClick={() => onCheckin()}>
            {t("learning.checkins.startDue")}
          </Button>
        )}
        {checkins.can_start &&
          checkins.kinds.map((kind) => (
            <Button key={kind} disabledFocusable={busy} onClick={() => onCheckin(kind)}>
              {kindLabel(kind)}
            </Button>
          ))}
      </div>
    </Section>
  );
}

function UpcomingCard({ overview }: { overview: LearningOverview }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const day = useDay();
  const upcoming = overview.upcoming;
  if (upcoming === null) return null;
  return (
    <Section title={t("learning.panel.upcoming")}>
      {upcoming.events.length === 0 ? (
        <Body1 className={styles.muted}>{t("learning.panel.upcomingNone")}</Body1>
      ) : (
        <ul className={styles.list}>
          {upcoming.events.map((event) => (
            <li key={`${event.date}-${event.time}-${event.title}`} className={styles.item}>
              <div className={styles.row}>
                <Body1>{event.title}</Body1>
                {event.exam === true && (
                  <Badge appearance="tint" color="danger" size="small">
                    {t("learning.panel.exam")}
                  </Badge>
                )}
              </div>
              <Caption1 className={styles.muted}>
                {[event.day || day(event.date), event.time, event.location]
                  .filter((part) => part !== undefined && part !== "")
                  .join(" · ")}
              </Caption1>
            </li>
          ))}
        </ul>
      )}
      {upcoming.more && (
        <Caption1 className={styles.muted}>{t("learning.panel.upcomingMore")}</Caption1>
      )}
      {(upcoming.failed.length > 0 || upcoming.throttled) && (
        <Caption1 className={styles.muted}>{t("learning.panel.upcomingFailed")}</Caption1>
      )}
    </Section>
  );
}

export interface LearningPanelProps {
  state: LearningAssistantState;
  overview: UseQueryResult<LearningOverview>;
  thread: string;
  controls: LearningTimerControls;
  /** A turn runs or the assistant is inactive: buttons that send wait. */
  busy: boolean;
  onCheckin: (kind?: string) => void;
  onStartPlanned: (request: StartTimer) => void;
  onTimerStarted: (request: StartTimer) => void;
  onLog: (entry: SessionLogEntry) => Promise<void>;
  onOpenThread: (slug: string) => void;
}

export function LearningPanel({
  state,
  overview,
  thread,
  controls,
  busy,
  onCheckin,
  onStartPlanned,
  onTimerStarted,
  onLog,
  onOpenThread,
}: LearningPanelProps) {
  const styles = useStyles();
  const { t } = useTranslation();
  const data = overview.data;
  const threads = new Set(state.threads.map((item) => item.slug));
  return (
    <aside className={styles.panel} aria-label={t("learning.panel.label")}>
      {data !== undefined && (
        <NowCard
          overview={data}
          busy={busy}
          onCheckin={() => onCheckin()}
          onStartPlanned={onStartPlanned}
        />
      )}
      <TimerCard
        controls={controls}
        minuteChoices={state.timer_minute_choices}
        {...(thread !== "" && { project: thread })}
        onLog={onLog}
        onStarted={onTimerStarted}
      />
      {overview.isPending && <Spinner size="small" label={t("learning.panel.loading")} />}
      {overview.isError && (
        <ErrorState error={overview.error} onRetry={() => void overview.refetch()} />
      )}
      {data !== undefined && (
        <>
          <CheckinsCard state={state} overview={data} busy={busy} onCheckin={onCheckin} />
          {data.projects.length > 0 && (
            <Section title={t("learning.panel.projects")}>
              <ul className={styles.list}>
                {data.projects.map((project) => (
                  <li key={project.slug} className={styles.item}>
                    <ProjectLine project={project} />
                    {threads.has(project.slug) && project.slug !== thread && (
                      <div>
                        <Button
                          size="small"
                          aria-label={t("learning.panel.openThreadFor", { title: project.title })}
                          onClick={() => onOpenThread(project.slug)}
                        >
                          {t("learning.panel.openThread")}
                        </Button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </Section>
          )}
          <UpcomingCard overview={data} />
        </>
      )}
    </aside>
  );
}
