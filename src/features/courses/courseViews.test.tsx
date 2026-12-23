import { fireEvent, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  MOCK_COURSE_ID,
  MOCK_DONE_COURSE_ID,
  MOCK_SHORT_COURSE_ID,
  resetCourses,
  seedCompletedRun,
  seedCourseRun,
} from "@/mocks/courses";
import { MOCK_PLATFORM_URL } from "@/platform/browser";
import { accentButtons } from "@/test/accent";
import { mockServer, renderApp } from "@/test/renderApp";

beforeAll(() => mockServer.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  mockServer.resetHandlers();
  mockServer.events.removeAllListeners();
  resetCourses();
  vi.restoreAllMocks();
});
afterAll(() => mockServer.close());

const COURSE_PATH = `/kurse/${MOCK_COURSE_ID}`;

/** The JSON bodies the app sends to a path ending in `suffix`, in order. */
function recordBodies(suffix: string) {
  const bodies: unknown[] = [];
  mockServer.events.on("request:start", async ({ request }) => {
    if (request.method === "POST" && new URL(request.url).pathname.endsWith(suffix)) {
      bodies.push(await request.clone().json());
    }
  });
  return bodies;
}

async function heading(name: string) {
  return screen.findByRole("heading", { name, level: 1 });
}

describe("Kurse: the views of a course", () => {
  it("offers Lernende and Mein Lernweg only when the person has begun the course", async () => {
    await renderApp({ path: COURSE_PATH });
    await heading("Wissenschaftliches Arbeiten");
    expect(screen.queryByRole("tab", { name: "Lernende" })).not.toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "Mein Lernweg" })).not.toBeInTheDocument();
  });

  it("shows no tabs for a course that switches both views off", async () => {
    await renderApp({ path: `/kurse/${MOCK_SHORT_COURSE_ID}` });
    await heading("Datenschutz im Studium");
    expect(screen.queryByRole("tablist", { name: /^Ansichten von/ })).not.toBeInTheDocument();
  });

  it("switches between the course and the views with tabs, and keeps the view in the address", async () => {
    const user = userEvent.setup();
    seedCourseRun(MOCK_COURSE_ID, "s-quiz", ["s-start"]);
    const { router } = await renderApp({ path: COURSE_PATH });
    await heading("Wissenschaftliches Arbeiten");
    const tabs = await screen.findByRole("tablist", {
      name: "Ansichten von „Wissenschaftliches Arbeiten“",
    });
    expect(within(tabs).getByRole("tab", { name: "Kurs", selected: true })).toBeVisible();

    await user.click(within(tabs).getByRole("tab", { name: "Lernende" }));
    expect(await screen.findByText("Anna Beispiel")).toBeVisible();
    expect(router.state.location.search).toMatchObject({ ansicht: "lernende" });

    await user.click(within(tabs).getByRole("tab", { name: "Mein Lernweg" }));
    expect(await screen.findByText("1 von 6 Schritten erledigt")).toBeVisible();
    expect(router.state.location.search).toMatchObject({ ansicht: "lernweg" });

    await user.click(within(tabs).getByRole("tab", { name: "Kurs" }));
    expect(await screen.findByRole("button", { name: /Fortsetzen/ })).toBeVisible();
  });

  it("opens straight on a view from the address", async () => {
    seedCourseRun(MOCK_COURSE_ID, "s-quiz", ["s-start"]);
    await renderApp({ path: `${COURSE_PATH}?ansicht=lernende` });
    expect(await screen.findByText("Ben Muster")).toBeVisible();
    expect(screen.getByRole("tab", { name: "Lernende", selected: true })).toBeVisible();
  });

  it("falls back to the course when the platform does not offer the view", async () => {
    seedCourseRun(MOCK_SHORT_COURSE_ID, "s-kurz");
    await renderApp({ path: `/kurse/${MOCK_SHORT_COURSE_ID}?ansicht=lernende` });
    await heading("Datenschutz im Studium");
    expect(screen.queryByRole("tablist", { name: /^Ansichten von/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Fortsetzen/ })).toBeVisible();
  });

  it("marks the course language", async () => {
    await renderApp({ path: COURSE_PATH });
    await heading("Wissenschaftliches Arbeiten");
    expect(screen.getByText("Sprache:")).toBeInTheDocument();
    expect(screen.getByText("Deutsch")).toBeVisible();
  });
});

describe("Kurse: Lernende", { timeout: 15000 }, () => {
  it("tells the person once that others see their name, and leaves the choice to them", async () => {
    const user = userEvent.setup();
    const bodies = recordBodies("/learners/notice/");
    seedCourseRun(MOCK_COURSE_ID, "s-quiz", ["s-start"]);
    await renderApp({ path: COURSE_PATH });
    const notice = await screen.findByRole("region", {
      name: "Andere Lernende sehen deinen Namen",
    });
    // The two answers sit in their own row below the text.
    await user.click(within(notice).getByRole("button", { name: "Verstanden" }));
    expect(bodies).toEqual([{ hide: false }]);
    await vi.waitFor(() =>
      expect(
        screen.queryByRole("region", { name: "Andere Lernende sehen deinen Namen" }),
      ).not.toBeInTheDocument(),
    );
  });

  it("does not ask when the list was opened first", async () => {
    const bodies = recordBodies("/learners/notice/");
    seedCourseRun(MOCK_COURSE_ID, "s-quiz", ["s-start"]);
    await renderApp({ path: `${COURSE_PATH}?ansicht=lernende` });
    // Opening the list tells the person already: the platform marks the notice seen.
    expect(await screen.findByText("Anna Beispiel")).toBeVisible();
    expect(
      screen.queryByRole("region", { name: "Andere Lernende sehen deinen Namen" }),
    ).not.toBeInTheDocument();
    expect(bodies).toEqual([]);
  });

  it("sends hide with the notice's second button", async () => {
    const user = userEvent.setup();
    const bodies = recordBodies("/learners/notice/");
    seedCourseRun(MOCK_COURSE_ID, "s-quiz", ["s-start"]);
    await renderApp({ path: COURSE_PATH });
    const notice = await screen.findByRole("region", {
      name: "Andere Lernende sehen deinen Namen",
    });
    await user.click(within(notice).getByRole("button", { name: "Mich ausblenden" }));
    expect(bodies).toEqual([{ hide: true }]);
    await user.click(await screen.findByRole("tab", { name: "Lernende" }));
    expect(await screen.findByText(/Du bist für andere Lernende ausgeblendet/)).toBeVisible();
  });

  it("lists the other learners by name with their initials and nothing else", async () => {
    seedCourseRun(MOCK_COURSE_ID, "s-quiz", ["s-start"]);
    await renderApp({ path: `${COURSE_PATH}?ansicht=lernende` });
    const list = await screen.findByRole("list", { name: "Im Kurs" });
    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(3);
    expect(within(items[0] as HTMLElement).getByText("Anna Beispiel")).toBeVisible();
    expect(within(items[0] as HTMLElement).getByText("AB")).toBeVisible();
    expect(within(items[2] as HTMLElement).getByText("Carla")).toBeVisible();
  });

  it("hides and shows the person again", async () => {
    const user = userEvent.setup();
    const bodies = recordBodies("/learners/visibility/");
    seedCourseRun(MOCK_COURSE_ID, "s-quiz", ["s-start"]);
    await renderApp({ path: `${COURSE_PATH}?ansicht=lernende` });
    await user.click(await screen.findByRole("button", { name: "Mich ausblenden" }));
    expect(await screen.findByText(/Du bist für andere Lernende ausgeblendet/)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Wieder anzeigen" }));
    expect(
      await screen.findByText(/Andere Lernende sehen deinen Namen und deine Initialen/),
    ).toBeVisible();
    expect(bodies).toEqual([{ hidden: true }, { hidden: false }]);
  });

  it("says why when the platform does not show the view", async () => {
    seedCourseRun(MOCK_COURSE_ID, "s-quiz", ["s-start"]);
    mockServer.use(
      http.get(`${MOCK_PLATFORM_URL}/api/v1/courses/:courseId/learners/`, () =>
        HttpResponse.json(
          {
            success: false,
            error: "course_view_unavailable",
            detail: "Diese Ansicht gibt es in diesem Kurs für dich nicht.",
          },
          { status: 404 },
        ),
      ),
    );
    await renderApp({ path: `${COURSE_PATH}?ansicht=lernende` });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Diese Ansicht gibt es in diesem Kurs für dich nicht.",
    );
  });
});

describe("Kurse: Mein Lernweg", () => {
  it("lists the steps with where the person stands and the assessments with their results", async () => {
    seedCourseRun(MOCK_COURSE_ID, "s-quiz", ["s-start"]);
    await renderApp({ path: `${COURSE_PATH}?ansicht=lernweg` });
    expect(await screen.findByText("1 von 6 Schritten erledigt")).toBeVisible();
    const steps = screen.getByRole("list", { name: "Grundlagen" });
    const first = within(steps).getByText("Was ist gute wissenschaftliche Praxis?").closest("li");
    expect(within(first as HTMLElement).getByText("Erledigt")).toBeVisible();
    const current = within(steps).getByText("Teste dein Wissen").closest("li");
    expect(within(current as HTMLElement).getByText("Hier bist du")).toBeVisible();
    // The way is not taken yet: the branch the person did not choose is not listed.
    expect(within(steps).getAllByText("Noch offen").length).toBeGreaterThan(0);
    const table = screen.getAllByRole("table")[0] as HTMLElement;
    expect(within(table).getByRole("columnheader", { name: "Punkte" })).toBeVisible();
    expect(within(table).getAllByText("Nicht bearbeitet").length).toBeGreaterThan(0);
  });

  it("leaves the main action to the course's header", async () => {
    seedCourseRun(MOCK_COURSE_ID, "s-quiz", ["s-start"]);
    await renderApp({ path: `${COURSE_PATH}?ansicht=lernweg` });
    expect(await screen.findByRole("button", { name: "Weiterlernen" })).toBeVisible();
    expect(accentButtons(screen.getByRole("main"))).toEqual([
      screen.getByRole("button", { name: "Fortsetzen" }),
    ]);
  });

  it("counts the checks of a task after the person answers", async () => {
    const user = userEvent.setup();
    seedCourseRun(MOCK_COURSE_ID, "s-quiz", ["s-start"]);
    await renderApp({ path: `${COURSE_PATH}/s-quiz` });
    await heading("Teste dein Wissen");
    const single = screen
      .getByRole("radiogroup", { name: /Wann musst du eine fremde Idee/ })
      .closest("section") as HTMLElement;
    await user.click(
      within(single).getByRole("radio", { name: "Immer, auch bei sinngemäßer Wiedergabe" }),
    );
    await user.click(within(single).getByRole("button", { name: "Antwort prüfen" }));
    await within(single).findByText("Richtig.");
    await user.click(screen.getByRole("button", { name: "Zurück zum Kurs" }));
    await user.click(await screen.findByRole("tab", { name: "Mein Lernweg" }));
    expect(await screen.findByText("1 von 2 Versuchen")).toBeVisible();
  });

  it("opens a step again from the list", async () => {
    const user = userEvent.setup();
    seedCourseRun(MOCK_COURSE_ID, "s-quiz", ["s-start"]);
    await renderApp({ path: `${COURSE_PATH}?ansicht=lernweg` });
    await user.click(
      await screen.findByRole("button", {
        name: "Ansehen: Was ist gute wissenschaftliche Praxis?",
      }),
    );
    expect(await heading("Was ist gute wissenschaftliche Praxis?")).toBeVisible();
  });
});

describe("Kurse: reading a finished course again", () => {
  it("opens the first step with the answers locked and says so", async () => {
    const user = userEvent.setup();
    await renderApp({ path: `/kurse/${MOCK_DONE_COURSE_ID}` });
    await user.click(await screen.findByRole("button", { name: "Noch einmal ansehen" }));
    expect(await heading("Deine Daten, deine Rechte")).toBeVisible();
    expect(
      screen.getByText(
        "Du hast den Kurs abgeschlossen und siehst ihn jetzt zum Nachlesen. Deine Antworten und Ergebnisse bleiben, wie sie waren.",
      ),
    ).toBeVisible();
  });

  it("locks the quiz and shows the stored answer", async () => {
    seedCompletedRun(MOCK_COURSE_ID);
    await renderApp({ path: `${COURSE_PATH}/s-quiz` });
    const group = await screen.findByRole("radiogroup", { name: /Wann musst du eine fremde Idee/ });
    const picked = within(group).getByRole("radio", {
      name: "Immer, auch bei sinngemäßer Wiedergabe",
    });
    expect(picked).toBeChecked();
    expect(picked).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Antwort prüfen" })).not.toBeInTheDocument();
  });

  it("leads a finished run to the first step of its own way", async () => {
    const user = userEvent.setup();
    seedCompletedRun(MOCK_COURSE_ID);
    await renderApp({ path: COURSE_PATH });
    await user.click(await screen.findByRole("button", { name: "Noch einmal ansehen" }));
    expect(await heading("Was ist gute wissenschaftliche Praxis?")).toBeVisible();
  });
});

describe("Kurse: partly right answers", () => {
  it("says which picked options are right and which are not", async () => {
    const user = userEvent.setup();
    seedCourseRun(MOCK_COURSE_ID, "s-quiz", ["s-start"]);
    await renderApp({ path: `${COURSE_PATH}/s-quiz` });
    await heading("Teste dein Wissen");
    const multiple = screen
      .getByRole("group", { name: /Welche Angaben gehören in eine Quellenangabe\?/ })
      .closest("section") as HTMLElement;
    for (const name of ["Autor*in", "Erscheinungsjahr", "Lieblingsfarbe"]) {
      await user.click(within(multiple).getByRole("checkbox", { name }));
    }
    await user.click(within(multiple).getByRole("button", { name: "Antwort prüfen" }));
    expect(await within(multiple).findByText("Teilweise richtig.")).toBeVisible();
    expect(
      within(multiple).getByText("Von deinen Antworten sind richtig: Autor*in, Erscheinungsjahr."),
    ).toBeVisible();
    expect(within(multiple).getByText("Nicht richtig sind: Lieblingsfarbe.")).toBeVisible();
  });

  it("says what is missing when everything picked is right", async () => {
    const user = userEvent.setup();
    seedCourseRun(MOCK_COURSE_ID, "s-quiz", ["s-start"]);
    await renderApp({ path: `${COURSE_PATH}/s-quiz` });
    await heading("Teste dein Wissen");
    const multiple = screen
      .getByRole("group", { name: /Welche Angaben gehören in eine Quellenangabe\?/ })
      .closest("section") as HTMLElement;
    await user.click(within(multiple).getByRole("checkbox", { name: "Autor*in" }));
    await user.click(within(multiple).getByRole("button", { name: "Antwort prüfen" }));
    expect(await within(multiple).findByText("Teilweise richtig.")).toBeVisible();
    expect(
      within(multiple).getByText(
        "Alles, was du gewählt hast, ist richtig, aber es fehlt noch eine Antwort.",
      ),
    ).toBeVisible();
  });
});

describe("Kurse: von vorn beginnen", { timeout: 15000 }, () => {
  it("offers nothing to reset before the person has progress", async () => {
    seedCourseRun(MOCK_COURSE_ID, "s-start");
    await renderApp({ path: COURSE_PATH });
    await heading("Wissenschaftliches Arbeiten");
    expect(screen.queryByRole("button", { name: "Von vorn beginnen" })).not.toBeInTheDocument();
  });

  it("says what goes and what stays, then clears the progress", async () => {
    const user = userEvent.setup();
    seedCourseRun(MOCK_COURSE_ID, "s-quiz", ["s-start"]);
    await renderApp({ path: COURSE_PATH });
    await user.click(await screen.findByRole("button", { name: "Von vorn beginnen" }));
    fireEvent.click(await screen.findByRole("button", { name: "Fortschritt zurücksetzen …" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Fortschritt zurücksetzen" });
    expect(within(dialog).getByText("Das wird gelöscht")).toBeVisible();
    expect(within(dialog).getByText("Das bleibt")).toBeVisible();
    expect(
      within(dialog).getByText(/In der Abschlussprüfung bekommst du alle Versuche zurück/),
    ).toBeVisible();
    await user.click(
      await within(dialog).findByRole("button", { name: "Fortschritt zurücksetzen" }),
    );
    // After the reset the course stands at its first step again.
    await vi.waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(await screen.findByText("0 von 6 Schritten gesehen")).toBeVisible();
  });

  it("keeps everything when the person says no", async () => {
    const user = userEvent.setup();
    const bodies = recordBodies("/reset/");
    seedCourseRun(MOCK_COURSE_ID, "s-quiz", ["s-start"]);
    await renderApp({ path: COURSE_PATH });
    await user.click(await screen.findByRole("button", { name: "Von vorn beginnen" }));
    fireEvent.click(await screen.findByRole("button", { name: "Fortschritt zurücksetzen …" }));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByText("Abbrechen", { selector: "button" }));
    expect(bodies).toEqual([]);
    expect(await screen.findByText("1 von 6 Schritten gesehen")).toBeVisible();
  });
});
