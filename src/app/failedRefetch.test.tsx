/**
 * Queries load again in the background. A dropped connection then takes
 * nothing off the screen: not the list being read, not the form being
 * filled in.
 */
import { act, screen, within } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { MOCK_COURSE_ID, resetCourses, seedCourseRun } from "@/mocks/courses";
import { MOCK_DECK_ID, resetFlashcards } from "@/mocks/flashcards";
import { webMeeting } from "@/mocks/meetings";
import { MOCK_PLATFORM_URL } from "@/platform/browser";
import { mockServer, renderApp } from "@/test/renderApp";

beforeAll(() => mockServer.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  mockServer.resetHandlers();
  resetCourses();
  resetFlashcards();
});
afterAll(() => mockServer.close());

const COURSE = `/kurse/${MOCK_COURSE_ID}`;

const heading = (name: string) => () => screen.findByRole("heading", { level: 1, name });
const list = (name: string) => () => screen.findByRole("list", { name });
const text = (value: string) => () => screen.findByText(value);

/** Each view with something it shows only while its content is on the screen. */
const views: [name: string, path: string, content: () => Promise<HTMLElement>][] = [
  [
    "Start",
    "/",
    async () =>
      within(await screen.findByRole("region", { name: "Häufig genutzt" })).findByRole("link", {
        name: "Zusammenfassung",
      }),
  ],
  [
    "the tools and the search in them",
    "/tools",
    () => screen.findByRole("searchbox", { name: "Werkzeuge durchsuchen" }),
  ],
  ["a tool page", "/tools/summary-v1", () => screen.findByRole("textbox", { name: "Text" })],
  ["Verlauf", "/history", () => screen.findByRole("table", { name: "Deine Läufe" })],
  ["a result", "/history/hist-3", () => screen.findByRole("region", { name: "Ergebnis" })],
  ["the chatbots", "/chats", () => screen.findByRole("link", { name: /^Tutor/ })],
  [
    "the form of a chat with material",
    "/chats?bot=tutor-v1",
    () => screen.findByRole("form", { name: "Tutor" }),
  ],
  ["Nachrichten", "/inbox", list("Deine Nachrichten")],
  ["a message", "/inbox?m=m-4", () => screen.findByRole("heading", { level: 1 })],
  ["the flashcard decks", "/karteikarten", list("Deine Stapel")],
  ["a study session", `/karteikarten?deck=${MOCK_DECK_ID}`, text("Mitochondrien")],
  ["the courses", "/kurse", list("Deine Kurse")],
  ["a course", COURSE, heading("Wissenschaftliches Arbeiten")],
  ["a course's learners", `${COURSE}?ansicht=lernende`, text("Ben Muster")],
  ["the way through a course", `${COURSE}?ansicht=lernweg`, text("1 von 6 Schritten erledigt")],
  ["a step of a course", `${COURSE}/s-quiz`, heading("Teste dein Wissen")],
  [
    "the chat with the Lernbegleitung",
    "/lernen",
    () => screen.findByRole("textbox", { name: /Nachricht/ }),
  ],
  ["the Lerneinheiten", "/lernen?pane=sessions", text("Kapitel 2 lesen")],
  [
    "a meeting on the platform",
    `/meetings?p=${webMeeting().header.id}`,
    text("Der Entwurf ist bis Freitag fertig."),
  ],
  ["the chat with Nib", "/nib", () => screen.findByRole("textbox", { name: /Nachricht/ })],
];

it.each(views)("keeps %s when it cannot be loaded again", async (_name, path, content) => {
  seedCourseRun(MOCK_COURSE_ID, "s-quiz", ["s-start"]);
  const { queryClient } = await renderApp({ path });
  const shown = await content();

  mockServer.use(
    http.get(`${MOCK_PLATFORM_URL}/api/v1/*`, () =>
      HttpResponse.json(
        { success: false, error: "unavailable", detail: "Wartungsarbeiten." },
        { status: 503 },
      ),
    ),
  );
  // Everything but the account, on which the whole app stands (`AuthGate`).
  await act(() =>
    queryClient.refetchQueries({
      type: "active",
      predicate: (query) => query.queryKey[0] !== "me",
    }),
  );

  expect(shown).toBeInTheDocument();
});
