/**
 * Kurse: the courses the person may take (`/kurse`), one course with its
 * outline and progress (`/kurse/<id>`) and a step of it (`/kurse/<id>/<step>`).
 * Courses are made and edited on the web („Inhalte → Kurse“); here they are
 * taken. Titles and summaries are written by people, so they show as plain
 * text. What a person may see, which step is open and every grade are the
 * platform's.
 */
import {
  Badge,
  Body1,
  Button,
  Caption1,
  MessageBar,
  MessageBarBody,
  makeStyles,
  mergeClasses,
  ProgressBar,
  Spinner,
  Subtitle2,
  tokens,
} from "@fluentui/react-components";
import { useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import type { CourseSummary } from "@/api/types";
import { useClientConfig } from "@/auth/session";
import { EmptyState } from "@/components/EmptyState";
import { ErrorState } from "@/components/ErrorState";
import { PageHeader } from "@/components/PageHeader";
import { useSurfaceStyles } from "@/components/Surface";
import { LanguageChip } from "./CourseChips";
import { CoursePage, type CourseViewName } from "./CoursePage";
import { courseLevel, isCoursesDisabled, useCourseMediaUrl, useCourses } from "./courses";
import { StepPlayer } from "./StepPlayer";

const useStyles = makeStyles({
  root: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalL },
  grid: {
    listStyleType: "none",
    margin: 0,
    padding: 0,
    display: "grid",
    gridTemplateColumns: "repeat(auto-fill, minmax(280px, 1fr))",
    gap: tokens.spacingHorizontalL,
  },
  card: { height: "100%", boxSizing: "border-box", gap: tokens.spacingVerticalS },
  cover: {
    width: "100%",
    height: "120px",
    objectFit: "cover",
    borderRadius: tokens.borderRadiusMedium,
  },
  title: { overflowWrap: "anywhere" },
  summary: {
    color: tokens.colorNeutralForeground2,
    overflowWrap: "anywhere",
    display: "-webkit-box",
    WebkitLineClamp: 3,
    WebkitBoxOrient: "vertical",
    overflow: "hidden",
  },
  meta: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
  },
  muted: { color: tokens.colorNeutralForeground3 },
  badge: { alignSelf: "flex-start" },
  actions: { display: "flex", flexWrap: "wrap", gap: tokens.spacingHorizontalS, marginTop: "auto" },
});

export function CoursesView({
  courseId,
  stepId,
  view,
}: {
  courseId?: string | undefined;
  stepId?: string | undefined;
  /** Which view of the course page shows: the course itself, „Lernende“ or „Mein Lernweg“. */
  view?: CourseViewName | undefined;
}) {
  const { t } = useTranslation();
  const config = useClientConfig();
  if (config.isSuccess && config.data.features.courses !== true) {
    return (
      <MessageBar intent="info">
        <MessageBarBody>
          {t("courses.disabled", { platform: config.data.platform_name })}
        </MessageBarBody>
      </MessageBar>
    );
  }
  if (courseId !== undefined && stepId !== undefined) {
    return <StepPlayer key={`${courseId}/${stepId}`} courseId={courseId} stepId={stepId} />;
  }
  if (courseId !== undefined) {
    return <CoursePage key={courseId} courseId={courseId} view={view} />;
  }
  return <CourseList />;
}

function CourseCard({ course, onOpen }: { course: CourseSummary; onOpen: () => void }) {
  const styles = useStyles();
  const surface = useSurfaceStyles();
  const { t } = useTranslation();
  const cover = useCourseMediaUrl(course.id, course.cover_url);
  const titleId = `course-${course.id}-title`;
  const enrollment = course.enrollment;
  const done = enrollment?.status === "completed";
  const level = courseLevel(course.level, t);
  return (
    <li>
      <section
        className={mergeClasses(surface.surface, surface.compact, styles.card)}
        aria-labelledby={titleId}
      >
        {cover.url !== null && <img className={styles.cover} src={cover.url} alt="" />}
        <Subtitle2 as="h2" id={titleId} className={styles.title}>
          {course.title}
        </Subtitle2>
        {course.summary.trim() !== "" && <Body1 className={styles.summary}>{course.summary}</Body1>}
        <span className={styles.meta}>
          {level !== null && (
            <Badge appearance="tint" color="informative">
              {level}
            </Badge>
          )}
          <LanguageChip code={course.language} />
          {course.duration_minutes !== null && (
            <Caption1 className={styles.muted}>
              {t("courses.duration", { minutes: course.duration_minutes })}
            </Caption1>
          )}
        </span>
        {enrollment === null ? (
          <Caption1 className={styles.muted}>{t("courses.status.new")}</Caption1>
        ) : done ? (
          <Badge appearance="filled" color="success" className={styles.badge}>
            {t("courses.status.done")}
          </Badge>
        ) : (
          <>
            {enrollment.steps_total > 0 && (
              <ProgressBar
                value={Math.min(enrollment.steps_seen, enrollment.steps_total)}
                max={enrollment.steps_total}
                aria-label={t("courses.progressOf", {
                  seen: enrollment.steps_seen,
                  total: enrollment.steps_total,
                })}
              />
            )}
            <Caption1 className={styles.muted}>
              {t("courses.progressOf", {
                seen: enrollment.steps_seen,
                total: enrollment.steps_total,
              })}
            </Caption1>
          </>
        )}
        <span className={styles.actions}>
          <Button
            appearance={enrollment === null || done ? "secondary" : "primary"}
            aria-label={t("courses.openCourse", { title: course.title })}
            onClick={onOpen}
          >
            {enrollment === null
              ? t("courses.view")
              : done
                ? t("courses.view")
                : t("courses.continue")}
          </Button>
        </span>
      </section>
    </li>
  );
}

function CourseList() {
  const styles = useStyles();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const courses = useCourses();
  return (
    <div className={styles.root}>
      <PageHeader title={t("courses.title")} lead={t("courses.lead")} />
      {courses.isPending ? (
        <Spinner label={t("courses.loading")} />
      ) : courses.isError ? (
        isCoursesDisabled(courses.error) ? (
          <MessageBar intent="info">
            <MessageBarBody>{t("courses.disabledShort")}</MessageBarBody>
          </MessageBar>
        ) : (
          <ErrorState error={courses.error} onRetry={() => void courses.refetch()} />
        )
      ) : courses.data.courses.length === 0 ? (
        <EmptyState
          sketch="empty-shelf"
          title={t("courses.emptyTitle")}
          text={t("courses.emptyText")}
        />
      ) : (
        <ul className={styles.grid} aria-label={t("courses.listLabel")}>
          {courses.data.courses.map((course) => (
            <CourseCard
              key={course.id}
              course={course}
              onOpen={() =>
                void navigate({ to: "/kurse/$courseId", params: { courseId: course.id } })
              }
            />
          ))}
        </ul>
      )}
    </div>
  );
}
