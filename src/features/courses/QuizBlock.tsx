/**
 * A quiz question of the step: the six kinds the platform sends (single and
 * multiple choice, true/false, short text, ordering and gaps). The app sends
 * the person's answer as the web player does and shows what the platform
 * answers; it never knows a key. A kind the app has not met opens in the
 * browser.
 */
import {
  Body1,
  Button,
  Caption1,
  Checkbox,
  Input,
  makeStyles,
  Radio,
  RadioGroup,
  Select,
  Spinner,
  tokens,
} from "@fluentui/react-components";
import {
  ArrowDownRegular,
  ArrowUpRegular,
  CheckmarkCircleRegular,
  DismissCircleRegular,
} from "@fluentui/react-icons";
import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { CourseAnswer, CourseQuizBlock } from "@/api/types";
import { ErrorState } from "@/components/ErrorState";
import { MarkdownView } from "@/components/MarkdownView";
import { visuallyHidden } from "@/components/visuallyHidden";
import { BlockFrame, type BlockProps, BrowserBlock } from "./BlockFrame";
import {
  hasAnswer,
  isPartlyRight,
  parseQuiz,
  type QuizModel,
  readVerdict,
  splitOptionMarks,
  storedQuizAnswer,
  type VerdictView,
} from "./courseBlocks";
import { useAnswerBlock } from "./courses";
import { VerdictPanel } from "./VerdictPanel";

const useStyles = makeStyles({
  group: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalXS, minWidth: 0 },
  order: {
    listStyleType: "none",
    margin: 0,
    padding: 0,
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalXS,
  },
  orderRow: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
    padding: tokens.spacingVerticalXS,
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorNeutralBackground3,
  },
  orderText: { flexGrow: 1, minWidth: 0, overflowWrap: "anywhere" },
  cloze: {
    margin: 0,
    lineHeight: "2.4",
    overflowWrap: "anywhere",
    whiteSpace: "pre-wrap",
  },
  gap: { display: "inline-flex", alignItems: "center", gap: tokens.spacingHorizontalXXS },
  gapInput: { minWidth: "9ch", maxWidth: "20ch" },
  right: { color: tokens.colorPaletteGreenForeground1 },
  wrong: { color: tokens.colorPaletteMarigoldForeground1 },
  actions: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
  },
  hidden: visuallyHidden,
  muted: { color: tokens.colorNeutralForeground3 },
  verdicts: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalS },
  feedback: { margin: 0, paddingInlineStart: tokens.spacingHorizontalXL },
  partly: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalXS },
  partlyLine: { margin: 0 },
});

export function QuizBlock(
  props: BlockProps<CourseQuizBlock> & { onAnswered: (blockId: string) => void },
) {
  const { onAnswered, ...block } = props;
  // A subtype the contract does not describe (`CourseQuizOtherData`) has no model.
  const model = parseQuiz(block.block.data);
  if (model === null) return <BrowserBlock {...block} />;
  return (
    <Quiz
      {...block}
      model={model}
      onAnswered={onAnswered}
      key={`${block.courseId}/${block.stepId}/${block.block.id}`}
    />
  );
}

function Quiz({
  block,
  courseId,
  stepId,
  mark,
  reviewing,
  model,
  onAnswered,
}: BlockProps<CourseQuizBlock> & { model: QuizModel; onAnswered: (blockId: string) => void }) {
  const styles = useStyles();
  const { t, i18n } = useTranslation();
  const promptId = useId();
  const answer = useAnswerBlock(courseId, stepId);
  const stored = block.state ?? null;
  const [value, setValue] = useState<CourseAnswer | undefined>(() =>
    stored === null ? undefined : storedQuizAnswer(model, stored.answer),
  );
  const [verdict, setVerdict] = useState<VerdictView | null>(() =>
    stored === null ? null : readVerdict(stored.verdict),
  );
  // Another try is the platform's to allow; once right or out of attempts the answer rests.
  const done =
    reviewing || (verdict !== null && (verdict.correct === true || verdict.attemptsLeft === 0));
  const change = (next: CourseAnswer) => {
    setValue(next);
  };
  const submit = () => {
    if (value === undefined || !hasAnswer(model, value)) return;
    answer.mutate(
      { blockId: block.id, answer: value },
      {
        onSuccess: (result) => {
          setVerdict(readVerdict(result));
          onAnswered(block.id);
        },
      },
    );
  };
  return (
    <BlockFrame block={block} mark={mark}>
      {model.prompt !== "" && (
        <div id={promptId}>
          <MarkdownView markdown={model.prompt} />
        </div>
      )}
      <Answer
        model={model}
        value={value}
        onChange={change}
        locked={done}
        verdict={verdict}
        labelledBy={promptId}
      />
      <div className={styles.actions}>
        {!done && (
          <Button
            appearance="primary"
            disabledFocusable={answer.isPending || !hasAnswer(model, value)}
            onClick={submit}
          >
            {answer.isPending
              ? t("courses.quiz.checking")
              : verdict === null
                ? t("courses.quiz.check")
                : t("courses.quiz.checkAgain")}
          </Button>
        )}
        {answer.isPending && <Spinner size="tiny" aria-hidden />}
      </div>
      {answer.isError && <ErrorState error={answer.error} />}
      <div role="status" aria-live="polite" className={styles.verdicts}>
        {verdict !== null && (
          <>
            <VerdictPanel verdict={verdict} kind="quiz" locale={i18n.language}>
              <PartlyRight model={model} verdict={verdict} />
            </VerdictPanel>
            <OptionFeedback model={model} verdict={verdict} />
          </>
        )}
      </div>
    </BlockFrame>
  );
}

/**
 * A partly right multiple-choice answer: which of the picked options belong to
 * the answer and which do not (`option_marks`), worded as the web player
 * words it. Without a wrong pick the answer lacks one.
 */
function PartlyRight({ model, verdict }: { model: QuizModel; verdict: VerdictView }) {
  const styles = useStyles();
  const { t } = useTranslation();
  if (model.subtype !== "multiple" || !isPartlyRight(verdict)) return null;
  const { right, wrong } = splitOptionMarks(model.options, verdict.optionMarks);
  if (right.length === 0 && wrong.length === 0) return null;
  return (
    <div className={styles.partly}>
      {right.length > 0 && (
        <Body1 as="p" className={styles.partlyLine}>
          {t("courses.quiz.partlyRight", { options: right.join(", ") })}
        </Body1>
      )}
      <Body1 as="p" className={styles.partlyLine}>
        {wrong.length > 0
          ? t("courses.quiz.partlyWrong", { options: wrong.join(", ") })
          : t("courses.quiz.partlyMissing")}
      </Body1>
    </div>
  );
}

/** What the platform said about the options the person picked, under their own text. */
function OptionFeedback({ model, verdict }: { model: QuizModel; verdict: VerdictView }) {
  const styles = useStyles();
  const { t } = useTranslation();
  if (model.subtype !== "single" && model.subtype !== "multiple") return null;
  const lines = model.options.flatMap((option) => {
    const text = verdict.optionFeedback[option.id];
    return text === undefined ? [] : [{ id: option.id, option: option.text, text }];
  });
  if (lines.length === 0) return null;
  return (
    <ul className={styles.feedback} aria-label={t("courses.quiz.optionFeedback")}>
      {lines.map((line) => (
        <li key={line.id}>
          <Caption1>
            {t("courses.quiz.optionLine", { option: line.option, text: line.text })}
          </Caption1>
        </li>
      ))}
    </ul>
  );
}

interface AnswerProps {
  model: QuizModel;
  value: CourseAnswer | undefined;
  onChange: (value: CourseAnswer) => void;
  locked: boolean;
  verdict: VerdictView | null;
  labelledBy: string;
}

function Answer({ model, value, onChange, locked, verdict, labelledBy }: AnswerProps) {
  const styles = useStyles();
  const { t } = useTranslation();
  const hasPrompt = model.prompt !== "";
  const label = hasPrompt
    ? { "aria-labelledby": labelledBy }
    : { "aria-label": t("courses.quiz.answer") };
  switch (model.subtype) {
    case "single":
      return (
        <RadioGroup
          {...label}
          value={typeof value === "string" ? value : ""}
          disabled={locked}
          onChange={(_, data) => onChange(data.value)}
        >
          {model.options.map((option) => (
            <Radio key={option.id} value={option.id} label={option.text} />
          ))}
        </RadioGroup>
      );
    case "multiple": {
      const picked = Array.isArray(value) ? value : [];
      return (
        // biome-ignore lint/a11y/useSemanticElements: the prompt is Markdown, which a fieldset's legend cannot hold
        <div className={styles.group} role="group" {...label}>
          {model.options.map((option) => (
            <Checkbox
              key={option.id}
              label={option.text}
              disabled={locked}
              checked={picked.includes(option.id)}
              onChange={(_, data) =>
                onChange(
                  data.checked === true
                    ? [...picked, option.id]
                    : picked.filter((each) => each !== option.id),
                )
              }
            />
          ))}
        </div>
      );
    }
    case "true_false":
      return (
        <RadioGroup
          {...label}
          layout="horizontal"
          value={typeof value === "boolean" ? String(value) : ""}
          disabled={locked}
          onChange={(_, data) => onChange(data.value === "true")}
        >
          <Radio value="true" label={t("courses.quiz.true")} />
          <Radio value="false" label={t("courses.quiz.false")} />
        </RadioGroup>
      );
    case "text_entry":
      return (
        <Input
          {...label}
          value={typeof value === "string" ? value : ""}
          disabled={locked}
          onChange={(_, data) => onChange(data.value)}
        />
      );
    case "ordering":
      return (
        <Ordering
          items={model.items}
          order={Array.isArray(value) ? value : model.items.map((item) => item.id)}
          locked={locked}
          onChange={onChange}
          label={label}
        />
      );
    case "cloze": {
      const given: Record<string, string> =
        typeof value === "object" && !Array.isArray(value) ? value : {};
      return (
        <p className={styles.cloze} {...label}>
          {model.parts.map((part) => {
            if (part.kind === "text") return <span key={`t-${part.text}`}>{part.text}</span>;
            const mark = verdict?.gaps[part.id];
            const name = t("courses.quiz.gap", { number: part.number });
            return (
              <span key={part.id} className={styles.gap}>
                {part.options.length > 0 ? (
                  <Select
                    aria-label={name}
                    value={given[part.id] ?? ""}
                    disabled={locked}
                    onChange={(_, data) => onChange({ ...given, [part.id]: data.value })}
                  >
                    <option value="">{t("courses.quiz.gapChoose")}</option>
                    {part.options.map((option) => (
                      <option key={option} value={option}>
                        {option}
                      </option>
                    ))}
                  </Select>
                ) : (
                  <Input
                    className={styles.gapInput}
                    aria-label={name}
                    value={given[part.id] ?? ""}
                    disabled={locked}
                    onChange={(_, data) => onChange({ ...given, [part.id]: data.value })}
                  />
                )}
                {mark === true && (
                  <>
                    <CheckmarkCircleRegular className={styles.right} aria-hidden />
                    <span className={styles.hidden}>
                      {t("courses.quiz.gapRight", { number: part.number })}
                    </span>
                  </>
                )}
                {mark === false && (
                  <>
                    <DismissCircleRegular className={styles.wrong} aria-hidden />
                    <span className={styles.hidden}>
                      {t("courses.quiz.gapWrong", { number: part.number })}
                    </span>
                  </>
                )}
              </span>
            );
          })}
        </p>
      );
    }
  }
}

/** Entries in an order the person sets with arrow buttons: no dragging, so the keyboard does it all. */
function Ordering({
  items,
  order,
  locked,
  onChange,
  label,
}: {
  items: { id: string; text: string }[];
  order: string[];
  locked: boolean;
  onChange: (order: string[]) => void;
  label: { "aria-labelledby": string } | { "aria-label": string };
}) {
  const styles = useStyles();
  const { t } = useTranslation();
  const byId = new Map(items.map((item) => [item.id, item.text]));
  const [said, setSaid] = useState("");
  // The moved entry keeps the focus on the same arrow after the list reorders.
  const focus = useRef<string | null>(null);
  const list = useRef<HTMLOListElement>(null);
  useEffect(() => {
    if (focus.current === null) return;
    list.current
      ?.querySelector<HTMLButtonElement>(`[data-move="${CSS.escape(focus.current)}"]`)
      ?.focus();
    focus.current = null;
  });
  const move = (index: number, by: -1 | 1) => {
    const target = index + by;
    const id = order[index];
    if (id === undefined || target < 0 || target >= order.length) return;
    const next = [...order];
    next.splice(index, 1);
    next.splice(target, 0, id);
    focus.current = `${id}:${by === -1 ? "up" : "down"}`;
    // A button that has hit the end of the list hands its focus to the other arrow.
    if (target === 0 && by === -1) focus.current = `${id}:down`;
    if (target === order.length - 1 && by === 1) focus.current = `${id}:up`;
    setSaid(
      t("courses.quiz.moved", {
        text: byId.get(id) ?? "",
        position: target + 1,
        total: order.length,
      }),
    );
    onChange(next);
  };
  return (
    <div className={styles.group}>
      <Caption1 className={styles.muted}>{t("courses.quiz.orderHint")}</Caption1>
      <ol className={styles.order} ref={list} {...label}>
        {order.map((id, index) => {
          const text = byId.get(id) ?? id;
          return (
            <li key={id} className={styles.orderRow}>
              <Body1 className={styles.orderText}>{text}</Body1>
              <Button
                size="small"
                appearance="subtle"
                icon={<ArrowUpRegular />}
                data-move={`${id}:up`}
                disabledFocusable={locked || index === 0}
                aria-label={t("courses.quiz.moveUp", { text })}
                onClick={() => move(index, -1)}
              />
              <Button
                size="small"
                appearance="subtle"
                icon={<ArrowDownRegular />}
                data-move={`${id}:down`}
                disabledFocusable={locked || index === order.length - 1}
                aria-label={t("courses.quiz.moveDown", { text })}
                onClick={() => move(index, 1)}
              />
            </li>
          );
        })}
      </ol>
      <span className={styles.hidden} role="status">
        {said}
      </span>
    </div>
  );
}
