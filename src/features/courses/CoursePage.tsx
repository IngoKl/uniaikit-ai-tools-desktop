/**
 * One course: its title and summary, the person's progress, „Kurs beginnen“
 * or „Fortsetzen“ (`startCourse`), the outline with the steps that are open
 * now, the completion state and, where the course offers it, the results.
 * Which steps are open, what counts and whether the course is complete are
 * the platform's; the page shows `available`, `on_path` and `completion` as
 * sent.
 */
import {
  Badge,
  Body1,
  Button,
  Caption1,
  makeStyles,
  mergeClasses,
  ProgressBar,
  Spinner,
  Subtitle1,
  Subtitle2,
  Tab,
  TabList,
  tokens,
} from "@fluentui/react-components";
import {
  ArrowLeftRegular,
  CheckmarkCircleRegular,
  CircleRegular,
  PlayRegular,
} from "@fluentui/react-icons";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { CourseDeck, CourseOutlineStep, CourseView } from "@/api/types";
import { ErrorState } from "@/components/ErrorState";
import { MarkdownView } from "@/components/MarkdownView";
import { PageHeader } from "@/components/PageHeader";
import { useSurfaceStyles } from "@/components/Surface";
import { useFlashcardsEnabled } from "@/features/flashcards/flashcards";
import { OpenInBrowser } from "./BlockFrame";
import { LanguageChip } from "./CourseChips";
import { CourseLearners } from "./CourseLearners";
import { CourseLearningPathView } from "./CourseLearningPath";
import { CourseRestart } from "./CourseRestart";
import { formatShare } from "./courseBlocks";
import {
  courseLevel,
  isNothingToSwitch,
  learnersAvailable,
  learningPathAvailable,
  useCourse,
  useCourseResults,
  useStartCourse,
  useSwitchCourseVersion,
} from "./courses";
import { PeerNotice } from "./PeerNotice";
import { formatPoints } from "./VerdictPanel";

/** The views of a course: the course itself and the two the author may switch on. */
export type CourseViewName = "course" | "learners" | "path";

const useStyles = makeStyles({
  root: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalL },
  back: { alignSelf: "flex-start" },
  meta: { display: "flex", flexWrap: "wrap", alignItems: "center", gap: tokens.spacingHorizontalS },
  muted: { color: tokens.colorNeutralForeground3 },
  panel: { gap: tokens.spacingVerticalS },
  actions: { display: "flex", flexWrap: "wrap", gap: tokens.spacingHorizontalS },
  outline: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalL },
  lesson: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalXS },
  lessonHead: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
  },
  steps: { listStyleType: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column" },
  step: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
    minHeight: "32px",
  },
  stepIcon: { color: tokens.colorNeutralForeground3, flexShrink: 0 },
  stepDone: { color: tokens.colorPaletteGreenForeground1, flexShrink: 0 },
  stepText: { overflowWrap: "anywhere", paddingInlineStart: tokens.spacingHorizontalM },
  stepOff: { color: tokens.colorNeutralForeground3 },
  note: { color: tokens.colorNeutralForeground3 },
  stateNote: {
    color: tokens.colorNeutralForeground3,
    marginInlineStart: tokens.spacingHorizontalXS,
  },
  list: { margin: 0, paddingInlineStart: tokens.spacingHorizontalXL },
  rows: {
    listStyleType: "none",
    margin: 0,
    padding: 0,
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalM,
  },
  row: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalXXS },
  deck: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: tokens.spacingHorizontalM,
  },
});

/** The step to go on at: the platform names it; `end` or nothing means there is none. */
function resumeTarget(course: CourseView): string | null {
  const step = course.resume_step;
  return step === null || step === "" || step === "end" ? null : step;
}

export function CoursePage({
  courseId,
  view = "course",
}: {
  courseId: string;
  view?: CourseViewName | undefined;
}) {
  const styles = useStyles();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const course = useCourse(courseId);
  const start = useStartCourse(courseId);

  const toList = () => void navigate({ to: "/kurse" });
  const toStep = (stepId: string) =>
    void navigate({ to: "/kurse/$courseId/$stepId", params: { courseId, stepId } });

  if (course.isPending) return <Spinner label={t("courses.courseLoading")} />;
  if (course.data === undefined) {
    return (
      <div className={styles.root}>
        <Button
          className={styles.back}
          appearance="subtle"
          icon={<ArrowLeftRegular />}
          onClick={toList}
        >
          {t("courses.backToList")}
        </Button>
        <ErrorState error={course.error} onRetry={() => void course.refetch()} />
      </div>
    );
  }
  const data = course.data;
  const completed = data.enrollment?.status === "completed" || data.completion?.complete === true;
  const target = resumeTarget(data);
  const showView = (next: CourseViewName) =>
    void navigate({
      to: "/kurse/$courseId",
      params: { courseId },
      search: next === "course" ? {} : { ansicht: next === "learners" ? "lernende" : "lernweg" },
    });
  const hasLearners = learnersAvailable(data);
  const hasPath = learningPathAvailable(data);
  // A view that is not open to the person (or was switched off) falls back to the course.
  const active: CourseViewName =
    view === "learners" && hasLearners
      ? "learners"
      : view === "path" && hasPath
        ? "path"
        : "course";
  const begin = (retake: boolean) =>
    start.mutate(retake, {
      onSuccess: (started) => {
        const next = resumeTarget(started);
        if (next !== null) toStep(next);
      },
    });

  const level = courseLevel(data.level, t);
  const enrollment = data.enrollment;
  return (
    <div className={styles.root}>
      <Button
        className={styles.back}
        appearance="subtle"
        icon={<ArrowLeftRegular />}
        onClick={toList}
      >
        {t("courses.backToList")}
      </Button>
      <PageHeader
        title={data.title}
        lead={data.summary.trim() !== "" ? data.summary : undefined}
        actions={
          <span className={styles.actions}>
            {!data.started ? (
              <Button
                appearance="primary"
                icon={<PlayRegular />}
                disabledFocusable={start.isPending}
                onClick={() => begin(false)}
              >
                {start.isPending ? t("courses.starting") : t("courses.begin")}
              </Button>
            ) : completed ? (
              target !== null && (
                <Button appearance="primary" onClick={() => toStep(target)}>
                  {t("courses.review")}
                </Button>
              )
            ) : target !== null ? (
              <Button
                appearance="primary"
                icon={<PlayRegular />}
                disabledFocusable={start.isPending}
                onClick={() => begin(false)}
              >
                {start.isPending ? t("courses.starting") : t("courses.resume")}
              </Button>
            ) : null}
          </span>
        }
      />
      {start.isError && <ErrorState error={start.error} />}
      <div className={styles.meta}>
        {level !== null && (
          <Badge appearance="tint" color="informative">
            {level}
          </Badge>
        )}
        <LanguageChip code={data.language} />
        {data.version !== null && (
          <Caption1 className={styles.muted}>
            {t("courses.version.yours", { version: data.version })}
          </Caption1>
        )}
        {data.duration_minutes !== null && (
          <Caption1 className={styles.muted}>
            {t("courses.duration", { minutes: data.duration_minutes })}
          </Caption1>
        )}
        <OpenInBrowser url={data.web_url} label={t("courses.openWeb")} />
      </div>
      {/* Opening „Lernende“ tells the person already (the platform marks the notice seen). */}
      {data.learners_notice_due === true && active !== "learners" && (
        <PeerNotice courseId={courseId} />
      )}
      {(hasLearners || hasPath) && (
        <TabList
          selectedValue={active}
          onTabSelect={(_, tab) =>
            showView(tab.value === "learners" || tab.value === "path" ? tab.value : "course")
          }
          aria-label={t("courses.views.label", { title: data.title })}
        >
          <Tab
            value="course"
            id="course-tab-course"
            {...(active === "course" && { "aria-controls": "course-panel" })}
          >
            {t("courses.views.course")}
          </Tab>
          {hasLearners && (
            <Tab
              value="learners"
              id="course-tab-learners"
              {...(active === "learners" && { "aria-controls": "course-panel" })}
            >
              {t("courses.views.learners")}
            </Tab>
          )}
          {hasPath && (
            <Tab
              value="path"
              id="course-tab-path"
              {...(active === "path" && { "aria-controls": "course-panel" })}
            >
              {t("courses.views.path")}
            </Tab>
          )}
        </TabList>
      )}
      <div
        id="course-panel"
        className={styles.root}
        {...(hasLearners || hasPath
          ? { role: "tabpanel", "aria-labelledby": `course-tab-${active}` }
          : {})}
      >
        {active === "learners" ? (
          <CourseLearners courseId={courseId} title={data.title} />
        ) : active === "path" ? (
          <CourseLearningPathView courseId={courseId} resumeStep={target} onOpenStep={toStep} />
        ) : (
          <>
            {enrollment !== null && !completed && enrollment.steps_total > 0 && (
              <div>
                <ProgressBar
                  value={Math.min(enrollment.steps_seen, enrollment.steps_total)}
                  max={enrollment.steps_total}
                  aria-label={t("courses.progressOf", {
                    seen: enrollment.steps_seen,
                    total: enrollment.steps_total,
                  })}
                />
                <Caption1 className={styles.muted}>
                  {t("courses.progressOf", {
                    seen: enrollment.steps_seen,
                    total: enrollment.steps_total,
                  })}
                </Caption1>
              </div>
            )}
            <NewVersion course={data} />
            {data.reviewing && (
              <Body1 role="status" className={styles.note}>
                {t("courses.reviewing")}
              </Body1>
            )}
            <Completion course={data} completed={completed} />
            <Outline course={data} onOpen={toStep} />
            <Decks decks={data.decks} />
            {data.results_page && <Results courseId={courseId} />}
            <CourseRestart course={data} onBegin={() => begin(true)} beginning={start.isPending} />
          </>
        )}
      </div>
    </div>
  );
}

function Completion({ course, completed }: { course: CourseView; completed: boolean }) {
  const styles = useStyles();
  const surface = useSurfaceStyles();
  const { t, i18n } = useTranslation();
  const completion = course.completion;
  if (completion === null || (!completed && !completion.finished)) return null;
  const reasons = [
    completion.missing_assessments > 0
      ? t("courses.completion.missing", { count: completion.missing_assessments })
      : null,
    completion.pending_assessments > 0
      ? t("courses.completion.pending", { count: completion.pending_assessments })
      : null,
    completion.unmet_goals > 0
      ? t("courses.completion.goals", { count: completion.unmet_goals })
      : null,
    completion.unseen_steps > 0
      ? t("courses.completion.unseen", { count: completion.unseen_steps })
      : null,
    completion.summative_share !== null && !completion.summative_met
      ? t("courses.completion.summativeNotMet")
      : null,
  ].filter((reason) => reason !== null);
  return (
    <section
      className={mergeClasses(surface.surface, surface.compact, styles.panel)}
      aria-labelledby="course-completion"
    >
      <Subtitle1 as="h2" id="course-completion">
        {completion.complete ? t("courses.completion.done") : t("courses.completion.finished")}
      </Subtitle1>
      <div role="status">
        {completion.share !== null && (
          <Body1>
            {t("courses.completion.share", { share: formatShare(completion.share, i18n.language) })}
          </Body1>
        )}
        {completion.summative_share !== null && (
          <Body1>
            {t("courses.completion.summative", {
              share: formatShare(completion.summative_share, i18n.language),
            })}
          </Body1>
        )}
      </div>
      {!completion.complete && reasons.length > 0 && (
        <>
          <Caption1 className={styles.muted}>{t("courses.completion.open")}</Caption1>
          <ul className={styles.list}>
            {reasons.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
        </>
      )}
      {(course.certificate_url !== null || course.badge_url !== null) && (
        <div className={styles.actions}>
          {course.certificate_url !== null && (
            <OpenInBrowser
              url={course.certificate_url}
              label={t("courses.completion.certificate")}
            />
          )}
          {course.badge_url !== null && (
            <OpenInBrowser url={course.badge_url} label={t("courses.completion.badge")} />
          )}
        </div>
      )}
    </section>
  );
}

function StepRow({
  step,
  started,
  onOpen,
}: {
  step: CourseOutlineStep;
  started: boolean;
  onOpen: (stepId: string) => void;
}) {
  const styles = useStyles();
  const { t } = useTranslation();
  // Before the start every step waits alike; one note under „Inhalt“ says so.
  const state = !started
    ? null
    : step.current
      ? t("courses.step.current")
      : step.seen
        ? t("courses.step.seen")
        : !step.available
          ? !step.on_path
            ? t("courses.step.offPath")
            : t("courses.step.locked")
          : null;
  return (
    <li className={styles.step}>
      {step.seen ? (
        <CheckmarkCircleRegular className={styles.stepDone} aria-hidden />
      ) : (
        <CircleRegular className={styles.stepIcon} aria-hidden />
      )}
      {step.available ? (
        <Button
          appearance="transparent"
          aria-current={step.current ? "step" : undefined}
          onClick={() => onOpen(step.id)}
        >
          {step.title}
          {state !== null && <span className={styles.stateNote}>{`(${state})`}</span>}
        </Button>
      ) : (
        <Body1 className={mergeClasses(styles.stepText, styles.stepOff)}>
          {step.title}
          {state !== null && ` (${state})`}
        </Body1>
      )}
    </li>
  );
}

function Outline({ course, onOpen }: { course: CourseView; onOpen: (stepId: string) => void }) {
  const styles = useStyles();
  const { t } = useTranslation();
  if (course.lessons.length === 0) return null;
  return (
    <section className={styles.outline} aria-labelledby="course-outline">
      <Subtitle1 as="h2" id="course-outline">
        {t("courses.outline")}
      </Subtitle1>
      {!course.started && (
        <Caption1 className={styles.muted}>{t("courses.outlineLocked")}</Caption1>
      )}
      {course.lessons.map((lesson) => (
        <div key={lesson.id} className={styles.lesson}>
          <span className={styles.lessonHead}>
            <Subtitle2 as="h3">{lesson.title}</Subtitle2>
            {lesson.summative && (
              <Badge appearance="outline" color="informative">
                {t("courses.summative")}
              </Badge>
            )}
          </span>
          <ol className={styles.steps} aria-label={lesson.title}>
            {lesson.steps.map((step) => (
              <StepRow key={step.id} step={step} started={course.started} onOpen={onOpen} />
            ))}
          </ol>
        </div>
      ))}
    </section>
  );
}

/**
 * The flashcard decks the course hands out (`CourseView.decks`, with the
 * titles the platform names), studied in the flashcards view. Where
 * flashcards are off on the platform there is nothing to open.
 */
function Decks({ decks }: { decks: CourseDeck[] }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const enabled = useFlashcardsEnabled();
  if (!enabled || decks.length === 0) return null;
  return (
    <section className={styles.outline} aria-labelledby="course-decks">
      <Subtitle1 as="h2" id="course-decks">
        {t("courses.flashcards.title")}
      </Subtitle1>
      <ul className={styles.rows} aria-label={t("courses.flashcards.title")}>
        {decks.map((deck) => (
          <li key={deck.id} className={styles.deck}>
            <Body1>{deck.title}</Body1>
            <Button
              appearance="secondary"
              aria-label={t("courses.flashcards.openDeck", { title: deck.title })}
              onClick={() => void navigate({ to: "/karteikarten", search: { deck: deck.id } })}
            >
              {t("courses.flashcards.open")}
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * A newer version of the course. With `switch` the run in progress can move
 * there and the platform says what carries over; a completed run has none
 * (`switch` is null) and takes the newer version by starting again, which the
 * page's „Kurs wiederholen“ does. Nothing to move any more (`409`) is said
 * plainly after the page read the course again.
 */
function NewVersion({ course }: { course: CourseView }) {
  const styles = useStyles();
  const surface = useSurfaceStyles();
  const { t } = useTranslation();
  const change = useSwitchCourseVersion(course.id);
  const { newer_version: newer, switch: move } = course;
  const nothing = isNothingToSwitch(change.error);
  if (change.isSuccess && course.switch === null) {
    return (
      <Body1 role="status" className={styles.note}>
        {t("courses.version.switched", { version: course.version })}
      </Body1>
    );
  }
  if (nothing) {
    return (
      <Body1 role="status" className={styles.note}>
        {t("courses.version.nothingToSwitch")}
      </Body1>
    );
  }
  if (move !== null) {
    return (
      <section
        className={mergeClasses(surface.surface, surface.compact, styles.panel)}
        aria-labelledby="course-version-new"
      >
        <Subtitle2 as="h2" id="course-version-new">
          {t("courses.version.newTitle", { version: move.version })}
        </Subtitle2>
        <Caption1 className={styles.muted}>{t("courses.version.keptIntro")}</Caption1>
        <ul className={styles.list}>
          <li>{t("courses.version.stepsKept", { count: move.steps_kept })}</li>
          <li>{t("courses.version.answersKept", { count: move.answers_kept })}</li>
          <li>{t("courses.version.answersOpen", { count: move.answers_open })}</li>
        </ul>
        <span>
          <Button
            appearance="primary"
            disabledFocusable={change.isPending}
            onClick={() => change.mutate()}
          >
            {change.isPending
              ? t("courses.version.switching")
              : t("courses.version.switch", { version: move.version })}
          </Button>
        </span>
        {change.isError && <ErrorState error={change.error} />}
      </section>
    );
  }
  if (newer === null) return null;
  return (
    <Body1 role="status" className={styles.note}>
      {course.may_retake
        ? t("courses.version.newerRetake", { version: newer })
        : t("courses.version.newer", { version: newer })}
    </Body1>
  );
}

/** The results page of the course, read on request. */
function Results({ courseId }: { courseId: string }) {
  const styles = useStyles();
  const surface = useSurfaceStyles();
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  const results = useCourseResults(courseId, open);
  const rows =
    results.data === undefined ? [] : [...results.data.results, ...results.data.summative];
  return (
    <section
      aria-labelledby="course-results"
      className={mergeClasses(surface.surface, surface.compact, styles.panel)}
    >
      <Subtitle2 as="h2" id="course-results">
        {t("courses.results.title")}
      </Subtitle2>
      {!open ? (
        <span>
          <Button appearance="secondary" onClick={() => setOpen(true)}>
            {t("courses.results.show")}
          </Button>
        </span>
      ) : results.isPending ? (
        <Spinner size="tiny" label={t("courses.results.loading")} />
      ) : results.data === undefined ? (
        <ErrorState error={results.error} onRetry={() => void results.refetch()} />
      ) : rows.length === 0 ? (
        <Body1 className={styles.muted}>{t("courses.results.none")}</Body1>
      ) : (
        <ul className={styles.rows} aria-label={t("courses.results.title")}>
          {rows.map((row) => {
            const points =
              row.score !== null && row.max_score !== null
                ? t("courses.verdict.points", {
                    score: formatPoints(row.score, i18n.language),
                    max: formatPoints(row.max_score, i18n.language),
                  })
                : null;
            return (
              <li key={`${row.step_id}/${row.block_id}`} className={styles.row}>
                <Body1>
                  <strong>{row.step_title}</strong>
                  {row.kind_label !== "" && ` · ${row.kind_label}`}
                </Body1>
                <Caption1 className={styles.muted}>
                  {[
                    points,
                    !row.answered ? t("courses.results.open") : null,
                    row.status_label !== "" ? row.status_label : null,
                    row.graded_by_label !== null && row.graded_by_label !== ""
                      ? t("courses.results.gradedBy", { who: row.graded_by_label })
                      : null,
                    row.answered && !row.counts ? t("courses.results.notCounted") : null,
                  ]
                    .filter((part) => part !== null)
                    .join(" · ")}
                </Caption1>
                {row.feedback.trim() !== "" && <MarkdownView markdown={row.feedback} />}
                {row.review_note.trim() !== "" && (
                  <Caption1 className={styles.muted}>
                    {t("courses.results.note", { note: row.review_note })}
                  </Caption1>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
