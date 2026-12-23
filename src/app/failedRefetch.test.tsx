/**
 * Queries load again in the background. A dropped connection then takes
 * nothing off the screen: not the list being read, not the form being
 * filled in. A load the person asked for says that it failed.
 */
import { act, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getResponse, HttpResponse, http } from "msw";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { queryKeys } from "@/app/queryClient";
import { MOCK_COURSE_ID, resetCourses, seedCourseRun } from "@/mocks/courses";
import { clientConfig } from "@/mocks/fixtures";
import { MOCK_DECK_ID, resetFlashcards } from "@/mocks/flashcards";
import { createHandlers } from "@/mocks/handlers";
import { learningStateFixture } from "@/mocks/learning";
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

const unavailable = () =>
  HttpResponse.json(
    { success: false, error: "unavailable", detail: "Wartungsarbeiten." },
    { status: 503 },
  );

/** From now on nothing can be loaded from the platform. */
function failLoads() {
  mockServer.use(http.get(`${MOCK_PLATFORM_URL}/api/v1/*`, unavailable));
}

/** TanStack Query tells the views in a timer of its own, after the refetch has settled. */
const rendered = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));

/** The list at `path` goes on after its first page, and the next one cannot be loaded. */
function failNextPage(path: string) {
  const platform = createHandlers({ frameDelayMs: 0 });
  mockServer.use(
    http.get(`${MOCK_PLATFORM_URL}/api/v1/${path}`, async ({ request }) => {
      if (new URL(request.url).searchParams.get("offset") !== "0") return unavailable();
      const first = await getResponse(platform, request);
      return HttpResponse.json({ ...(await first?.json()), total: 999 });
    }),
  );
}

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
  ["Posteingang", "/inbox", list("Deine Nachrichten")],
  ["a message", "/inbox?m=m-4", () => screen.findByRole("heading", { level: 1 })],
  ["the flashcard decks", "/karteikarten", list("Deine Stapel")],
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

  failLoads();
  // Everything but the account, on which the whole app stands (`AuthGate`).
  await act(() =>
    queryClient.refetchQueries({
      type: "active",
      predicate: (query) => query.queryKey[0] !== "me",
    }),
  );
  await rendered();

  expect(shown).toBeInTheDocument();
});

it.each([
  ["/chats", /^Chats sind bei .* nicht eingeschaltet/],
  ["/inbox", /^Nachrichten sind auf .* ausgeschaltet/],
  ["/apps", /^Apps sind auf .* ausgeschaltet/],
  ["/kurse", /^Kurse sind auf .* ausgeschaltet/],
  ["/karteikarten", /^Lernkarten sind auf .* ausgeschaltet/],
  ["/meetings", /^Die Meeting-Aufnahme ist auf .* ausgeschaltet/],
])(
  "goes on saying that %s is switched off when that cannot be asked again",
  async (path, notice) => {
    mockServer.use(
      http.get(`${MOCK_PLATFORM_URL}/api/v1/client/config/`, () =>
        HttpResponse.json({ ...clientConfig, features: { desktop_enabled: true } }),
      ),
    );
    const { queryClient } = await renderApp({ path });
    const shown = await screen.findByText(notice);

    failLoads();
    await act(() => queryClient.refetchQueries({ queryKey: queryKeys.clientConfig }));
    await rendered();

    expect(queryClient.getQueryState(queryKeys.clientConfig)?.status).toBe("error");
    expect(shown).toBeInTheDocument();
  },
);

it("says that more chats could not be loaded, and keeps those that are there", async () => {
  failNextPage("conversations/");
  const user = userEvent.setup();
  await renderApp({ path: "/chats" });
  const chat = await screen.findByRole("link", { name: /Gliederung Projektbericht/ });

  await user.click(screen.getByRole("button", { name: "Weitere laden" }));

  expect(await screen.findByRole("alert")).toHaveTextContent("Wartungsarbeiten.");
  expect(chat).toBeVisible();
});

it("says that more folders could not be loaded, and keeps those that are there", async () => {
  failNextPage("folders/");
  const user = userEvent.setup();
  await renderApp({ path: "/editor" });
  await user.click(await screen.findByRole("button", { name: "Öffnen" }));
  await user.click(
    await screen.findByRole("menuitem", { name: "Aus einem Ordner auf der Plattform …" }),
  );
  // Under jsdom an open Fluent dialog can be marked aria-hidden (see editor.test.tsx).
  const dialog = within(await screen.findByRole("dialog", { hidden: true }));
  const folder = await dialog.findByRole("button", { name: /Seminar Medienbildung/, hidden: true });

  await user.click(dialog.getByRole("button", { name: "Weitere laden", hidden: true }));

  expect(await dialog.findByRole("alert", { hidden: true })).toHaveTextContent("Wartungsarbeiten.");
  expect(folder).toBeInTheDocument();
});

it("says that the next flashcards did not load, and shows no rated one again", async () => {
  const user = userEvent.setup();
  await renderApp({ path: `/karteikarten?deck=${MOCK_DECK_ID}` });
  await screen.findByText("Mitochondrien");

  failLoads();
  for (const card of [1, 2, 3]) {
    await screen.findByRole("region", { name: `Karte ${card} von 3` });
    await user.keyboard(" ");
    await user.keyboard("4");
  }

  expect(await screen.findByRole("alert")).toHaveTextContent("Wartungsarbeiten.");
  expect(screen.queryByText("Mitochondrien")).not.toBeInTheDocument();
});

it("says that it could not check whether the Lernbegleitung is set up by now", async () => {
  mockServer.use(
    http.get(`${MOCK_PLATFORM_URL}/api/v1/assistants/learning_assistant/`, () =>
      HttpResponse.json({ ...learningStateFixture(), set_up: false, name: "" }),
    ),
  );
  const user = userEvent.setup();
  await renderApp({ path: "/lernen" });
  const check = await screen.findByRole("button", { name: "Erneut prüfen" });

  failLoads();
  await user.click(check);

  expect(await screen.findByRole("alert")).toHaveTextContent("Wartungsarbeiten.");
  expect(check).toBeVisible();
  expect(screen.getByRole("button", { name: "Im Browser einrichten" })).toBeVisible();
});
