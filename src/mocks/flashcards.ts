/**
 * Mock of the `flashcards` operations: two personal decks and a course's
 * frozen one (the first with an exam date), a session of the due and new
 * items with a forecast, „Heute lernen“ over every deck, ratings that take
 * an item out of today's session, one image and the model's help. Errors as
 * the contract names them: `flashcard_deck_not_found`,
 * `flashcard_item_not_found`, `validation_error`. Spread into
 * `createHandlers` (`handlers.ts`); `resetFlashcards` restores the decks.
 */
import { HttpResponse, http } from "msw";
import type {
  FlashcardCounts,
  FlashcardDeck,
  FlashcardForecastDay,
  FlashcardItem,
} from "@/api/types";
import { MOCK_PLATFORM_URL } from "@/platform/browser";

interface MockCard {
  key: string;
  front: string;
  back: string;
  media?: string[];
  /** Sounds the front plays, as names for `getFlashcardMedia`. */
  sounds?: string[];
  isNew: boolean;
}

interface MockDeck {
  id: string;
  title: string;
  description: string;
  kind: "personal" | "frozen";
  examInDays?: number;
  cards: MockCard[];
}

/** A 1×1 PNG, enough for an `<img>`. */
const PIXEL = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  ),
  (char) => char.charCodeAt(0),
);

/** The first bytes of an MP3 file, enough for an `<audio>` source. */
const MP3 = Uint8Array.from([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);

export const MOCK_DECK_ID = "5b0f3a52-8d0e-4c1a-9f1e-2a7c4d3b9e01";
/** The deck „Wissenschaftliches Arbeiten“ hands out (`CourseView.deck_ids`). */
export const MOCK_COURSE_DECK_ID = "e1a4c7b3-9d2f-4e68-b5a0-1c3f7d9e2b03";
export const MOCK_COURSE_DECK_TITLE = "Statistik-Grundlagen";

function initialDecks(): MockDeck[] {
  return [
    {
      id: MOCK_DECK_ID,
      title: "Zellbiologie",
      description: "Organellen und ihre Aufgaben.",
      kind: "personal",
      examInDays: 12,
      cards: [
        {
          key: "c-mito",
          front: "Welche Aufgabe haben **Mitochondrien**?",
          back: "Sie stellen durch Zellatmung ATP bereit.",
          isNew: false,
        },
        {
          key: "c-ribo",
          front: "Wo findet die Proteinbiosynthese statt?",
          back: "An den Ribosomen.\n\n![Ribosom](medien/ribosom.png)",
          media: ["medien/ribosom.png"],
          isNew: true,
        },
        {
          key: "c-kern",
          front: "Was enthält der Zellkern?",
          back: "Die DNA, also die Erbinformation der Zelle.",
          sounds: ["zellkern.mp3"],
          isNew: true,
        },
      ],
    },
    {
      id: "8c2d6e14-3f7a-4b59-a0c1-6e9d2b8f4a02",
      title: "Englisch Unit 3",
      description: "",
      kind: "personal",
      cards: [],
    },
    {
      id: MOCK_COURSE_DECK_ID,
      title: MOCK_COURSE_DECK_TITLE,
      description: "Aus dem Kurs „Wissenschaftliches Arbeiten“.",
      kind: "frozen",
      cards: [
        {
          key: "s-median",
          front: "Was ist der Median?",
          back: "Der Wert in der Mitte der geordneten Daten.",
          isNew: true,
        },
      ],
    },
  ];
}

let decks = initialDecks();
/** Items rated in this mock leave today's session until the decks are reset. */
const rated = new Set<string>();

/** Restores the decks and forgets every rating, for tests that study again. */
export function resetFlashcards() {
  decks = initialDecks();
  rated.clear();
}

const PREVIEW_INTERVALS = ["1 Min.", "6 Min.", "10 Min.", "4 T."];
const PREVIEW_LABELS = ["Nochmal", "Schwer", "Gut", "Einfach"];

/** What is due now: a card rated in this mock is no longer due today. */
function counts(deck: MockDeck): FlashcardCounts {
  const open = deck.cards.filter((card) => !rated.has(`${deck.id}/${card.key}`));
  const fresh = open.filter((card) => card.isNew).length;
  const review = open.length - fresh;
  return { new: fresh, learning: 0, review, due: review, total: deck.cards.length };
}

function isoDay(offset: number): string {
  const day = new Date();
  day.setDate(day.getDate() + offset);
  return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
}

function forecast(deck: MockDeck): FlashcardForecastDay[] {
  const begun = deck.cards.filter((card) => !card.isNew).length;
  return Array.from({ length: 7 }, (_, offset) => ({
    date: isoDay(offset),
    count: offset === 0 ? begun : offset === 3 ? 1 : 0,
  }));
}

function deckPayload(deck: MockDeck): FlashcardDeck {
  return {
    exam_date: deck.examInDays !== undefined ? isoDay(deck.examInDays) : null,
    id: deck.id,
    title: deck.title,
    description: deck.description,
    kind: deck.kind,
    editable: deck.kind === "personal",
    card_count: deck.cards.length,
    counts: counts(deck),
    web_url: `${MOCK_PLATFORM_URL}/user/content/flashcards/${deck.id}/study/`,
  };
}

function itemPayload(card: MockCard): FlashcardItem {
  return {
    key: card.key,
    card_id: card.key,
    is_new: card.isNew,
    front: { markdown: card.front, media: [], audio: card.sounds ?? [] },
    back: { markdown: card.back, media: card.media ?? [] },
    previews: PREVIEW_LABELS.map((label, index) => ({
      rating: index + 1,
      label,
      interval: PREVIEW_INTERVALS[index] ?? "",
    })),
  };
}

function refusal(status: number, error: string, detail: string) {
  return HttpResponse.json({ success: false, error, detail }, { status });
}

const deckNotFound = () =>
  refusal(
    404,
    "flashcard_deck_not_found",
    "Diesen Stapel gibt es nicht oder du darfst ihn nicht öffnen.",
  );

export function flashcardHandlers(
  base: string,
  isAuthorized: (request: Request) => boolean,
  unauthorized: () => Response,
) {
  const findDeck = (id: unknown) => decks.find((deck) => deck.id === id);
  return [
    http.get(`${base}/api/v1/flashcards/decks/`, ({ request }) => {
      if (!isAuthorized(request)) return unauthorized();
      return HttpResponse.json({ success: true, decks: decks.map(deckPayload) });
    }),

    http.get(`${base}/api/v1/flashcards/decks/:deckId/session/`, ({ request, params }) => {
      if (!isAuthorized(request)) return unauthorized();
      const deck = findDeck(params.deckId);
      if (deck === undefined) return deckNotFound();
      const items = deck.cards
        .filter((card) => !rated.has(`${deck.id}/${card.key}`))
        .map(itemPayload);
      return HttpResponse.json({
        success: true,
        deck: { ...deckPayload(deck), forecast: forecast(deck) },
        items,
        counts: counts(deck),
        speech: true,
      });
    }),

    http.get(`${base}/api/v1/flashcards/today/`, ({ request }) => {
      if (!isAuthorized(request)) return unauthorized();
      const open = decks.flatMap((deck) =>
        deck.cards
          .filter((card) => !rated.has(`${deck.id}/${card.key}`))
          .map((card) => ({ ...itemPayload(card), deck_id: deck.id, deck_title: deck.title })),
      );
      const items = [...open.filter((item) => !item.is_new), ...open.filter((item) => item.is_new)];
      const all = decks.map(counts);
      const sum = (pick: (entry: FlashcardCounts) => number) =>
        all.reduce((total, entry) => total + pick(entry), 0);
      return HttpResponse.json({
        success: true,
        items,
        counts: {
          new: sum((entry) => entry.new),
          learning: sum((entry) => entry.learning),
          review: sum((entry) => entry.review),
          due: sum((entry) => entry.due),
          total: sum((entry) => entry.total),
        },
        speech: true,
      });
    }),

    http.post(`${base}/api/v1/flashcards/decks/:deckId/reviews/`, async ({ request, params }) => {
      if (!isAuthorized(request)) return unauthorized();
      const deck = findDeck(params.deckId);
      if (deck === undefined) return deckNotFound();
      const body = (await request.json()) as { key?: unknown; rating?: unknown };
      if (typeof body.rating !== "number" || ![1, 2, 3, 4].includes(body.rating)) {
        return refusal(400, "validation_error", "Bewerte die Karte mit 1 bis 4.");
      }
      const card = deck.cards.find((entry) => entry.key === body.key);
      if (card === undefined) {
        return refusal(404, "flashcard_item_not_found", "Diese Karte gibt es in dem Stapel nicht.");
      }
      // „Nochmal“ keeps the card in today's session, as the learning step would.
      if (body.rating !== 1) rated.add(`${deck.id}/${card.key}`);
      card.isNew = false;
      return HttpResponse.json({
        success: true,
        key: card.key,
        due: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
        counts: counts(deck),
      });
    }),

    http.get(`${base}/api/v1/flashcards/decks/:deckId/media/:name`, ({ request, params }) => {
      if (!isAuthorized(request)) return unauthorized();
      const deck = findDeck(params.deckId);
      if (deck === undefined) return deckNotFound();
      const name = String(params.name);
      if (deck.cards.some((card) => card.sounds?.includes(name))) {
        return new HttpResponse(MP3, { headers: { "Content-Type": "audio/mpeg" } });
      }
      const known = deck.cards.some((card) => card.media?.includes(`medien/${name}`));
      if (!known) {
        return refusal(
          404,
          "flashcard_media_not_found",
          "Dieses Bild oder diese Tonaufnahme gibt es im Stapel nicht.",
        );
      }
      return new HttpResponse(PIXEL, { headers: { "Content-Type": "image/png" } });
    }),

    http.post(`${base}/api/v1/flashcards/decks/:deckId/speak/`, async ({ request, params }) => {
      if (!isAuthorized(request)) return unauthorized();
      const deck = findDeck(params.deckId);
      if (deck === undefined) return deckNotFound();
      const body = (await request.json()) as { key?: unknown; side?: unknown };
      if (body.side !== "front" && body.side !== "back") {
        return refusal(400, "validation_error", "Wähle die Vorder- oder die Rückseite.");
      }
      if (!deck.cards.some((entry) => entry.key === body.key)) {
        return refusal(404, "flashcard_item_not_found", "Diese Karte gibt es in dem Stapel nicht.");
      }
      return new HttpResponse(MP3, { headers: { "Content-Type": "audio/mpeg" } });
    }),

    http.post(`${base}/api/v1/flashcards/decks/:deckId/assist/`, async ({ request, params }) => {
      if (!isAuthorized(request)) return unauthorized();
      const deck = findDeck(params.deckId);
      if (deck === undefined) return deckNotFound();
      const body = (await request.json()) as { key?: unknown; mode?: unknown; answer?: unknown };
      const card = deck.cards.find((entry) => entry.key === body.key);
      if (card === undefined) {
        return refusal(404, "flashcard_item_not_found", "Diese Karte gibt es in dem Stapel nicht.");
      }
      const mode = typeof body.mode === "string" ? body.mode : "explain";
      const markdown =
        mode === "check_answer"
          ? `Deine Antwort „${String(body.answer ?? "")}“ trifft den Kern. Auf der Karte steht: ${card.back}`
          : mode === "mnemonic"
            ? "**Eselsbrücke:** Mitochondrien sind die *Kraftwerke* der Zelle."
            : mode === "example"
              ? "Ein Beispiel: Muskelzellen haben besonders viele Mitochondrien."
              : `**Erklärung:** ${card.back}`;
      return HttpResponse.json({ success: true, mode, markdown });
    }),
  ];
}
