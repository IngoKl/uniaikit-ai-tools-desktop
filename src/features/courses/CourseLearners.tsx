/**
 * „Lernende“: the other learners of the course by name and an initials disc,
 * nothing else (no progress, no points), and the person's own choice about
 * being listed. The platform decides who is listed; a hidden person still
 * sees the others.
 */
import {
  Avatar,
  Body1,
  Button,
  Caption1,
  makeStyles,
  mergeClasses,
  Spinner,
  Subtitle1,
  tokens,
} from "@fluentui/react-components";
import { useTranslation } from "react-i18next";
import { ErrorState } from "@/components/ErrorState";
import { useSurfaceStyles } from "@/components/Surface";
import { useCourseLearners, useSetLearnersVisibility } from "./courses";

const useStyles = makeStyles({
  root: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalL },
  panel: { gap: tokens.spacingVerticalS },
  muted: { color: tokens.colorNeutralForeground3 },
  list: {
    listStyleType: "none",
    margin: 0,
    padding: 0,
    display: "grid",
    gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 220px), 1fr))",
    gap: tokens.spacingVerticalS,
  },
  person: { display: "flex", alignItems: "center", gap: tokens.spacingHorizontalS, minWidth: 0 },
  name: { overflowWrap: "anywhere" },
});

export function CourseLearners({ courseId, title }: { courseId: string; title: string }) {
  const styles = useStyles();
  const surface = useSurfaceStyles();
  const { t } = useTranslation();
  const learners = useCourseLearners(courseId, true);
  const visibility = useSetLearnersVisibility(courseId);
  if (learners.isPending) return <Spinner label={t("courses.peers.loading")} />;
  if (learners.data === undefined) {
    return <ErrorState error={learners.error} onRetry={() => void learners.refetch()} />;
  }
  const { hidden } = learners.data;
  return (
    <div className={styles.root}>
      <Caption1 className={styles.muted}>{t("courses.peers.lead", { title })}</Caption1>
      <section
        className={mergeClasses(surface.surface, surface.compact, styles.panel)}
        aria-labelledby="course-peers-title"
      >
        <Subtitle1 as="h2" id="course-peers-title">
          {t("courses.peers.inCourse")}
        </Subtitle1>
        {learners.data.learners.length === 0 ? (
          <Body1 className={styles.muted}>{t("courses.peers.none")}</Body1>
        ) : (
          <ul className={styles.list} aria-labelledby="course-peers-title">
            {learners.data.learners.map((person, index) => (
              // The platform lists names, which can repeat; the order is its own.
              // biome-ignore lint/suspicious/noArrayIndexKey: two learners may share a name
              <li key={`${person.name}-${index}`} className={styles.person}>
                <Avatar
                  aria-hidden
                  name={person.name}
                  initials={person.initials !== "" ? person.initials : "?"}
                  color="neutral"
                />
                <Body1 className={styles.name}>{person.name}</Body1>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section
        className={mergeClasses(surface.surface, surface.compact, styles.panel)}
        aria-labelledby="course-peers-visibility"
      >
        <Subtitle1 as="h2" id="course-peers-visibility">
          {t("courses.peers.visibility")}
        </Subtitle1>
        <Body1>{hidden ? t("courses.peers.isHidden") : t("courses.peers.isShown")}</Body1>
        <span>
          <Button
            appearance="secondary"
            disabledFocusable={visibility.isPending}
            onClick={() => visibility.mutate(!hidden)}
          >
            {hidden ? t("courses.peers.show") : t("courses.peers.hide")}
          </Button>
        </span>
        {visibility.isError && <ErrorState error={visibility.error} />}
      </section>
    </div>
  );
}
