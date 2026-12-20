/**
 * Karteikarten: the person's decks with what is due today, the study
 * session of one deck (`?deck=`) and „Heute lernen“ over all of them
 * (`?today=1`). Decks are made, imported and edited on
 * the web („Inhalte → Karteikarten“); here they are studied. Titles and
 * descriptions are written by people, so they are shown as plain text.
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
  Spinner,
  Subtitle2,
  tokens,
} from "@fluentui/react-components";
import { CardUiPortraitFlipRegular, OpenRegular } from "@fluentui/react-icons";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { FlashcardDeck } from "@/api/types";
import { useServices } from "@/app/services";
import { useClientConfig } from "@/auth/session";
import { ErrorState } from "@/components/ErrorState";
import { PageHeader } from "@/components/PageHeader";
import { useSurfaceStyles } from "@/components/Surface";
import { useFlashcardDecks } from "./flashcards";
import { examLabel, StudySession } from "./StudySession";

const useStyles = makeStyles({
  root: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalL },
  grid: {
    listStyleType: "none",
    margin: 0,
    padding: 0,
    display: "grid",
    gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))",
    gap: tokens.spacingHorizontalL,
  },
  card: { height: "100%", boxSizing: "border-box", gap: tokens.spacingVerticalS },
  head: { display: "flex", alignItems: "flex-start", gap: tokens.spacingHorizontalS },
  title: { flexGrow: 1, minWidth: 0, overflowWrap: "anywhere" },
  // The badge keeps its one line; the title wraps beside it.
  badge: { flexShrink: 0, whiteSpace: "nowrap" },
  description: {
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
  actions: {
    display: "flex",
    flexWrap: "wrap",
    gap: tokens.spacingHorizontalS,
    marginTop: "auto",
  },
  empty: { alignItems: "flex-start" },
  emptyIcon: { fontSize: "32px", color: tokens.colorBrandForeground1 },
});

export function FlashcardsView({
  deckId,
  today = false,
}: {
  deckId?: string | undefined;
  today?: boolean;
}) {
  const { t } = useTranslation();
  const config = useClientConfig();
  if (config.isSuccess && config.data.features.flashcards !== true) {
    return (
      <MessageBar intent="info">
        <MessageBarBody>
          {t("flashcards.disabled", { platform: config.data.platform_name })}
        </MessageBarBody>
      </MessageBar>
    );
  }
  if (deckId !== undefined) return <StudySession key={deckId} deckId={deckId} />;
  if (today) return <StudySession key="today" />;
  return <DeckList />;
}

function DeckCard({
  deck,
  onStudy,
  onOpen,
}: {
  deck: FlashcardDeck;
  onStudy: () => void;
  onOpen: () => void;
}) {
  const styles = useStyles();
  const surface = useSurfaceStyles();
  const { t, i18n } = useTranslation();
  const titleId = `deck-${deck.id}-title`;
  const { counts } = deck;
  const nothingDue = counts.due + counts.new === 0;
  return (
    <li>
      <section
        className={mergeClasses(surface.surface, surface.compact, styles.card)}
        aria-labelledby={titleId}
      >
        <span className={styles.head}>
          <Subtitle2 as="h2" id={titleId} className={styles.title}>
            {deck.title}
          </Subtitle2>
          {deck.kind === "frozen" && (
            <Badge appearance="tint" color="informative" className={styles.badge}>
              {t("flashcards.frozen")}
            </Badge>
          )}
        </span>
        <Body1 className={styles.description}>
          {deck.description.trim() !== "" ? deck.description : t("flashcards.noDescription")}
        </Body1>
        <span className={styles.meta}>
          <Caption1 className={styles.muted}>
            {t("flashcards.cards", { count: deck.card_count })}
          </Caption1>
          <Caption1 className={styles.muted}>
            {nothingDue
              ? t("flashcards.dueNone")
              : t("flashcards.counts", {
                  new: counts.new,
                  learning: counts.learning,
                  review: counts.review,
                })}
          </Caption1>
          {deck.exam_date != null && (
            <Caption1 className={styles.muted}>
              {examLabel(deck.exam_date, t, i18n.language)}
            </Caption1>
          )}
        </span>
        <span className={styles.actions}>
          <Button
            appearance={nothingDue ? "secondary" : "primary"}
            aria-label={t("flashcards.studyDeck", { title: deck.title })}
            onClick={onStudy}
          >
            {t("flashcards.study")}
          </Button>
          <Button
            appearance="subtle"
            icon={<OpenRegular />}
            aria-label={t("flashcards.openWebDeck", { title: deck.title })}
            onClick={onOpen}
          >
            {t("flashcards.openWeb")}
          </Button>
        </span>
      </section>
    </li>
  );
}

function DeckList() {
  const styles = useStyles();
  const surface = useSurfaceStyles();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { bridge } = useServices();
  const decks = useFlashcardDecks();
  const [openError, setOpenError] = useState<unknown>(null);

  const open = (url: string) => {
    setOpenError(null);
    bridge.openExternal(url).catch(setOpenError);
  };

  return (
    <div className={styles.root}>
      <PageHeader
        title={t("flashcards.title")}
        lead={t("flashcards.lead")}
        actions={
          decks.isSuccess && decks.data.decks.length > 0 ? (
            <Button
              appearance="primary"
              onClick={() => void navigate({ to: "/karteikarten", search: { today: true } })}
            >
              {t("flashcards.studyToday")}
            </Button>
          ) : undefined
        }
      />
      {openError !== null && <ErrorState error={openError} />}
      {decks.isPending ? (
        <Spinner label={t("flashcards.loading")} />
      ) : decks.isError ? (
        <ErrorState error={decks.error} onRetry={() => void decks.refetch()} />
      ) : decks.data.decks.length === 0 ? (
        <section
          className={mergeClasses(surface.surface, styles.empty)}
          aria-labelledby="flashcards-empty"
        >
          <CardUiPortraitFlipRegular className={styles.emptyIcon} aria-hidden />
          <Subtitle2 as="h2" id="flashcards-empty">
            {t("flashcards.emptyTitle")}
          </Subtitle2>
          <Body1>{t("flashcards.emptyText")}</Body1>
        </section>
      ) : (
        <ul className={styles.grid} aria-label={t("flashcards.listLabel")}>
          {decks.data.decks.map((deck) => (
            <DeckCard
              key={deck.id}
              deck={deck}
              onStudy={() => void navigate({ to: "/karteikarten", search: { deck: deck.id } })}
              onOpen={() => open(deck.web_url)}
            />
          ))}
        </ul>
      )}
    </div>
  );
}
