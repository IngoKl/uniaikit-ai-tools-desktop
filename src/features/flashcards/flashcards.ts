/**
 * Data for the Lernkarten view: the person's decks (`listFlashcardDecks`),
 * a deck's next items (`getFlashcardSession`), the next items of every deck
 * („Heute lernen“, `getFlashcardToday`), the person's own rating
 * (`rateFlashcard`), a deck's images and sounds (`getFlashcardMedia`), reading aloud
 * (`speakFlashcard`) and the model's
 * help with one item (`assistFlashcard`). The schedule lives on the
 * platform; the app only shows what it is sent and sends the rating back.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { unwrap } from "@/api/client";
import { isApiError } from "@/api/errors";
import type {
  FlashcardAssistAnswer,
  FlashcardAssistMode,
  FlashcardCounts,
  FlashcardDeck,
  FlashcardRated,
  FlashcardRatingValue,
  FlashcardSession,
  FlashcardToday,
} from "@/api/types";
import { useDrafts } from "@/app/drafts";
import { queryKeys } from "@/app/queryClient";
import { useServices } from "@/app/services";
import { useClientConfig } from "@/auth/session";

/** The four ratings in the order the buttons show them, with their keys 1–4. */
export const RATINGS: readonly FlashcardRatingValue[] = [1, 2, 3, 4];

export const ASSIST_MODES: readonly FlashcardAssistMode[] = [
  "explain",
  "mnemonic",
  "example",
  "check_answer",
];

/**
 * Whether flashcards are on for this platform (`features.flashcards` of the
 * client config). Until the config is read they count as on: the view says so
 * itself when they are not.
 */
export function useFlashcardsEnabled(): boolean {
  const config = useClientConfig();
  return !config.isSuccess || config.data.features.flashcards === true;
}

export function useFlashcardDecks(enabled = true) {
  const { api } = useServices();
  return useQuery({
    enabled,
    queryKey: queryKeys.flashcardDecks,
    queryFn: () => unwrap(api.GET("/api/v1/flashcards/decks/")),
  });
}

export function useFlashcardSession(deckId: string, enabled = true) {
  const { api } = useServices();
  return useQuery({
    enabled,
    queryKey: queryKeys.flashcardSession(deckId),
    queryFn: () =>
      unwrap(
        api.GET("/api/v1/flashcards/decks/{deck_id}/session/", {
          params: { path: { deck_id: deckId } },
        }),
      ),
    // A session is a snapshot of what is due; refetching it while the person
    // studies would reshuffle the card on screen.
    staleTime: Number.POSITIVE_INFINITY,
    // Dropped once the session closes, so reopening the deck asks afresh
    // instead of showing cards already rated.
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
}

export function useFlashcardToday(enabled = true) {
  const { api } = useServices();
  return useQuery({
    enabled,
    queryKey: queryKeys.flashcardToday,
    queryFn: () => unwrap(api.GET("/api/v1/flashcards/today/")),
    staleTime: Number.POSITIVE_INFINITY,
    // Dropped once the session closes, so the next visit asks afresh.
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
}

/** Where the answer typed to a card is kept until the card is rated (`app/drafts.tsx`). */
export const cardDraft = (deckId: string, key: string) => `card/${deckId}/${key}`;

export interface RateInput {
  /** The item's deck: on „Heute lernen“ each item names its own. */
  deckId: string;
  key: string;
  rating: FlashcardRatingValue;
  durationMs: number;
}

/**
 * The platform already holds this item's rating: a press after a lost answer
 * repeated the attempt with another rating, and the first one stands.
 */
export function isRatingAlreadyRecorded(error: unknown): boolean {
  return isApiError(error) && error.code === "idempotency_key_reused";
}

/**
 * The platform still works on this attempt's first request (its answer was
 * lost on the way), so only that answer can say whether the rating stands.
 */
function isRatingAtWork(error: unknown): boolean {
  return isApiError(error) && error.code === "idempotency_in_progress";
}

/**
 * „Heute lernen“ counts every deck: one deck's counts went from `before` to
 * `after`, so the sum moves by the difference (never below zero).
 */
export function shiftCounts(
  total: FlashcardCounts,
  before: FlashcardCounts,
  after: FlashcardCounts,
): FlashcardCounts {
  const shift = (key: keyof FlashcardCounts) => Math.max(0, total[key] - before[key] + after[key]);
  return {
    new: shift("new"),
    learning: shift("learning"),
    review: shift("review"),
    due: shift("due"),
    total: shift("total"),
  };
}

const AT_WORK_RETRIES = 3;
const AT_WORK_RETRY_DELAY_MS = 500;

export function useRateFlashcard() {
  const { api } = useServices();
  const queryClient = useQueryClient();
  const drafts = useDrafts();
  // One key per attempt at an item, kept until the platform answers it, so a
  // second press after a lost answer or a server error is recorded once.
  const attempts = useRef(new Map<string, string>());
  const attemptKey = (deckId: string, key: string): string => {
    const attempt = `${deckId}/${key}`;
    let idempotencyKey = attempts.current.get(attempt);
    if (idempotencyKey === undefined) {
      idempotencyKey = crypto.randomUUID();
      attempts.current.set(attempt, idempotencyKey);
    }
    return idempotencyKey;
  };
  const finish = (deckId: string, key: string) => {
    attempts.current.delete(`${deckId}/${key}`);
    drafts.set(cardDraft(deckId, key), undefined);
  };
  return useMutation({
    mutationFn: ({ deckId, key, rating, durationMs }: RateInput): Promise<FlashcardRated> =>
      unwrap(
        api.POST("/api/v1/flashcards/decks/{deck_id}/reviews/", {
          params: {
            path: { deck_id: deckId },
            header: { "Idempotency-Key": attemptKey(deckId, key) },
          },
          body: { key, rating, duration_ms: Math.max(0, Math.round(durationMs)) },
        }),
      ),
    retry: (failureCount, error) => failureCount < AT_WORK_RETRIES && isRatingAtWork(error),
    retryDelay: AT_WORK_RETRY_DELAY_MS,
    onSuccess: (rated, { deckId, key }) => {
      finish(deckId, key);
      // The counts on screen follow each rating at once (`FlashcardRated.counts`
      // is the deck's after it). Only the counts change: the items stay, so
      // the card on screen does not reshuffle.
      type DeckList = { decks: FlashcardDeck[] };
      const before = queryClient
        .getQueryData<DeckList>(queryKeys.flashcardDecks)
        ?.decks.find((deck) => deck.id === deckId)?.counts;
      queryClient.setQueryData<FlashcardSession>(queryKeys.flashcardSession(deckId), (old) =>
        old === undefined
          ? old
          : { ...old, counts: rated.counts, deck: { ...old.deck, counts: rated.counts } },
      );
      if (before !== undefined) {
        queryClient.setQueryData<FlashcardToday>(queryKeys.flashcardToday, (old) =>
          old === undefined
            ? old
            : { ...old, counts: shiftCounts(old.counts, before, rated.counts) },
        );
      }
      queryClient.setQueryData<DeckList>(queryKeys.flashcardDecks, (old) =>
        old === undefined
          ? old
          : {
              ...old,
              decks: old.decks.map((deck) =>
                deck.id === deckId ? { ...deck, counts: rated.counts } : deck,
              ),
            },
      );
      void queryClient.invalidateQueries({ queryKey: queryKeys.flashcardDecks });
    },
    onError: (error, { deckId, key }) => {
      if (isRatingAlreadyRecorded(error)) finish(deckId, key);
    },
  });
}

export interface AssistInput {
  deckId: string;
  key: string;
  mode: FlashcardAssistMode;
  answer?: string;
}

export function useAssistFlashcard() {
  const { api } = useServices();
  return useMutation({
    mutationFn: ({ deckId, key, mode, answer }: AssistInput): Promise<FlashcardAssistAnswer> =>
      unwrap(
        api.POST("/api/v1/flashcards/decks/{deck_id}/assist/", {
          params: { path: { deck_id: deckId } },
          body: { key, mode, ...(answer !== undefined && { answer }) },
        }),
      ),
  });
}

/** One side of an item `speakFlashcard` reads aloud. */
export type FlashcardSideName = "front" | "back";

interface SpeakInput {
  deckId: string;
  key: string;
  side: FlashcardSideName;
}

/** The side read aloud with the site's voice, as audio. */
export function useSpeakFlashcard() {
  const { api } = useServices();
  return useMutation({
    mutationFn: async ({ deckId, key, side }: SpeakInput): Promise<Blob> =>
      (await unwrap(
        api.POST("/api/v1/flashcards/decks/{deck_id}/speak/", {
          params: { path: { deck_id: deckId } },
          body: { key, side },
          parseAs: "blob",
        }),
      )) as Blob,
  });
}

/** The file's name in the deck: what follows `medien/` in a card's Markdown. */
export function mediaName(reference: string): string {
  return reference.replace(/^medien\//, "");
}

/**
 * One of the deck's images or sounds as an object URL, or null while it loads
 * or when it cannot be shown. The bytes come through the platform client like
 * every other request; the URL is revoked when the file leaves the screen.
 */
export function useFlashcardMediaUrl(deckId: string, reference: string): string | null {
  const { api } = useServices();
  const name = mediaName(reference);
  const image = useQuery({
    queryKey: queryKeys.flashcardMedia(deckId, name),
    queryFn: async () => {
      const { data, response } = await api.GET("/api/v1/flashcards/decks/{deck_id}/media/{name}", {
        params: { path: { deck_id: deckId, name } },
        parseAs: "blob",
      });
      if (!response.ok || data === undefined) throw new Error(`media ${response.status}`);
      return data as Blob;
    },
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (image.data === undefined || typeof URL.createObjectURL !== "function") return;
    const created = URL.createObjectURL(image.data);
    setUrl(created);
    return () => {
      URL.revokeObjectURL(created);
      setUrl(null);
    };
  }, [image.data]);
  return url;
}
