/**
 * One deck's study session: the front, „Antwort zeigen“ (Space), the back
 * and the person's own rating (1–4). The four buttons show when the card
 * comes again, as the platform worked it out; the app keeps no schedule.
 * The model's help (explain, mnemonic, example, checking a typed answer)
 * is the model's text and renders through `MarkdownView` only.
 */
import {
  Badge,
  Body1,
  Button,
  Caption1,
  Field,
  makeStyles,
  mergeClasses,
  ProgressBar,
  Spinner,
  Subtitle2,
  Text,
  Textarea,
  tokens,
} from "@fluentui/react-components";
import { ArrowLeftRegular, CheckmarkCircleRegular, SparkleRegular } from "@fluentui/react-icons";
import { useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type {
  FlashcardAssistMode,
  FlashcardItem,
  FlashcardRatingValue,
  FlashcardSide,
} from "@/api/types";
import { ErrorState } from "@/components/ErrorState";
import { MarkdownView } from "@/components/MarkdownView";
import { PageHeader } from "@/components/PageHeader";
import { useSurfaceStyles } from "@/components/Surface";
import {
  ASSIST_MODES,
  RATINGS,
  useAssistFlashcard,
  useFlashcardImage,
  useFlashcardSession,
  useRateFlashcard,
} from "./flashcards";

const useStyles = makeStyles({
  root: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalL },
  back: { alignSelf: "flex-start" },
  status: { color: tokens.colorNeutralForeground3 },
  card: { gap: tokens.spacingVerticalM, ":focus-visible": { outlineOffset: "2px" } },
  sideLabel: { color: tokens.colorNeutralForeground3 },
  side: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalS },
  divider: {
    borderTop: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
    margin: 0,
  },
  image: {
    maxWidth: "100%",
    maxHeight: "320px",
    objectFit: "contain",
    alignSelf: "flex-start",
    borderRadius: tokens.borderRadiusMedium,
  },
  ratings: {
    border: "none",
    margin: 0,
    padding: 0,
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))",
    gap: tokens.spacingHorizontalS,
  },
  legend: { padding: 0, marginBottom: tokens.spacingVerticalS },
  rating: { display: "flex", flexDirection: "column", height: "auto" },
  interval: { color: tokens.colorNeutralForeground3 },
  row: { display: "flex", flexWrap: "wrap", gap: tokens.spacingHorizontalS },
  assist: {
    backgroundColor: tokens.colorNeutralBackground3,
    borderRadius: tokens.borderRadiusLarge,
    padding: tokens.spacingHorizontalL,
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalS,
  },
  done: { alignItems: "flex-start" },
  doneIcon: { fontSize: "32px", color: tokens.colorBrandForeground1 },
});

/** Space and 1–4 act on the card, not while the person types or holds a modifier. */
function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
}

function CardImage({ deckId, reference }: { deckId: string; reference: string }) {
  const styles = useStyles();
  const url = useFlashcardImage(deckId, reference);
  if (url === null) return null;
  // The card's Markdown carries the image's description; the picture repeats it.
  return <img className={styles.image} src={url} alt="" />;
}

function CardSide({
  deckId,
  side,
  label,
  labelId,
}: {
  deckId: string;
  side: FlashcardSide;
  label: string;
  labelId: string;
}) {
  const styles = useStyles();
  return (
    <section className={styles.side} aria-labelledby={labelId}>
      <Caption1 as="h2" id={labelId} className={styles.sideLabel}>
        {label}
      </Caption1>
      <MarkdownView markdown={side.markdown} />
      {side.media.map((reference) => (
        <CardImage key={reference} deckId={deckId} reference={reference} />
      ))}
    </section>
  );
}

function AssistPanel({
  deckId,
  item,
  revealed,
}: {
  deckId: string;
  item: FlashcardItem;
  revealed: boolean;
}) {
  const styles = useStyles();
  const { t } = useTranslation();
  const assist = useAssistFlashcard(deckId);
  const [answer, setAnswer] = useState("");

  const ask = (mode: FlashcardAssistMode) => {
    assist.mutate({
      key: item.key,
      mode,
      ...(mode === "check_answer" && { answer: answer.trim() }),
    });
  };

  // Before the back is shown, the model may only check a typed answer; the
  // other help would give the answer away.
  const modes = revealed ? ASSIST_MODES.filter((mode) => mode !== "check_answer") : [];

  return (
    <section className={styles.side} aria-labelledby="flashcard-assist">
      <Caption1 as="h2" id="flashcard-assist" className={styles.sideLabel}>
        {t("flashcards.assistLabel")}
      </Caption1>
      {!revealed && (
        <>
          <Field label={t("flashcards.answerLabel")}>
            <Textarea
              value={answer}
              resize="vertical"
              onChange={(_, data) => setAnswer(data.value)}
            />
          </Field>
          <span className={styles.row}>
            <Button
              icon={<SparkleRegular />}
              disabledFocusable={answer.trim() === "" || assist.isPending}
              onClick={() => ask("check_answer")}
            >
              {t("flashcards.assist.check_answer")}
            </Button>
          </span>
        </>
      )}
      {modes.length > 0 && (
        <span className={styles.row}>
          {modes.map((mode) => (
            <Button
              key={mode}
              icon={<SparkleRegular />}
              disabledFocusable={assist.isPending}
              onClick={() => ask(mode)}
            >
              {t(`flashcards.assist.${mode}`)}
            </Button>
          ))}
        </span>
      )}
      {assist.isPending && <Spinner size="tiny" label={t("flashcards.assistLoading")} />}
      {assist.isError && <ErrorState error={assist.error} />}
      {assist.isSuccess && (
        <div className={styles.assist} role="status">
          <MarkdownView markdown={assist.data.markdown} />
          <Caption1 className={styles.interval}>{t("flashcards.assistNote")}</Caption1>
        </div>
      )}
    </section>
  );
}

export function StudySession({ deckId }: { deckId: string }) {
  const styles = useStyles();
  const surface = useSurfaceStyles();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const session = useFlashcardSession(deckId);
  const rate = useRateFlashcard(deckId);
  const [index, setIndex] = useState(0);
  const [revealed, setRevealed] = useState(false);
  const shownAt = useRef(Date.now());
  const cardRef = useRef<HTMLElement>(null);
  const ratingsRef = useRef<HTMLFieldSetElement>(null);

  const items = session.data?.items ?? [];
  const item = items[index];
  const counts = session.data?.counts;

  const reveal = useCallback(() => {
    setRevealed(true);
  }, []);

  const submit = useCallback(
    (rating: FlashcardRatingValue) => {
      if (item === undefined || rate.isPending) return;
      rate.mutate(
        { key: item.key, rating, durationMs: Date.now() - shownAt.current },
        {
          onSuccess: () => {
            setRevealed(false);
            shownAt.current = Date.now();
            if (index + 1 < items.length) {
              setIndex(index + 1);
            } else {
              // The batch is done; the platform says what is due now (a card
              // rated „Nochmal“ may already be back).
              setIndex(0);
              void session.refetch();
            }
          },
        },
      );
    },
    [item, rate, index, items.length, session],
  );

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (item === undefined || event.repeat || isTypingTarget(event.target)) return;
      if (event.ctrlKey || event.altKey || event.metaKey) return;
      if (!revealed && event.key === " ") {
        event.preventDefault();
        reveal();
        return;
      }
      const rating = Number(event.key);
      if (revealed && RATINGS.includes(rating as FlashcardRatingValue)) {
        event.preventDefault();
        submit(rating as FlashcardRatingValue);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [item, revealed, reveal, submit]);

  // Focus follows the card: „Gut“ when the back shows, the card when a new one comes.
  useEffect(() => {
    if (item === undefined) return;
    if (revealed) ratingsRef.current?.querySelector<HTMLElement>('[data-rating="3"]')?.focus();
    else cardRef.current?.focus();
  }, [item, revealed]);

  const backButton = (
    <Button
      className={styles.back}
      appearance="subtle"
      icon={<ArrowLeftRegular />}
      onClick={() => void navigate({ to: "/karteikarten", search: {} })}
    >
      {t("flashcards.back")}
    </Button>
  );

  if (session.isPending) {
    return (
      <div className={styles.root}>
        {backButton}
        <Spinner label={t("flashcards.sessionLoading")} />
      </div>
    );
  }
  if (session.isError) {
    return (
      <div className={styles.root}>
        {backButton}
        <ErrorState error={session.error} onRetry={() => void session.refetch()} />
      </div>
    );
  }

  const deck = session.data.deck;
  return (
    <div className={styles.root}>
      {backButton}
      <PageHeader title={deck.title} />
      {counts !== undefined && (
        <Text role="status" className={styles.status}>
          {t("flashcards.counts", {
            new: counts.new,
            learning: counts.learning,
            review: counts.review,
          })}
        </Text>
      )}
      {item === undefined || session.isFetching ? (
        session.isFetching ? (
          <Spinner label={t("flashcards.sessionLoading")} />
        ) : (
          <section
            className={mergeClasses(surface.surface, styles.done)}
            aria-labelledby="flashcards-done"
          >
            <CheckmarkCircleRegular className={styles.doneIcon} aria-hidden />
            <Subtitle2 as="h2" id="flashcards-done">
              {t("flashcards.doneTitle")}
            </Subtitle2>
            <Body1>{t("flashcards.doneText")}</Body1>
          </section>
        )
      ) : (
        <>
          <ProgressBar
            value={index}
            max={items.length}
            aria-label={t("flashcards.progress", { current: index + 1, total: items.length })}
          />
          <section
            ref={cardRef}
            tabIndex={-1}
            className={mergeClasses(surface.surface, styles.card)}
            aria-label={t("flashcards.progress", { current: index + 1, total: items.length })}
          >
            {item.is_new && (
              <Badge appearance="tint" color="brand">
                {t("flashcards.new")}
              </Badge>
            )}
            <CardSide
              deckId={deckId}
              side={item.front}
              label={t("flashcards.front")}
              labelId="flashcard-front"
            />
            {revealed ? (
              <>
                <hr className={styles.divider} />
                <CardSide
                  deckId={deckId}
                  side={item.back}
                  label={t("flashcards.backSide")}
                  labelId="flashcard-back"
                />
                <fieldset ref={ratingsRef} className={styles.ratings}>
                  <legend className={styles.legend}>
                    <Body1>{t("flashcards.rateLegend")}</Body1>
                  </legend>
                  {RATINGS.map((rating) => {
                    const preview = item.previews.find((entry) => entry.rating === rating);
                    return (
                      <Button
                        key={rating}
                        data-rating={rating}
                        className={styles.rating}
                        appearance={rating === 3 ? "primary" : "secondary"}
                        aria-keyshortcuts={String(rating)}
                        disabledFocusable={rate.isPending}
                        onClick={() => submit(rating)}
                      >
                        <span>{t(`flashcards.rating.${rating}`)}</span>
                        {preview !== undefined && (
                          <Caption1 className={styles.interval}>{preview.interval}</Caption1>
                        )}
                      </Button>
                    );
                  })}
                </fieldset>
              </>
            ) : (
              <span className={styles.row}>
                <Button appearance="primary" aria-keyshortcuts="Space" onClick={reveal}>
                  {t("flashcards.reveal")}
                </Button>
              </span>
            )}
            {rate.isError && <ErrorState error={rate.error} />}
            <Caption1 className={styles.status}>{t("flashcards.keys")}</Caption1>
          </section>
          <AssistPanel key={item.key} deckId={deckId} item={item} revealed={revealed} />
        </>
      )}
    </div>
  );
}
