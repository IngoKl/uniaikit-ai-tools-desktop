/**
 * A free-text task: the person writes, the platform grades it (the model, or
 * Lehrende later under the policy `human`) and answers with a verdict. The
 * lines the platform must show where the model reads (EU AI Act Art. 50)
 * come with the block and sit above the text field, before anything is sent.
 * The word limits only guide; the platform refuses what does not fit.
 */
import {
  Button,
  Caption1,
  Field,
  makeStyles,
  Spinner,
  Textarea,
  tokens,
} from "@fluentui/react-components";
import { useId } from "react";
import { useTranslation } from "react-i18next";
import type { CourseEssayBlock } from "@/api/types";
import { ErrorState } from "@/components/ErrorState";
import { MarkdownView } from "@/components/MarkdownView";
import { BlockFrame, type BlockProps } from "./BlockFrame";
import { readVerdict, wordCount } from "./courseBlocks";
import { useBlockAnswer } from "./courses";
import { VerdictPanel } from "./VerdictPanel";

const useStyles = makeStyles({
  actions: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
  },
  muted: { color: tokens.colorNeutralForeground3 },
  details: { color: tokens.colorNeutralForeground2 },
  summary: { cursor: "pointer", fontWeight: tokens.fontWeightSemibold },
});

export function EssayBlock({
  block,
  courseId,
  stepId,
  mark,
  reviewing,
  onAnswered,
}: BlockProps<CourseEssayBlock> & { onAnswered: (blockId: string) => void }) {
  const styles = useStyles();
  const { t, i18n } = useTranslation();
  const essay = block.data;
  const rubric = essay.rubric_markdown ?? "";
  const promptId = useId();
  const hintId = useId();
  const stored = block.state ?? null;
  const verdict = stored === null ? null : readVerdict(stored.verdict);
  // A passed essay or one waiting for Lehrende rests; any other may be handed in again.
  const resting =
    reviewing || (verdict !== null && (verdict.passed === true || verdict.status === "pending"));
  const { value, change, handIn, grading } = useBlockAnswer(courseId, stepId, block, resting);
  const text = typeof value === "string" ? value : "";
  const words = wordCount(text);
  const limits = [
    essay.min_words > 0 ? t("courses.essay.min", { count: essay.min_words }) : null,
    essay.max_words > 0 ? t("courses.essay.max", { count: essay.max_words }) : null,
  ].filter((each) => each !== null);
  const submit = () => {
    if (text.trim() === "") return;
    handIn.mutate(text, { onSuccess: () => onAnswered(block.id) });
  };
  return (
    <BlockFrame block={block} mark={mark}>
      {essay.prompt !== "" && (
        <div id={promptId}>
          <MarkdownView markdown={essay.prompt} />
        </div>
      )}
      {rubric.trim() !== "" && (
        <details className={styles.details}>
          <summary className={styles.summary}>{t("courses.essay.rubric")}</summary>
          <MarkdownView markdown={rubric} />
        </details>
      )}
      <Field
        label={{ children: t("courses.essay.label"), id: `${promptId}-label` }}
        hint={{
          id: hintId,
          children: [t("courses.essay.words", { count: words }), ...limits].join(" · "),
        }}
      >
        <Textarea
          value={text}
          rows={8}
          resize="vertical"
          readOnly={resting}
          aria-describedby={essay.prompt !== "" ? `${promptId} ${hintId}` : hintId}
          onChange={(_, data) => change(data.value)}
        />
      </Field>
      <div className={styles.actions}>
        {!resting && (
          <Button
            appearance="primary"
            disabledFocusable={grading || text.trim() === ""}
            onClick={submit}
          >
            {grading
              ? t("courses.essay.submitting")
              : verdict === null
                ? t("courses.essay.submit")
                : t("courses.essay.submitAgain")}
          </Button>
        )}
        {grading && <Spinner size="tiny" aria-hidden />}
      </div>
      {grading && (
        <Caption1 className={styles.muted} role="status">
          {t("courses.essay.grading")}
        </Caption1>
      )}
      {handIn.isError && <ErrorState error={handIn.error} />}
      <div role="status" aria-live="polite">
        {verdict !== null && <VerdictPanel verdict={verdict} kind="essay" locale={i18n.language} />}
      </div>
    </BlockFrame>
  );
}
