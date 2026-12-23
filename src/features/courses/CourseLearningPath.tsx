/**
 * „Mein Lernweg“: the person's own steps in the course's order with what
 * became of each, and their assessments with points, whether they passed, the
 * checks used and whether a result waits for Lehrende. Only the numbers and
 * the state; feedback and the rubric stay with the results. Everything is
 * read from the person's own run on the platform.
 */
import {
  Badge,
  Body1,
  Button,
  Caption1,
  makeStyles,
  mergeClasses,
  Spinner,
  Subtitle1,
  Subtitle2,
  Table,
  TableBody,
  TableCell,
  TableCellLayout,
  TableHeader,
  TableHeaderCell,
  TableRow,
  tokens,
} from "@fluentui/react-components";
import { CheckmarkCircleRegular, CircleRegular, PlayRegular } from "@fluentui/react-icons";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import type { CourseLearningPath, CoursePathLine, CoursePathStep } from "@/api/types";
import { EmptyState } from "@/components/EmptyState";
import { ErrorState } from "@/components/ErrorState";
import { useSurfaceStyles } from "@/components/Surface";
import { formatShare } from "./courseBlocks";
import { useCourseLearningPath } from "./courses";
import { formatPoints } from "./VerdictPanel";

const useStyles = makeStyles({
  root: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalL },
  panel: { gap: tokens.spacingVerticalS },
  muted: { color: tokens.colorNeutralForeground3 },
  facts: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
  },
  steps: {
    listStyleType: "none",
    margin: 0,
    padding: 0,
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalXS,
  },
  step: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
    minHeight: "36px",
  },
  stepTitle: { flexGrow: 1, minWidth: 0, overflowWrap: "anywhere" },
  stepButton: {
    flexGrow: 1,
    justifyContent: "flex-start",
    textAlign: "start",
    minWidth: 0,
    paddingInline: 0,
  },
  stepIcon: { color: tokens.colorNeutralForeground3, flexShrink: 0 },
  stepDone: { color: tokens.colorPaletteGreenForeground1, flexShrink: 0 },
  lesson: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalXS },
  title: { overflowWrap: "anywhere" },
});

/** The word for a step's `state` (an open set: an unknown one shows nothing). */
export function stepStateLabel(state: string, t: TFunction): string | null {
  switch (state) {
    case "done":
      return t("courses.path.state.done");
    case "current":
      return t("courses.path.state.current");
    case "open":
      return t("courses.path.state.open");
    case "skipped":
      return t("courses.path.state.skipped");
    default:
      return null;
  }
}

function PathStepRow({ step, onOpen }: { step: CoursePathStep; onOpen: (stepId: string) => void }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const label = stepStateLabel(step.state, t);
  return (
    <li className={styles.step} aria-current={step.state === "current" ? "step" : undefined}>
      {step.state === "done" ? (
        <CheckmarkCircleRegular className={styles.stepDone} aria-hidden />
      ) : (
        <CircleRegular className={styles.stepIcon} aria-hidden />
      )}
      {step.readable ? (
        <Button
          appearance="transparent"
          className={styles.stepButton}
          aria-label={
            step.state === "current"
              ? t("courses.path.continueStep", { title: step.title })
              : t("courses.path.viewStep", { title: step.title })
          }
          onClick={() => onOpen(step.id)}
        >
          {step.title}
        </Button>
      ) : (
        <Body1 className={styles.stepTitle}>{step.title}</Body1>
      )}
      {label !== null && (
        <Badge
          appearance={step.state === "done" || step.state === "current" ? "tint" : "outline"}
          color={
            step.state === "done" ? "success" : step.state === "current" ? "brand" : "informative"
          }
        >
          {label}
        </Badge>
      )}
    </li>
  );
}

/** What stands in the „Stand“ column: not worked on, waiting, passed, not passed, or the platform's word. */
function lineState(line: CoursePathLine, t: TFunction): string {
  if (!line.answered) return t("courses.path.notWorked");
  if (line.waiting) return t("courses.path.waiting");
  if (line.passed === true) return t("courses.path.passed");
  if (line.passed === false) return t("courses.path.notPassed");
  return line.status_label;
}

function attemptsLabel(line: CoursePathLine, t: TFunction): string {
  if (line.attempts_limit > 0) {
    return t("courses.path.attemptsOf", { used: line.attempts, limit: line.attempts_limit });
  }
  if (line.attempts > 0) return t("courses.path.attempts", { count: line.attempts });
  return t("courses.path.noAttempt");
}

function Assessments({ path, locale }: { path: CourseLearningPath; locale: string }) {
  const styles = useStyles();
  const surface = useSurfaceStyles();
  const { t } = useTranslation();
  if (path.groups.length === 0) {
    return (
      <EmptyState
        sketch="blank-page"
        title={t("courses.path.noTasksTitle")}
        text={t("courses.path.noTasksText")}
      />
    );
  }
  return (
    <>
      {path.groups.map((group) => (
        <section
          key={group.key}
          className={mergeClasses(surface.surface, surface.compact, styles.panel)}
          aria-labelledby={`course-path-${group.key}`}
        >
          <Subtitle1 as="h2" id={`course-path-${group.key}`} className={styles.title}>
            {group.title}
          </Subtitle1>
          <Table aria-labelledby={`course-path-${group.key}`} size="small">
            <TableHeader>
              <TableRow>
                <TableHeaderCell>{t("courses.path.task")}</TableHeaderCell>
                <TableHeaderCell>{t("courses.path.points")}</TableHeaderCell>
                <TableHeaderCell>{t("courses.path.stand")}</TableHeaderCell>
                <TableHeaderCell>{t("courses.path.attemptsHead")}</TableHeaderCell>
              </TableRow>
            </TableHeader>
            <TableBody>
              {group.lines.map((line) => (
                <TableRow key={line.block_id}>
                  <TableCell>
                    <TableCellLayout
                      description={
                        line.task.trim() !== "" ? (
                          <span className={styles.title}>{line.task}</span>
                        ) : null
                      }
                    >
                      <span className={styles.title}>
                        {line.step_title !== "" ? line.step_title : line.kind_label}
                      </span>
                    </TableCellLayout>
                  </TableCell>
                  <TableCell>
                    <TableCellLayout
                      description={
                        line.answered && line.score !== null && !line.counts
                          ? t("courses.results.notCounted")
                          : null
                      }
                    >
                      {line.answered && line.score !== null && line.max_score !== null
                        ? t("courses.path.pointsOf", {
                            score: formatPoints(line.score, locale),
                            max: formatPoints(line.max_score, locale),
                          })
                        : "–"}
                    </TableCellLayout>
                  </TableCell>
                  <TableCell>
                    <TableCellLayout>{lineState(line, t)}</TableCellLayout>
                  </TableCell>
                  <TableCell>
                    <TableCellLayout>{attemptsLabel(line, t)}</TableCellLayout>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>
      ))}
    </>
  );
}

export function CourseLearningPathView({
  courseId,
  resumeStep,
  onOpenStep,
}: {
  courseId: string;
  /** Where the course goes on (or, finished, where it is read again); null for none. */
  resumeStep: string | null;
  onOpenStep: (stepId: string) => void;
}) {
  const styles = useStyles();
  const surface = useSurfaceStyles();
  const { t, i18n } = useTranslation();
  const path = useCourseLearningPath(courseId, true);
  if (path.isPending) return <Spinner label={t("courses.path.loading")} />;
  if (path.data === undefined)
    return <ErrorState error={path.error} onRetry={() => void path.refetch()} />;
  const data = path.data;
  const share = data.completion?.share ?? null;
  return (
    <div className={styles.root}>
      <Caption1 className={styles.muted}>{t("courses.path.lead")}</Caption1>
      <section
        className={mergeClasses(surface.surface, surface.compact, styles.panel)}
        aria-labelledby="course-path-summary"
      >
        <Subtitle1 as="h2" id="course-path-summary">
          {t("courses.path.summary")}
        </Subtitle1>
        <div className={styles.facts}>
          <Badge appearance="tint" color={data.completed ? "success" : "informative"}>
            {data.completed ? t("courses.path.completed") : t("courses.path.running")}
          </Badge>
          <Body1>
            {t("courses.path.stepsDone", { done: data.steps_done, total: data.steps_total })}
          </Body1>
          {share !== null && (
            <Body1>
              {t("courses.completion.share", { share: formatShare(share, i18n.language) })}
            </Body1>
          )}
          {data.waiting > 0 && (
            <Badge appearance="tint" color="warning">
              {t("courses.path.waitingCount", { count: data.waiting })}
            </Badge>
          )}
        </div>
        {resumeStep !== null && (
          <span>
            <Button
              appearance="primary"
              icon={<PlayRegular />}
              onClick={() => onOpenStep(resumeStep)}
            >
              {data.completed ? t("courses.path.viewAgain") : t("courses.path.continue")}
            </Button>
          </span>
        )}
      </section>
      <section
        className={mergeClasses(surface.surface, surface.compact, styles.panel)}
        aria-labelledby="course-path-steps"
      >
        <Subtitle1 as="h2" id="course-path-steps">
          {t("courses.path.steps")}
        </Subtitle1>
        {data.lessons.map((lesson) => (
          <div key={`${lesson.title}-${lesson.steps[0]?.id ?? ""}`} className={styles.lesson}>
            {(lesson.title !== "" || lesson.summative) && (
              <Subtitle2 as="h3">
                {lesson.title !== "" ? lesson.title : t("courses.summative")}
              </Subtitle2>
            )}
            <ol className={styles.steps} aria-label={lesson.title || t("courses.path.steps")}>
              {lesson.steps.map((step) => (
                <PathStepRow key={step.id} step={step} onOpen={onOpenStep} />
              ))}
            </ol>
          </div>
        ))}
      </section>
      <Assessments path={data} locale={i18n.language} />
    </div>
  );
}
