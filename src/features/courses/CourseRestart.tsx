/**
 * „Von vorn beginnen“: one quiet place for the two ways to start a course
 * over. „Fortschritt zurücksetzen …“ clears the run under way after saying
 * what goes and what stays (`getCourseReset`; the author decides what happens
 * to the final exam's attempts); „Erneut absolvieren“ starts a finished
 * course again and keeps the completion. Both are the platform's to do; the
 * app asks once more before either.
 */
import {
  Accordion,
  AccordionHeader,
  AccordionItem,
  AccordionPanel,
  Body1,
  Button,
  makeStyles,
  Spinner,
  Subtitle2,
  tokens,
} from "@fluentui/react-components";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { CourseResetReach, CourseView } from "@/api/types";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { ErrorState } from "@/components/ErrorState";
import { useCourseResetReach, useResetCourseProgress } from "./courses";

const useStyles = makeStyles({
  actions: { display: "flex", flexWrap: "wrap", gap: tokens.spacingHorizontalS },
  reach: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalS },
  list: { margin: 0, paddingInlineStart: tokens.spacingHorizontalXL },
});

/** What a reset removes, keeps and does with the final exam's attempts, as the web page words it. */
function ResetReach({ reach }: { reach: CourseResetReach }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const goes = [
    reach.answers > 0
      ? t("courses.restart.goesAnswers", { count: reach.answers })
      : t("courses.restart.goesAnswersNone"),
    t("courses.restart.goesRest"),
    reach.waiting > 0 ? t("courses.restart.goesWaiting", { count: reach.waiting }) : null,
    reach.languages.length > 0
      ? t("courses.restart.goesLanguages", { languages: reach.languages.join(", ") })
      : null,
  ].filter((line) => line !== null);
  const stays = [
    reach.credentials > 0
      ? t("courses.restart.staysCredentials")
      : reach.completions > 0
        ? t("courses.restart.staysCompletions")
        : t("courses.restart.staysProofs"),
    reach.evaluations > 0 ? t("courses.restart.staysEvaluation") : null,
    t("courses.restart.staysStatistics"),
  ].filter((line) => line !== null);
  const attempts =
    reach.exam_quizzes > 0
      ? [
          reach.exam_returns
            ? t("courses.restart.examReturns")
            : [
                t("courses.restart.examStays"),
                reach.exam_used > 0
                  ? t("courses.restart.examUsed", { count: reach.exam_used })
                  : null,
              ]
                .filter((part) => part !== null)
                .join(" "),
          t("courses.restart.otherQuizzes"),
        ]
      : [t("courses.restart.limitedQuizzes")];
  return (
    <div className={styles.reach}>
      <Body1>{t("courses.restart.intro")}</Body1>
      <Subtitle2 as="h3">{t("courses.restart.goes")}</Subtitle2>
      <ul className={styles.list}>
        {goes.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      <Subtitle2 as="h3">{t("courses.restart.stays")}</Subtitle2>
      <ul className={styles.list}>
        {stays.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      <Subtitle2 as="h3">{t("courses.restart.attempts")}</Subtitle2>
      <ul className={styles.list}>
        {attempts.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      <Body1>{t("courses.restart.version")}</Body1>
    </div>
  );
}

export function CourseRestart({
  course,
  onBegin,
  beginning,
}: {
  course: CourseView;
  /** Starts a finished course again (`startCourse` with `retake`). */
  onBegin: () => void;
  beginning: boolean;
}) {
  const styles = useStyles();
  const { t } = useTranslation();
  const [asking, setAsking] = useState<"reset" | "retake" | null>(null);
  const [wantsReach, setWantsReach] = useState(false);
  const reach = useCourseResetReach(course.id, wantsReach);
  const reset = useResetCourseProgress(course.id);
  const mayReset = course.may_reset === true;
  const mayRetake = course.may_retake;
  if (!mayReset && !mayRetake) return null;
  const close = () => {
    setAsking(null);
    setWantsReach(false);
  };
  return (
    <>
      <Accordion collapsible>
        <AccordionItem value="restart">
          <AccordionHeader size="small">{t("courses.restart.title")}</AccordionHeader>
          <AccordionPanel>
            <div className={styles.actions}>
              {mayReset && (
                <Button
                  appearance="secondary"
                  disabledFocusable={wantsReach && reach.isPending}
                  onClick={() => {
                    reset.reset();
                    setWantsReach(true);
                    setAsking("reset");
                  }}
                >
                  {t("courses.restart.reset")}
                </Button>
              )}
              {mayRetake && (
                <Button
                  appearance="secondary"
                  disabledFocusable={beginning}
                  onClick={() => setAsking("retake")}
                >
                  {beginning ? t("courses.starting") : t("courses.retake")}
                </Button>
              )}
            </div>
          </AccordionPanel>
        </AccordionItem>
      </Accordion>
      <ConfirmDialog
        open={asking === "reset" && reach.isSuccess}
        title={t("courses.restart.resetTitle")}
        text={reach.isSuccess ? <ResetReach reach={reach.data.reach} /> : null}
        confirmLabel={t("courses.restart.resetConfirm")}
        onClose={close}
        onConfirm={() => reset.mutate()}
      />
      <ConfirmDialog
        open={asking === "retake"}
        title={t("courses.retake")}
        text={t("courses.restart.retakeText")}
        confirmLabel={t("courses.retake")}
        destructive={false}
        onClose={close}
        onConfirm={onBegin}
      />
      {asking === "reset" && reach.isPending && (
        <Spinner size="tiny" label={t("courses.restart.loading")} />
      )}
      {asking === "reset" && reach.isError && (
        <ErrorState error={reach.error} onRetry={() => void reach.refetch()} />
      )}
      {reset.isError && <ErrorState error={reset.error} />}
    </>
  );
}
