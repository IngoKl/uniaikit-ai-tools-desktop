/**
 * A study session, of one deck or („Heute lernen“, no `deckId`) of every deck
 * the person studies: the front, „Antwort zeigen“ (Space), the back and the
 * person's own rating (1–4), sent to the item's own deck. The four buttons show when the card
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
import {
  ArrowLeftRegular,
  CheckmarkCircleRegular,
  SparkleRegular,
  Speaker2Regular,
} from "@fluentui/react-icons";
import { useNavigate } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { isAlreadyRecorded } from "@/api/idempotency";
import type {
  FlashcardAssistMode,
  FlashcardDeck,
  FlashcardItem,
  FlashcardRatingValue,
  FlashcardSide,
} from "@/api/types";
import { SURFACE_GRAIN } from "@/app/atmosphere";
import { useDraft } from "@/app/drafts";
import { ErrorState } from "@/components/ErrorState";
import { MarkdownView } from "@/components/MarkdownView";
import { PageHeader } from "@/components/PageHeader";
import { useSurfaceStyles } from "@/components/Surface";
import {
  ASSIST_MODES,
  cardDraft,
  type FlashcardSideName,
  RATINGS,
  useAssistFlashcard,
  useFlashcardMediaUrl,
  useFlashcardSession,
  useFlashcardToday,
  useRateFlashcard,
  useSpeakFlashcard,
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
  // On the filled „Gut“ the interval takes the button's own text color.
  intervalOnPrimary: { color: "inherit" },
  row: { display: "flex", flexWrap: "wrap", gap: tokens.spacingHorizontalS },
  assist: {
    backgroundColor: tokens.colorNeutralBackground3,
    backgroundImage: SURFACE_GRAIN,
    borderRadius: tokens.borderRadiusLarge,
    padding: tokens.spacingHorizontalL,
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalS,
  },
  done: { alignItems: "flex-start" },
  forecast: {
    listStyleType: "none",
    margin: 0,
    padding: 0,
    display: "grid",
    gridTemplateColumns: "max-content max-content",
    columnGap: tokens.spacingHorizontalL,
    rowGap: tokens.spacingVerticalXXS,
  },
  forecastRow: { display: "contents" },
  doneIcon: { fontSize: "32px", color: tokens.colorBrandForeground1 },
});

/** Space and 1–4 are not for the card while the person types or holds a modifier. */
function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
}

/**
 * Space keeps its own meaning on a control: it presses a focused button
 * („Vorderseite vorlesen“, „Zurück“) and plays or pauses a sound.
 */
function isControlTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    target.closest("button, a[href], audio, video, [role='button'], [role='link']") !== null
  );
}

/** Keys pressed inside an open dialog belong to it, not to the card behind it. */
function isInDialog(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    target.closest("[role='dialog'], [role='alertdialog'], [aria-modal='true']") !== null
  );
}

function CardImage({ deckId, reference }: { deckId: string; reference: string }) {
  const styles = useStyles();
  const url = useFlashcardMediaUrl(deckId, reference);
  if (url === null) return null;
  // The card's Markdown carries the image's description; the picture repeats it.
  return <img className={styles.image} src={url} alt="" />;
}

function CardSound({ deckId, name, label }: { deckId: string; name: string; label: string }) {
  const url = useFlashcardMediaUrl(deckId, name);
  if (url === null) return null;
  // biome-ignore lint/a11y/useMediaCaption: an Anki recording carries no transcript to caption it with
  return <audio controls preload="none" src={url} aria-label={label} />;
}

function SpeakButton({
  deckId,
  itemKey,
  side,
  label,
}: {
  deckId: string;
  itemKey: string;
  side: FlashcardSideName;
  label: string;
}) {
  const { t } = useTranslation();
  const speak = useSpeakFlashcard();
  const [url, setUrl] = useState<string | null>(null);
  useEffect(
    () => () => {
      if (url !== null) URL.revokeObjectURL(url);
    },
    [url],
  );
  return (
    <>
      <Button
        appearance="secondary"
        size="small"
        icon={<Speaker2Regular />}
        disabledFocusable={speak.isPending}
        onClick={() =>
          speak.mutate(
            { deckId, key: itemKey, side },
            {
              onSuccess: (blob) => {
                if (typeof URL.createObjectURL === "function") setUrl(URL.createObjectURL(blob));
              },
            },
          )
        }
      >
        {label}
      </Button>
      {/* Plays once the person asked for it; the controls let them stop or repeat. */}
      {url !== null && (
        // biome-ignore lint/a11y/useMediaCaption: it speaks the side's text, shown right above
        <audio controls autoPlay src={url} aria-label={t("flashcards.spoken")} />
      )}
      {speak.isError && <ErrorState error={speak.error} />}
    </>
  );
}

function CardSide({
  deckId,
  side,
  label,
  labelId,
  speak,
}: {
  deckId: string;
  side: FlashcardSide;
  label: string;
  labelId: string;
  speak: { itemKey: string; side: FlashcardSideName; label: string } | undefined;
}) {
  const styles = useStyles();
  const { t } = useTranslation();
  const sounds = side.audio ?? [];
  return (
    <section className={styles.side} aria-labelledby={labelId}>
      <Caption1 as="h2" id={labelId} className={styles.sideLabel}>
        {label}
      </Caption1>
      <MarkdownView markdown={side.markdown} />
      {side.media.map((reference) => (
        <CardImage key={reference} deckId={deckId} reference={reference} />
      ))}
      {sounds.map((name, position) => (
        <CardSound
          key={name}
          deckId={deckId}
          name={name}
          label={t("flashcards.sound", { side: label, number: position + 1 })}
        />
      ))}
      {speak !== undefined && (
        <span className={styles.row}>
          <SpeakButton
            key={`${speak.itemKey}/${speak.side}`}
            deckId={deckId}
            itemKey={speak.itemKey}
            side={speak.side}
            label={speak.label}
          />
        </span>
      )}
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
  const assist = useAssistFlashcard();
  const [draft, setDraft] = useDraft(cardDraft(deckId, item.key));
  const answer = typeof draft === "string" ? draft : "";

  const ask = (mode: FlashcardAssistMode) => {
    assist.mutate({
      deckId,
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
              onChange={(_, data) => setDraft(data.value)}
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

/** An item of either session; on „Heute lernen“ it names its deck. */
type StudyItem = FlashcardItem & { deck_id?: string; deck_title?: string };

function useStudySource(deckId: string | undefined) {
  const deckSession = useFlashcardSession(deckId ?? "", deckId !== undefined);
  const today = useFlashcardToday(deckId === undefined);
  const source = deckId === undefined ? today : deckSession;
  const deck: FlashcardDeck | undefined = deckId !== undefined ? deckSession.data?.deck : undefined;
  const items: StudyItem[] = source.data?.items ?? [];
  return { source, deck, items, counts: source.data?.counts, speech: source.data?.speech === true };
}

function dayLabel(iso: string, index: number, t: TFunction, locale: string) {
  if (index === 0) return t("flashcards.today");
  if (index === 1) return t("flashcards.tomorrow");
  return new Date(`${iso}T00:00:00`).toLocaleDateString(locale, {
    weekday: "short",
    day: "numeric",
    month: "numeric",
  });
}

function Forecast({ deck }: { deck: FlashcardDeck }) {
  const styles = useStyles();
  const { t, i18n } = useTranslation();
  if (deck.forecast === undefined || deck.forecast.length === 0) return null;
  return (
    <section className={styles.side} aria-labelledby="flashcards-forecast">
      <Caption1 as="h3" id="flashcards-forecast" className={styles.sideLabel}>
        {t("flashcards.forecastTitle", { count: deck.forecast.length })}
      </Caption1>
      <ul className={styles.forecast}>
        {deck.forecast.map((day, index) => (
          <li key={day.date} className={styles.forecastRow}>
            <Body1>{dayLabel(day.date, index, t, i18n.language)}</Body1>
            <Body1>{t("flashcards.cards", { count: day.count })}</Body1>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function examLabel(examDate: string, t: TFunction, locale: string): string {
  const date = new Date(`${examDate}T00:00:00`);
  return t("flashcards.exam", {
    date: date.toLocaleDateString(locale, { day: "numeric", month: "long", year: "numeric" }),
  });
}

export function StudySession({ deckId }: { deckId?: string | undefined }) {
  const styles = useStyles();
  const surface = useSurfaceStyles();
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const { source: session, deck, items, counts, speech } = useStudySource(deckId);
  const rate = useRateFlashcard();
  const [index, setIndex] = useState(0);
  const [revealed, setRevealed] = useState(false);
  const shownAt = useRef(Date.now());
  const cardRef = useRef<HTMLElement>(null);
  const ratingsRef = useRef<HTMLFieldSetElement>(null);
  /** A rating is on its way: known at once, before `rate.isPending` is rendered. */
  const sending = useRef(false);

  // No card is on screen while the next ones load or failed to: the last
  // batch, still in `items`, must not take a key then.
  const item = session.isSuccess && !session.isFetching ? items[index] : undefined;
  const itemDeckId = item?.deck_id ?? deckId ?? "";

  const reveal = useCallback(() => {
    setRevealed(true);
  }, []);

  const submit = useCallback(
    (rating: FlashcardRatingValue) => {
      if (item === undefined || rate.isPending || sending.current) return;
      sending.current = true;
      const advance = () => {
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
      };
      rate.mutate(
        { deckId: itemDeckId, key: item.key, rating, durationMs: Date.now() - shownAt.current },
        {
          onSuccess: advance,
          onError: (error) => {
            if (!isAlreadyRecorded(error)) return;
            rate.reset();
            advance();
          },
          onSettled: () => {
            sending.current = false;
          },
        },
      );
    },
    [item, itemDeckId, rate, index, items.length, session],
  );

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (item === undefined || event.repeat || isTypingTarget(event.target)) return;
      if (isInDialog(event.target)) return;
      // The sign-in page covers the app (`AuthGate`): keys are not for a card nobody sees.
      if (cardRef.current?.closest("[hidden]")) return;
      if (event.ctrlKey || event.altKey || event.metaKey) return;
      if (!revealed && event.key === " " && !isControlTarget(event.target)) {
        event.preventDefault();
        reveal();
        return;
      }
      // A digit rates only from inside the card, where focus moves by itself: a
      // stray key or dictated text elsewhere must not change its schedule (WCAG 2.1.4).
      if (!(event.target instanceof Node) || !cardRef.current?.contains(event.target)) return;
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

  // One sound at a time: a side read aloud or a recording pauses the others
  // on the card.
  useEffect(() => {
    const onPlay = (event: Event) => {
      const card = cardRef.current;
      if (card === null || !(event.target instanceof Node) || !card.contains(event.target)) return;
      for (const media of card.querySelectorAll("audio")) {
        if (media !== event.target) media.pause();
      }
    };
    document.addEventListener("play", onPlay, true);
    return () => document.removeEventListener("play", onPlay, true);
  }, []);

  // The time a rating reports runs from when its card shows, not from when the
  // view opened (the first card waits for the session to load).
  useEffect(() => {
    if (item !== undefined) shownAt.current = Date.now();
  }, [item]);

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
  // Loaded again only for the next cards: those at hand are rated by then.
  if (session.isError) {
    return (
      <div className={styles.root}>
        {backButton}
        <ErrorState error={session.error} onRetry={() => void session.refetch()} />
      </div>
    );
  }

  return (
    <div className={styles.root}>
      {backButton}
      <PageHeader
        title={deck?.title ?? t("flashcards.todayTitle")}
        {...(deck === undefined && { lead: t("flashcards.todayLead") })}
      />
      {deck?.exam_date != null && (
        <Text className={styles.status}>{examLabel(deck.exam_date, t, i18n.language)}</Text>
      )}
      {counts !== undefined && (
        <Text role="status" className={styles.status}>
          {/* Nothing is due, yet the platform hands out learning cards due
              within minutes: say so, or the zeros contradict the card shown. */}
          {item !== undefined && counts.new + counts.learning + counts.review === 0
            ? t("flashcards.ahead")
            : t("flashcards.counts", {
                new: counts.new,
                learning: counts.learning,
                review: counts.review,
              })}
        </Text>
      )}
      {item === undefined ? (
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
            <Body1>
              {t(deck !== undefined ? "flashcards.doneText" : "flashcards.doneTextToday")}
            </Body1>
            {deck !== undefined && <Forecast deck={deck} />}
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
            {item.deck_title !== undefined && (
              <Caption1 className={styles.sideLabel}>
                {t("flashcards.fromDeck", { title: item.deck_title })}
              </Caption1>
            )}
            {item.is_new && (
              <Badge appearance="tint" color="brand">
                {t("flashcards.new")}
              </Badge>
            )}
            {/* Keyed by item, so a sound still playing stops when the next card shows. */}
            <CardSide
              key={`${itemDeckId}/${item.key}/front`}
              deckId={itemDeckId}
              side={item.front}
              label={t("flashcards.front")}
              labelId="flashcard-front"
              speak={
                speech
                  ? { itemKey: item.key, side: "front", label: t("flashcards.speakFront") }
                  : undefined
              }
            />
            {revealed ? (
              <>
                <hr className={styles.divider} />
                <CardSide
                  key={`${itemDeckId}/${item.key}/back`}
                  deckId={itemDeckId}
                  side={item.back}
                  label={t("flashcards.backSide")}
                  labelId="flashcard-back"
                  speak={
                    speech
                      ? { itemKey: item.key, side: "back", label: t("flashcards.speakBack") }
                      : undefined
                  }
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
                          <Caption1
                            className={rating === 3 ? styles.intervalOnPrimary : styles.interval}
                          >
                            {preview.interval}
                          </Caption1>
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
          <AssistPanel
            key={`${itemDeckId}/${item.key}`}
            deckId={itemDeckId}
            item={item}
            revealed={revealed}
          />
        </>
      )}
    </div>
  );
}
