/**
 * One step of a course: its blocks in order, then „Zurück“ and „Weiter“.
 * The platform decides which step is open, what a block holds and every
 * grade; the app renders what is sent, hands in answers and the choices of a
 * way (`advanceCourse`), and shows which blocks held „Weiter“ back when the
 * platform refuses (`409 course_step_pending`). A block the app does not
 * show opens in the browser at the step's page.
 */
import {
  Button,
  Caption1,
  MessageBar,
  MessageBarBody,
  MessageBarTitle,
  makeStyles,
  ProgressBar,
  Spinner,
  tokens,
} from "@fluentui/react-components";
import { ArrowLeftRegular, ArrowRightRegular } from "@fluentui/react-icons";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { isApiError } from "@/api/errors";
import type { CourseBlock } from "@/api/types";
import { ErrorState } from "@/components/ErrorState";
import { PageHeader } from "@/components/PageHeader";
import { type BlockMark, type BlockProps, BrowserBlock } from "./BlockFrame";
import {
  CalloutBlock,
  ChoiceBlock,
  FlashcardsBlock,
  ImageBlock,
  TextBlock,
  VideoBlock,
} from "./ContentBlocks";
import { isBlockKind, type PendingBlocks, readPending } from "./courseBlocks";
import { useAdvanceCourse, useCourseStep } from "./courses";
import { EssayBlock } from "./EssayBlock";
import { QuizBlock } from "./QuizBlock";

const useStyles = makeStyles({
  root: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalL },
  meta: { color: tokens.colorNeutralForeground3 },
  blocks: {
    listStyleType: "none",
    margin: 0,
    padding: 0,
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalXL,
  },
  task: {
    border: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusLarge,
    padding: tokens.spacingHorizontalL,
  },
  footer: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: tokens.spacingHorizontalM,
  },
  back: { alignSelf: "flex-start" },
});

/** Blocks the person works on: a frame sets them apart from the reading. */
const TASKS = new Set(["quiz", "essay", "choice"]);

function markOf(pending: PendingBlocks | null, id: string): BlockMark {
  if (pending === null || !pending.pending.has(id)) return null;
  if (pending.failed.has(id)) return "failed";
  if (pending.waiting.has(id)) return "waiting";
  return "pending";
}

/** The pick stored with a choice block (`picked`), where the person made one before. */
function storedPicks(blocks: CourseBlock[]): Record<string, string> {
  const picks: Record<string, string> = {};
  for (const block of blocks) {
    if (isBlockKind(block, "choice") && typeof block.picked === "string" && block.picked !== "") {
      picks[block.id] = block.picked;
    }
  }
  return picks;
}

export function StepPlayer({ courseId, stepId }: { courseId: string; stepId: string }) {
  const { t } = useTranslation();
  const styles = useStyles();
  const navigate = useNavigate();
  const step = useCourseStep(courseId, stepId);
  const root = useRef<HTMLDivElement>(null);

  const toCourse = () => void navigate({ to: "/kurse/$courseId", params: { courseId } });
  const toStep = (target: string) =>
    void navigate({ to: "/kurse/$courseId/$stepId", params: { courseId, stepId: target } });

  // A new step starts at its title, so a screen reader reads on from there.
  const arrived = step.data?.id;
  useEffect(() => {
    if (arrived === undefined) return;
    const heading = root.current?.querySelector("h1");
    if (heading instanceof HTMLElement) {
      heading.setAttribute("tabindex", "-1");
      heading.focus({ preventScroll: true });
    }
  }, [arrived]);

  if (step.isPending) return <Spinner label={t("courses.stepLoading")} />;
  if (step.data === undefined) {
    return (
      <div className={styles.root}>
        <Button
          className={styles.back}
          appearance="subtle"
          icon={<ArrowLeftRegular />}
          onClick={toCourse}
        >
          {t("courses.backToCourse")}
        </Button>
        <ErrorState error={step.error} onRetry={() => void step.refetch()} />
      </div>
    );
  }
  return (
    <div ref={root}>
      <Player
        key={`${courseId}/${stepId}`}
        courseId={courseId}
        step={step.data}
        onCourse={toCourse}
        onStep={toStep}
      />
    </div>
  );
}

function Player({
  courseId,
  step,
  onCourse,
  onStep,
}: {
  courseId: string;
  step: NonNullable<ReturnType<typeof useCourseStep>["data"]>;
  onCourse: () => void;
  onStep: (stepId: string) => void;
}) {
  const { t } = useTranslation();
  const styles = useStyles();
  const advance = useAdvanceCourse(courseId, step.id);
  const [picks, setPicks] = useState<Record<string, string>>(() => storedPicks(step.blocks));
  const [pending, setPending] = useState<PendingBlocks | null>(null);

  const answered = (blockId: string) =>
    setPending((old) => {
      if (old === null || !old.pending.has(blockId)) return old;
      const without = (set: ReadonlySet<string>) =>
        new Set([...set].filter((id) => id !== blockId));
      return {
        pending: without(old.pending),
        failed: without(old.failed),
        waiting: without(old.waiting),
      };
    });

  const next = () => {
    setPending(null);
    advance.mutate(picks, {
      onSuccess: ({ target }) => (target === "end" ? onCourse() : onStep(target)),
      onError: (error) => {
        if (isApiError(error) && error.code === "course_step_pending") {
          setPending(readPending(error.extra));
        }
      },
    });
  };

  const held = isApiError(advance.error) && advance.error.code === "course_step_pending";
  // A finished course is read again: nothing is recorded and nothing holds „Weiter“ back.
  const reviewing = step.reviewing === true;
  const shared = <B extends CourseBlock>(block: B): BlockProps<B> => ({
    block,
    courseId,
    stepId: step.id,
    webUrl: step.web_url,
    mark: markOf(pending, block.id),
    reviewing,
  });

  // Narrowed by kind, so each view reads its own schema's `data`. The deck is
  // the one block the app shows although the platform marks it
  // `supported: false`; every other block the platform does not support, and
  // every kind this contract does not describe, opens in the browser.
  const render = (block: CourseBlock) => {
    const props = shared(block);
    if (isBlockKind(block, "flashcards")) return <FlashcardsBlock {...shared(block)} />;
    if (!block.supported) return <BrowserBlock {...props} />;
    if (isBlockKind(block, "text")) return <TextBlock {...shared(block)} />;
    if (isBlockKind(block, "callout")) return <CalloutBlock {...shared(block)} />;
    if (isBlockKind(block, "image")) return <ImageBlock {...shared(block)} />;
    if (isBlockKind(block, "video")) return <VideoBlock {...shared(block)} />;
    if (isBlockKind(block, "quiz")) return <QuizBlock {...shared(block)} onAnswered={answered} />;
    if (isBlockKind(block, "essay")) return <EssayBlock {...shared(block)} onAnswered={answered} />;
    if (isBlockKind(block, "choice")) {
      return (
        <ChoiceBlock
          {...shared(block)}
          pick={picks[block.id]}
          onPick={(optionId) => setPicks((old) => ({ ...old, [block.id]: optionId }))}
        />
      );
    }
    return <BrowserBlock {...props} />;
  };

  return (
    <div className={styles.root}>
      <Button
        className={styles.back}
        appearance="subtle"
        icon={<ArrowLeftRegular />}
        onClick={onCourse}
      >
        {t("courses.backToCourse")}
      </Button>
      <PageHeader
        title={step.title}
        lead={
          step.lesson_title !== ""
            ? `${step.lesson_title} · ${t("courses.stepOf", { position: step.position, total: step.total })}`
            : t("courses.stepOf", { position: step.position, total: step.total })
        }
      />
      {reviewing && (
        <MessageBar intent="info" layout="multiline" role="status">
          <MessageBarBody>{t("courses.reviewing")}</MessageBarBody>
        </MessageBar>
      )}
      <ProgressBar
        value={step.position}
        max={Math.max(step.total, step.position)}
        aria-label={t("courses.stepOf", { position: step.position, total: step.total })}
      />
      <ul className={styles.blocks} aria-label={t("courses.blocksLabel")}>
        {step.blocks.map((block) => (
          <li key={block.id} className={TASKS.has(block.kind) ? styles.task : undefined}>
            {render(block)}
          </li>
        ))}
      </ul>
      {held && pending !== null && (
        <MessageBar intent="warning" layout="multiline" role="alert">
          <MessageBarBody>
            <MessageBarTitle>{t("courses.pending.title")}</MessageBarTitle>
            {isApiError(advance.error) && advance.error.detail !== ""
              ? advance.error.detail
              : t("courses.pending.text")}
          </MessageBarBody>
        </MessageBar>
      )}
      {advance.isError && !held && <ErrorState error={advance.error} />}
      <div className={styles.footer}>
        <span>
          {step.previous_step !== null && (
            <Button
              appearance="secondary"
              icon={<ArrowLeftRegular />}
              onClick={() => step.previous_step !== null && onStep(step.previous_step)}
            >
              {t("courses.previous")}
            </Button>
          )}
        </span>
        <span>
          <Caption1 className={styles.meta} role="status">
            {advance.isPending ? t("courses.advancing") : ""}
          </Caption1>{" "}
          <Button
            appearance="primary"
            icon={<ArrowRightRegular />}
            iconPosition="after"
            disabledFocusable={advance.isPending}
            onClick={next}
          >
            {t("courses.next")}
          </Button>
        </span>
      </div>
    </div>
  );
}
