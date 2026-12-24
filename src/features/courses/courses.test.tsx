import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  MOCK_COURSE_ID,
  MOCK_DONE_COURSE_ID,
  MOCK_SHORT_COURSE_ID,
  resetCourses,
  seedCourseRun,
  seedNewerVersion,
} from "@/mocks/courses";
import { clientConfig } from "@/mocks/fixtures";
import { MOCK_COURSE_DECK_ID } from "@/mocks/flashcards";
import { STORE_KEYS } from "@/platform/bridge";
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

const API = `${MOCK_PLATFORM_URL}/api/v1/courses`;
const COURSE_PATH = `/kurse/${MOCK_COURSE_ID}`;

function atStep(stepId: string, seen: string[] = []) {
  seedCourseRun(MOCK_COURSE_ID, stepId, seen);
  return renderApp({ path: `${COURSE_PATH}/${stepId}` });
}

function withConfig(courses: boolean) {
  mockServer.use(
    http.get(`${MOCK_PLATFORM_URL}/api/v1/client/config/`, () =>
      HttpResponse.json({ ...clientConfig, features: { ...clientConfig.features, courses } }),
    ),
  );
}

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

/** Opens „Von vorn beginnen“ and presses one of its buttons, then confirms in the dialog that follows. */
async function restartWith(user: ReturnType<typeof userEvent.setup>, label: string) {
  await user.click(await screen.findByRole("button", { name: "Von vorn beginnen" }));
  // The panel is still opening: a plain click does not wait for its animation to end.
  fireEvent.click(await screen.findByRole("button", { name: label }));
  const dialog = await screen.findByRole("alertdialog", { name: label });
  // The dialog is still opening: a plain click does not wait for its animation to end.
  fireEvent.click(within(dialog).getByText(label, { selector: "button" }));
}

async function heading(name: string) {
  return screen.findByRole("heading", { name, level: 1 });
}

describe("Kurse: the list", () => {
  it("lists the courses with their level, length and where the person stands", async () => {
    await renderApp({ path: "/kurse" });
    const list = await screen.findByRole("list", { name: "Deine Kurse" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(3);

    const science = within(list).getByRole("region", { name: "Wissenschaftliches Arbeiten" });
    expect(within(science).getByText("Einführung")).toBeVisible();
    expect(within(science).getByText("45 Min.")).toBeVisible();
    expect(within(science).getByText("Noch nicht begonnen")).toBeVisible();
    const view = within(science).getByRole("button");
    expect(view).toHaveTextContent("Ansehen");
    expect(view).toHaveAccessibleName("Ansehen: Wissenschaftliches Arbeiten");

    const methods = within(list).getByRole("region", { name: "Methoden I" });
    expect(within(methods).getByText("Abgeschlossen")).toBeVisible();
    expect(within(methods).getByRole("button")).toHaveTextContent("Ansehen");
    expect(within(methods).getByRole("button")).toHaveAccessibleName("Ansehen: Methoden I");

    const privacy = within(list).getByRole("region", { name: "Datenschutz im Studium" });
    expect(within(privacy).queryByText("Min.", { exact: false })).not.toBeInTheDocument();
  });

  it("shows the progress of a course in the app", async () => {
    seedCourseRun(MOCK_COURSE_ID, "s-quiz", ["s-start"]);
    await renderApp({ path: "/kurse" });
    const card = await screen.findByRole("region", { name: "Wissenschaftliches Arbeiten" });
    expect(within(card).getByText("1 von 6 Schritten gesehen")).toBeVisible();
    expect(within(card).getByRole("progressbar")).toHaveAccessibleName("1 von 6 Schritten gesehen");
    const resume = within(card).getByRole("button");
    expect(resume).toHaveTextContent("Fortsetzen");
    expect(resume).toHaveAccessibleName("Fortsetzen: Wissenschaftliches Arbeiten");
  });

  it("opens a course from the list", async () => {
    const user = userEvent.setup();
    const { router } = await renderApp({ path: "/kurse" });
    await user.click(
      await screen.findByRole("button", { name: "Ansehen: Wissenschaftliches Arbeiten" }),
    );
    expect(await heading("Wissenschaftliches Arbeiten")).toBeVisible();
    expect(router.state.location.pathname).toBe(COURSE_PATH);
  });

  it("says so when there are no courses", async () => {
    mockServer.use(http.get(`${API}/`, () => HttpResponse.json({ success: true, courses: [] })));
    await renderApp({ path: "/kurse" });
    expect(await screen.findByText("Noch keine Kurse")).toBeVisible();
  });

  it("says so when the platform answers courses_disabled", async () => {
    mockServer.use(
      http.get(`${API}/`, () =>
        HttpResponse.json(
          { success: false, error: "courses_disabled", detail: "Kurse sind ausgeschaltet." },
          { status: 403 },
        ),
      ),
    );
    await renderApp({ path: "/kurse" });
    expect(await screen.findByText("Kurse sind auf dieser Plattform ausgeschaltet.")).toBeVisible();
  });

  it("shows the server's reason when the list fails", async () => {
    mockServer.use(
      http.get(`${API}/`, () =>
        HttpResponse.json(
          { success: false, error: "server_error", detail: "Gerade nicht erreichbar." },
          { status: 500 },
        ),
      ),
    );
    await renderApp({ path: "/kurse" });
    expect(await screen.findByRole("alert")).toHaveTextContent("Gerade nicht erreichbar.");
  });
});

describe("Kurse: the navigation", () => {
  it("offers „Kurse“ while the switch is on and opens the list", async () => {
    const user = userEvent.setup();
    const { router } = await renderApp({ path: "/" });
    const nav = await screen.findByRole("navigation", { name: "Hauptnavigation" });
    await user.click(await within(nav).findByRole("tab", { name: "Kurse" }));
    expect(await screen.findByRole("list", { name: "Deine Kurse" })).toBeVisible();
    expect(router.state.location.pathname).toBe("/kurse");
    expect(within(nav).getByRole("tab", { name: "Kurse" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("keeps „Kurse“ selected inside a course", async () => {
    await renderApp({ path: COURSE_PATH });
    const nav = await screen.findByRole("navigation", { name: "Hauptnavigation" });
    expect(await within(nav).findByRole("tab", { name: "Kurse" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("hides „Kurse“ while the switch is off", async () => {
    withConfig(false);
    await renderApp({ path: "/" });
    const nav = await screen.findByRole("navigation", { name: "Hauptnavigation" });
    await within(nav).findByRole("tab", { name: "Start" });
    expect(within(nav).queryByRole("tab", { name: "Kurse" })).not.toBeInTheDocument();
  });

  it("says so when the switch is off and a course is opened", async () => {
    withConfig(false);
    await renderApp({ path: COURSE_PATH });
    expect(await screen.findByText("Kurse sind auf UniAiKit (Mock) ausgeschaltet.")).toBeVisible();
  });
});

describe("Kurse: a course", () => {
  it("shows the outline and offers to begin before the first start", async () => {
    await renderApp({ path: COURSE_PATH });
    expect(await heading("Wissenschaftliches Arbeiten")).toBeVisible();
    expect(screen.getByText("Quellen finden, belegen und ehrlich damit umgehen.")).toBeVisible();
    expect(screen.getByText("Beginne den Kurs, dann öffnen sich die Schritte.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Kurs beginnen" })).toBeVisible();

    const outline = screen.getByRole("region", { name: "Inhalt" });
    expect(within(outline).getByRole("heading", { name: "Grundlagen", level: 3 })).toBeVisible();
    expect(within(outline).getAllByText("Abschlussprüfung")).toHaveLength(2);
    // No step is open yet, so none is a button.
    expect(within(outline).queryByRole("button")).not.toBeInTheDocument();
    expect(within(outline).getByText(/Teste dein Wissen/)).toBeVisible();
  });

  it("begins the course and opens its first step", async () => {
    const user = userEvent.setup();
    const bodies = recordBodies("/enrollment/");
    const { router } = await renderApp({ path: COURSE_PATH });
    await user.click(await screen.findByRole("button", { name: "Kurs beginnen" }));
    expect(await heading("Was ist gute wissenschaftliche Praxis?")).toBeVisible();
    expect(router.state.location.pathname).toBe(`${COURSE_PATH}/s-start`);
    expect(bodies).toEqual([{}]);
  });

  it("resumes where the platform says the run goes on", async () => {
    const user = userEvent.setup();
    seedCourseRun(MOCK_COURSE_ID, "s-quiz", ["s-start"]);
    const { router } = await renderApp({ path: COURSE_PATH });
    expect(await screen.findByText("1 von 6 Schritten gesehen")).toBeVisible();
    const outline = screen.getByRole("region", { name: "Inhalt" });
    expect(
      within(outline).getByRole("button", { name: /Was ist gute wissenschaftliche Praxis/ }),
    ).toBeVisible();
    expect(within(outline).getByRole("button", { name: /Teste dein Wissen/ })).toHaveAttribute(
      "aria-current",
      "step",
    );

    await user.click(screen.getByRole("button", { name: "Fortsetzen" }));
    expect(await heading("Teste dein Wissen")).toBeVisible();
    expect(router.state.location.pathname).toBe(`${COURSE_PATH}/s-quiz`);
  });

  it("opens an earlier step from the outline", async () => {
    const user = userEvent.setup();
    seedCourseRun(MOCK_COURSE_ID, "s-quiz", ["s-start"]);
    await renderApp({ path: COURSE_PATH });
    await user.click(
      await screen.findByRole("button", { name: /Was ist gute wissenschaftliche Praxis/ }),
    );
    expect(await heading("Was ist gute wissenschaftliche Praxis?")).toBeVisible();
  });

  it("shows a finished course with its certificate and takes it again on request", async () => {
    const user = userEvent.setup();
    const bodies = recordBodies("/enrollment/");
    const result = await renderApp({ path: `/kurse/${MOCK_DONE_COURSE_ID}` });
    const openExternal = vi.spyOn(result.services.bridge, "openExternal").mockResolvedValue();
    expect(
      await screen.findByRole("heading", {
        name: "Gut gemacht, du hast den Kurs abgeschlossen.",
        level: 2,
      }),
    ).toBeVisible();
    expect(screen.getByText("Erreicht: 90 % der Punkte")).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Zertifikat im Browser öffnen" }));
    expect(openExternal).toHaveBeenCalledWith(
      `${MOCK_PLATFORM_URL}/user/courses/${MOCK_DONE_COURSE_ID}/certificate/`,
    );

    await restartWith(user, "Erneut absolvieren");
    expect(await heading("Deine Daten, deine Rechte")).toBeVisible();
    expect(bodies).toEqual([{ retake: true }]);
  }, 15000);

  it("opens the course on the web", async () => {
    const user = userEvent.setup();
    const result = await renderApp({ path: COURSE_PATH });
    const openExternal = vi.spyOn(result.services.bridge, "openExternal").mockResolvedValue();
    await user.click(await screen.findByRole("button", { name: "Im Browser öffnen" }));
    expect(openExternal).toHaveBeenCalledWith(
      `${MOCK_PLATFORM_URL}/user/content/courses/${MOCK_COURSE_ID}/`,
    );
  });

  it("shows the server's reason for a course it cannot open", async () => {
    await renderApp({ path: "/kurse/gibt-es-nicht" });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Diesen Kurs gibt es nicht oder du darfst ihn nicht öffnen.",
    );
    expect(screen.getByRole("button", { name: "Zurück zu den Kursen" })).toBeVisible();
  });

  it("lists the results where the course offers them", async () => {
    const user = userEvent.setup();
    seedCourseRun(MOCK_COURSE_ID, "s-cloze", ["s-start", "s-quiz"]);
    await renderApp({ path: COURSE_PATH });
    await user.click(await screen.findByRole("button", { name: "Ergebnisse anzeigen" }));
    const list = await screen.findByRole("list", { name: "Ergebnisse" });
    expect(within(list).getAllByRole("listitem").length).toBeGreaterThan(3);
    expect(within(list).getAllByText(/noch nicht bearbeitet/).length).toBeGreaterThan(0);
  });
});

describe("Kurse: a step", () => {
  it("shows the blocks and moves focus to the step's title", async () => {
    await atStep("s-start");
    const title = await heading("Was ist gute wissenschaftliche Praxis?");
    await waitFor(() => expect(title).toHaveFocus());
    expect(screen.getByText("Schritt 1 von 6", { exact: false })).toBeVisible();
    expect(screen.getByRole("progressbar", { name: "Schritt 1 von 6" })).toBeVisible();

    const blocks = screen.getByRole("list", { name: "Inhalte dieses Schritts" });
    expect(within(blocks).getByText("sorgfältig")).toBeVisible();
    // The callout names its tone when the author gave no title.
    expect(within(blocks).getByText("Tipp")).toBeVisible();
    expect(within(blocks).getByText("früh")).toBeVisible();
    expect(
      await within(blocks).findByRole("img", {
        name: "Ein Diagramm vom Weg einer Hypothese zur Veröffentlichung",
      }),
    ).toBeVisible();
    expect(within(blocks).getByText("Vom Einfall zur Veröffentlichung")).toBeVisible();
  });

  it("loads a video when asked and offers its transcript", async () => {
    const user = userEvent.setup();
    const { container } = await atStep("s-start");
    await heading("Was ist gute wissenschaftliche Praxis?");
    expect(container.querySelector("video")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Video laden: Zitieren in drei Minuten" }));
    await waitFor(() => expect(container.querySelector("video")).not.toBeNull());
    expect(container.querySelector("video")).toHaveAccessibleName("Zitieren in drei Minuten");
    await user.click(screen.getByText("Transkript"));
    expect(screen.getByText("wie")).toBeVisible();
  });

  it("goes on with Weiter and back with Zurück", async () => {
    const user = userEvent.setup();
    const { router } = await atStep("s-start");
    await heading("Was ist gute wissenschaftliche Praxis?");
    expect(screen.queryByRole("button", { name: "Zurück" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Weiter" }));
    expect(await heading("Teste dein Wissen")).toBeVisible();
    expect(router.state.location.pathname).toBe(`${COURSE_PATH}/s-quiz`);
    await user.click(screen.getByRole("button", { name: "Zurück" }));
    expect(await heading("Was ist gute wissenschaftliche Praxis?")).toBeVisible();
  });

  it("returns to the course page", async () => {
    const user = userEvent.setup();
    await atStep("s-start");
    await heading("Was ist gute wissenschaftliche Praxis?");
    await user.click(screen.getByRole("button", { name: "Zurück zum Kurs" }));
    expect(await heading("Wissenschaftliches Arbeiten")).toBeVisible();
  });

  it("explains a step that is not on the person's way", async () => {
    seedCourseRun(MOCK_COURSE_ID, "s-start");
    await renderApp({ path: `${COURSE_PATH}/s-final` });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Dieser Schritt liegt noch nicht auf deinem Weg.",
    );
    expect(screen.getByRole("button", { name: "Zurück zum Kurs" })).toBeVisible();
  });

  it("explains a course that was not started", async () => {
    await renderApp({ path: `${COURSE_PATH}/s-start` });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Beginne den Kurs, bevor du einen Schritt öffnest.",
    );
  });

  it("opens a block the app does not show in the browser", async () => {
    const user = userEvent.setup();
    const result = await atStep("s-essay", ["s-start"]);
    const openExternal = vi.spyOn(result.services.bridge, "openExternal").mockResolvedValue();
    await heading("Schreibe eine Reflexion");
    const interview = (await screen.findByText("Diesen Teil machst du im Browser.")).closest(
      "section",
    ) as HTMLElement;
    // The model's notice comes with the block.
    expect(within(interview).getByText("Das Modell führt das Gespräch mit dir.")).toBeVisible();
    await user.click(within(interview).getByRole("button", { name: "Im Browser öffnen" }));
    expect(openExternal).toHaveBeenCalledWith(
      `${MOCK_PLATFORM_URL}/user/content/courses/${MOCK_COURSE_ID}/steps/s-essay/`,
    );
  });
});

describe("Kurse: quiz questions", () => {
  it("refuses Weiter until the required questions are answered and marks them", async () => {
    const user = userEvent.setup();
    await atStep("s-quiz", ["s-start"]);
    await heading("Teste dein Wissen");
    await user.click(screen.getByRole("button", { name: "Weiter" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Dieser Schritt ist noch nicht fertig");
    expect(alert).toHaveTextContent("Bearbeite zuerst die offenen Aufgaben dieses Schritts.");
    expect(screen.getAllByText("Noch offen")).toHaveLength(2);
  });

  it("sends the answer, shows the platform's verdict and allows another try", async () => {
    const user = userEvent.setup();
    const bodies = recordBodies("/answer/");
    await atStep("s-quiz", ["s-start"]);
    await heading("Teste dein Wissen");
    const single = screen
      .getByRole("radiogroup", { name: /Wann musst du eine fremde Idee kenntlich machen\?/ })
      .closest("section") as HTMLElement;

    // Nothing to send before an answer is given.
    expect(within(single).getByRole("button", { name: "Antwort prüfen" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await user.click(within(single).getByRole("radio", { name: "Nur bei wörtlichen Zitaten" }));
    await user.click(within(single).getByRole("button", { name: "Antwort prüfen" }));
    expect(await within(single).findByText("Das stimmt noch nicht.")).toBeVisible();
    expect(within(single).getByText("1 von 1 Punkten".replace("1 von 1", "0 von 1"))).toBeVisible();
    expect(within(single).getByText("Noch 1 Versuch")).toBeVisible();
    expect(
      within(single).getByText(
        "„Nur bei wörtlichen Zitaten“: Auch eine Paraphrase braucht einen Beleg.",
      ),
    ).toBeVisible();
    expect(bodies).toEqual([{ answer: "o1" }]);

    await user.click(
      within(single).getByRole("radio", { name: "Immer, auch bei sinngemäßer Wiedergabe" }),
    );
    await user.click(within(single).getByRole("button", { name: "Noch einmal prüfen" }));
    expect(await within(single).findByText("Richtig.")).toBeVisible();
    expect(within(single).getByText("Auch eine Paraphrase braucht einen Beleg.")).toBeVisible();
    // Right: the answer rests.
    expect(within(single).queryByRole("button", { name: /prüfen/ })).not.toBeInTheDocument();
    expect(
      within(single).getByRole("radio", { name: "Nur bei wörtlichen Zitaten" }),
    ).toBeDisabled();
  });

  it("shows the solution once the attempts are used", async () => {
    const user = userEvent.setup();
    await atStep("s-quiz", ["s-start"]);
    await heading("Teste dein Wissen");
    const single = screen
      .getByRole("radiogroup", { name: /Wann musst du eine fremde Idee/ })
      .closest("section") as HTMLElement;
    await user.click(
      within(single).getByRole("radio", { name: "Nie, wenn sie allgemein bekannt ist" }),
    );
    await user.click(within(single).getByRole("button", { name: "Antwort prüfen" }));
    await within(single).findByText("Noch 1 Versuch");
    await user.click(within(single).getByRole("button", { name: "Noch einmal prüfen" }));
    expect(await within(single).findByText("Du hast alle Versuche genutzt.")).toBeVisible();
    expect(within(single).getByText("Richtig wäre:")).toBeVisible();
    expect(
      within(single).getByText("Immer, auch bei sinngemäßer Wiedergabe", { selector: "li" }),
    ).toBeVisible();
    expect(within(single).queryByRole("button", { name: /prüfen/ })).not.toBeInTheDocument();
  });

  it("answers multiple choice and true or false, then goes on", async () => {
    const user = userEvent.setup();
    const bodies = recordBodies("/answer/");
    await atStep("s-quiz", ["s-start"]);
    await heading("Teste dein Wissen");

    const single = screen
      .getByRole("radiogroup", { name: /Wann musst du eine fremde Idee/ })
      .closest("section") as HTMLElement;
    await user.click(
      within(single).getByRole("radio", { name: "Immer, auch bei sinngemäßer Wiedergabe" }),
    );
    await user.click(within(single).getByRole("button", { name: "Antwort prüfen" }));
    await within(single).findByText("Richtig.");

    const multiple = screen
      .getByRole("group", { name: /Welche Angaben gehören in eine Quellenangabe\?/ })
      .closest("section") as HTMLElement;
    await user.click(within(multiple).getByRole("checkbox", { name: "Autor*in" }));
    await user.click(within(multiple).getByRole("checkbox", { name: "Erscheinungsjahr" }));
    await user.click(within(multiple).getByRole("button", { name: "Antwort prüfen" }));
    await within(multiple).findByText("Richtig.");

    const trueFalse = screen
      .getByRole("radiogroup", { name: /Eine Quelle aus dem Internet/ })
      .closest("section") as HTMLElement;
    await user.click(within(trueFalse).getByRole("radio", { name: "Falsch" }));
    await user.click(within(trueFalse).getByRole("button", { name: "Antwort prüfen" }));
    await within(trueFalse).findByText("Richtig.");
    expect(bodies).toEqual([{ answer: "o2" }, { answer: ["m1", "m2"] }, { answer: false }]);

    await user.click(screen.getByRole("button", { name: "Weiter" }));
    expect(await heading("Lücken füllen und ordnen")).toBeVisible();
  });

  it("clears the mark of a question once it is answered", async () => {
    const user = userEvent.setup();
    await atStep("s-quiz", ["s-start"]);
    await heading("Teste dein Wissen");
    await user.click(screen.getByRole("button", { name: "Weiter" }));
    await screen.findByRole("alert");
    expect(screen.getAllByText("Noch offen")).toHaveLength(2);

    const multiple = screen
      .getByRole("group", { name: /Welche Angaben gehören/ })
      .closest("section") as HTMLElement;
    await user.click(within(multiple).getByRole("checkbox", { name: "Autor*in" }));
    await user.click(within(multiple).getByRole("button", { name: "Antwort prüfen" }));
    await within(multiple).findByText(/Teilweise richtig|Das stimmt noch nicht|Richtig/);
    expect(screen.getAllByText("Noch offen")).toHaveLength(1);
  });

  it("types a short answer, fills gaps and orders entries with the keyboard", async () => {
    const user = userEvent.setup();
    const bodies = recordBodies("/answer/");
    await atStep("s-cloze", ["s-start", "s-quiz"]);
    await heading("Lücken füllen und ordnen");

    const textEntry = screen
      .getByRole("textbox", { name: /Wie heißt die Kurzform/ })
      .closest("section") as HTMLElement;
    await user.type(within(textEntry).getByRole("textbox"), "ET AL.");
    await user.click(within(textEntry).getByRole("button", { name: "Antwort prüfen" }));
    await within(textEntry).findByText("Richtig.");
    expect(within(textEntry).getByRole("textbox")).toBeDisabled();

    const cloze = screen
      .getByRole("textbox", { name: "Lücke 1" })
      .closest("section") as HTMLElement;
    await user.type(within(cloze).getByRole("textbox", { name: "Lücke 1" }), "Abstract");
    await user.selectOptions(
      within(cloze).getByRole("combobox", { name: "Lücke 2" }),
      "Einleitung",
    );
    await user.click(within(cloze).getByRole("button", { name: "Antwort prüfen" }));
    expect(await within(cloze).findByText("Teilweise richtig.")).toBeVisible();
    // Which gap was right is said in words too, not only by an icon.
    expect(within(cloze).getByText("Lücke 1: richtig")).toBeInTheDocument();
    expect(within(cloze).getByText("Lücke 2: falsch")).toBeInTheDocument();

    const ordering = screen.getByRole("list", {
      name: /Reihenfolge einer Recherche|Bringe die Schritte/,
    });
    const items = () =>
      within(ordering)
        .getAllByRole("listitem")
        .map((item) => item.textContent);
    expect(items()).toEqual(["Quellen auswerten", "Fragestellung klären", "Literatur suchen"]);
    const up = within(ordering).getByRole("button", { name: "„Fragestellung klären“ nach oben" });
    up.focus();
    await user.keyboard("{Enter}");
    expect(items()[0]).toBe("Fragestellung klären");
    expect(
      screen.getByText("„Fragestellung klären“ steht jetzt an Position 1 von 3"),
    ).toBeInTheDocument();
    // The focus stays with the entry that moved.
    await waitFor(() =>
      expect(
        within(ordering).getByRole("button", { name: "„Fragestellung klären“ nach unten" }),
      ).toHaveFocus(),
    );
    await user.click(
      within(ordering).getByRole("button", { name: "„Quellen auswerten“ nach unten" }),
    );
    await user.click(
      within(ordering).getByRole("button", { name: "„Quellen auswerten“ nach unten" }),
    );
    expect(items()).toEqual(["Fragestellung klären", "Literatur suchen", "Quellen auswerten"]);
    const section = ordering.closest("section") as HTMLElement;
    await user.click(within(section).getByRole("button", { name: "Antwort prüfen" }));
    expect(await within(section).findByText("Richtig.")).toBeVisible();
    expect(bodies).toEqual([
      { answer: "ET AL." },
      { answer: { "luecke-1": "Abstract", "luecke-2": "Einleitung" } },
      { answer: ["r1", "r2", "r3"] },
    ]);
  });

  it("shows the server's reason when an answer is refused", async () => {
    const user = userEvent.setup();
    await atStep("s-quiz", ["s-start"]);
    await heading("Teste dein Wissen");
    mockServer.use(
      http.post(`${API}/:courseId/steps/:stepId/blocks/:blockId/answer/`, () =>
        HttpResponse.json(
          { success: false, error: "attempts_used", detail: "Du hast alle Versuche genutzt." },
          { status: 409 },
        ),
      ),
    );
    const trueFalse = screen
      .getByRole("radiogroup", { name: /Eine Quelle aus dem Internet/ })
      .closest("section") as HTMLElement;
    await user.click(within(trueFalse).getByRole("radio", { name: "Richtig" }));
    await user.click(within(trueFalse).getByRole("button", { name: "Antwort prüfen" }));
    expect(await within(trueFalse).findByRole("alert")).toHaveTextContent(
      "Du hast alle Versuche genutzt.",
    );
  });
});

describe("Kurse: choosing a way and the essay", () => {
  it("sends the pick with Weiter and follows the way the platform leads", async () => {
    const user = userEvent.setup();
    const bodies = recordBodies("/next/");
    await atStep("s-way", ["s-start", "s-quiz", "s-cloze"]);
    await heading("Wähle deinen Weg");

    // The pick is required: without it the platform refuses.
    await user.click(screen.getByRole("button", { name: "Weiter" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("noch nicht fertig");
    expect(screen.getByText("Noch offen")).toBeVisible();

    const group = screen.getByRole("radiogroup", { name: "Wie möchtest du weitermachen?" });
    const rules = within(group).getByRole("radio", { name: "Mit Regeln" });
    expect(rules).toHaveAccessibleDescription("Kurz und systematisch.");
    await user.click(rules);
    await user.click(screen.getByRole("button", { name: "Weiter" }));
    expect(await heading("Die Regeln im Überblick")).toBeVisible();
    expect(bodies.at(-1)).toEqual({ picks: { "b-choice": "c-b" } });
  });

  it("shows the lines the model's block must carry and hands in an essay", async () => {
    const user = userEvent.setup();
    const bodies = recordBodies("/answer/");
    await atStep("s-essay", ["s-start"]);
    await heading("Schreibe eine Reflexion");
    const essay = screen
      .getByRole("textbox", { name: "Deine Antwort" })
      .closest("section") as HTMLElement;
    expect(within(essay).getByText("Hinweis zur KI-Nutzung")).toBeVisible();
    expect(
      within(essay).getByText("Das Modell bewertet deine Antwort. Es kann Fehler machen."),
    ).toBeVisible();
    expect(
      within(essay).getByText("0 Wörter · mindestens 5 Wörter · höchstens 200 Wörter"),
    ).toBeVisible();
    await user.click(within(essay).getByText("Bewertungsraster"));
    expect(within(essay).getByText("Vollständig")).toBeVisible();

    const field = within(essay).getByRole("textbox", { name: "Deine Antwort" });
    // The task and the word count are read with the field.
    expect(field).toHaveAccessibleDescription(/Beschreibe in mindestens 5 Wörtern/);
    expect(field).toHaveAccessibleDescription(/0 Wörter/);
    expect(within(essay).getByRole("button", { name: "Antwort abgeben" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await user.type(field, "Ich nutze ein Programm zur Literaturverwaltung.");
    expect(within(essay).getByText(/^6 Wörter/)).toBeVisible();
    await user.click(within(essay).getByRole("button", { name: "Antwort abgeben" }));
    expect(await within(essay).findByText("Bestanden.")).toBeVisible();
    expect(within(essay).getByText("8 von 10 Punkten")).toBeVisible();
    expect(within(essay).getByText("Vom Modell bewertet")).toBeVisible();
    expect(within(essay).getByText("Nachvollziehbarkeit")).toBeVisible();
    expect(within(essay).getByText("Ein Beispiel fehlt.")).toBeVisible();
    expect(bodies).toEqual([{ answer: "Ich nutze ein Programm zur Literaturverwaltung." }]);
    // Passed: the text rests.
    expect(field).toHaveAttribute("readonly");
    expect(within(essay).queryByRole("button", { name: /abgeben/ })).not.toBeInTheDocument();
  });

  it("shows an essay that waits for Lehrende", async () => {
    const user = userEvent.setup();
    await atStep("s-essay", ["s-start"]);
    await heading("Schreibe eine Reflexion");
    mockServer.use(
      http.post(`${API}/:courseId/steps/:stepId/blocks/:blockId/answer/`, () =>
        HttpResponse.json({
          success: true,
          verdict: {
            status: "pending",
            status_label: "Wartet auf Lehrende",
            score: null,
            max_score: null,
            passed: null,
            feedback: "",
            criteria: [],
            stored: true,
          },
        }),
      ),
    );
    const essay = screen
      .getByRole("textbox", { name: "Deine Antwort" })
      .closest("section") as HTMLElement;
    await user.type(within(essay).getByRole("textbox"), "Eins zwei drei vier fünf sechs");
    await user.click(within(essay).getByRole("button", { name: "Antwort abgeben" }));
    expect(
      await within(essay).findByText("Deine Antwort wartet auf die Bewertung durch Lehrende."),
    ).toBeVisible();
    expect(within(essay).getByText("Wartet auf Lehrende")).toBeVisible();
    expect(within(essay).queryByRole("button", { name: /abgeben/ })).not.toBeInTheDocument();
  });

  it("shows the server's reason when an essay is refused", async () => {
    const user = userEvent.setup();
    await atStep("s-essay", ["s-start"]);
    await heading("Schreibe eine Reflexion");
    mockServer.use(
      http.post(`${API}/:courseId/steps/:stepId/blocks/:blockId/answer/`, () =>
        HttpResponse.json(
          {
            success: false,
            error: "course_essay_failed",
            detail:
              "Das Modell konnte deine Antwort nicht bewerten. Versuche es später noch einmal.",
          },
          { status: 502 },
        ),
      ),
    );
    const essay = screen
      .getByRole("textbox", { name: "Deine Antwort" })
      .closest("section") as HTMLElement;
    await user.type(within(essay).getByRole("textbox"), "Eins zwei drei vier fünf sechs");
    await user.click(within(essay).getByRole("button", { name: "Antwort abgeben" }));
    expect(await within(essay).findByRole("alert")).toHaveTextContent(
      "Das Modell konnte deine Antwort nicht bewerten.",
    );
    // Nothing was stored, so the person may hand in again.
    expect(within(essay).getByRole("button", { name: "Antwort abgeben" })).toBeVisible();
  });

  it("hands the same essay in again under its key and a changed one under a new key", async () => {
    const user = userEvent.setup();
    await atStep("s-essay", ["s-start"]);
    await heading("Schreibe eine Reflexion");
    const keys: (string | null)[] = [];
    mockServer.use(
      http.post(`${API}/:courseId/steps/:stepId/blocks/:blockId/answer/`, ({ request }) => {
        keys.push(request.headers.get("Idempotency-Key"));
        // The second request finds the first still at work and is sent again.
        return keys.length === 2
          ? HttpResponse.json(
              { success: false, error: "idempotency_in_progress", detail: "Einen Moment." },
              { status: 409 },
            )
          : HttpResponse.json(
              { success: false, error: "server_error", detail: "Gerade geht es nicht." },
              { status: 503 },
            );
      }),
    );
    const essay = screen
      .getByRole("textbox", { name: "Deine Antwort" })
      .closest("section") as HTMLElement;
    const handIn = () => within(essay).getByRole("button", { name: "Antwort abgeben" });
    await user.type(within(essay).getByRole("textbox"), "Eins zwei drei vier fünf sechs");
    await user.click(handIn());
    expect(await within(essay).findByRole("alert")).toHaveTextContent("Gerade geht es nicht.");
    await user.click(handIn());
    await waitFor(() => expect(keys).toHaveLength(3), { timeout: 3000 });
    expect(await within(essay).findByRole("alert")).toBeVisible();
    await user.type(within(essay).getByRole("textbox"), " sieben");
    await user.click(handIn());
    await waitFor(() => expect(keys).toHaveLength(4));

    expect(keys[0]).toEqual(expect.any(String));
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).toBe(keys[0]);
    expect(keys[3]).not.toBe(keys[0]);
  });

  it("marks the question that must be passed when Weiter is refused", async () => {
    const user = userEvent.setup();
    await atStep("s-final", ["s-start"]);
    await heading("Abschlussfrage");
    const question = screen
      .getByRole("radiogroup", { name: /Wissenschaftliche Arbeit braucht/ })
      .closest("section") as HTMLElement;
    await user.click(within(question).getByRole("radio", { name: "Falsch" }));
    await user.click(within(question).getByRole("button", { name: "Antwort prüfen" }));
    await within(question).findByText("Das stimmt noch nicht.");
    await user.click(screen.getByRole("button", { name: "Weiter" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("noch nicht fertig");
    expect(within(question).getByText("Noch nicht bestanden", { selector: "span" })).toBeVisible();
  });
});

describe("Kurse: answers not handed in yet", () => {
  const DRAFT = `course/${MOCK_COURSE_ID}/s-essay/b-essay`;
  const essayField = () => screen.findByRole("textbox", { name: "Deine Antwort" });

  /** Goes to the course page and opens the step again from its outline. */
  async function leaveAndReturn(user: ReturnType<typeof userEvent.setup>, step: string) {
    await user.click(screen.getByRole("button", { name: "Zurück zum Kurs" }));
    await heading("Wissenschaftliches Arbeiten");
    await user.click(await screen.findByRole("button", { name: new RegExp(step) }));
    await heading(step);
  }

  it("keeps a typed essay when the person leaves the step", async () => {
    const user = userEvent.setup();
    await atStep("s-essay", ["s-start"]);
    await user.type(await essayField(), "Ich nutze");
    await leaveAndReturn(user, "Schreibe eine Reflexion");
    expect(await essayField()).toHaveValue("Ich nutze");
    // The text goes on where it stopped.
    await user.type(await essayField(), " ein Programm");
    expect(await essayField()).toHaveValue("Ich nutze ein Programm");
  });

  it("keeps the typed and picked answers of a step's questions", async () => {
    const user = userEvent.setup();
    await atStep("s-cloze", ["s-start", "s-quiz"]);
    await heading("Lücken füllen und ordnen");
    await user.type(screen.getByRole("textbox", { name: /Wie heißt die Kurzform/ }), "et a");
    await user.type(screen.getByRole("textbox", { name: "Lücke 1" }), "Abstr");
    await user.selectOptions(screen.getByRole("combobox", { name: "Lücke 2" }), "Einleitung");
    await user.click(screen.getByRole("button", { name: "„Fragestellung klären“ nach oben" }));

    await leaveAndReturn(user, "Lücken füllen und ordnen");
    expect(screen.getByRole("textbox", { name: /Wie heißt die Kurzform/ })).toHaveValue("et a");
    expect(screen.getByRole("textbox", { name: "Lücke 1" })).toHaveValue("Abstr");
    expect(screen.getByRole("combobox", { name: "Lücke 2" })).toHaveValue("Einleitung");
    const order = screen.getByRole("list", { name: /Bringe die Schritte/ });
    expect(within(order).getAllByRole("listitem")[0]).toHaveTextContent("Fragestellung klären");
  });

  it("removes the kept text once it was handed in, also when the person left during the grading", async () => {
    const user = userEvent.setup();
    const { services } = await atStep("s-essay", ["s-start"]);
    const kept = () => services.bridge.store.get(STORE_KEYS.drafts);
    let grade = () => {};
    const graded = new Promise<void>((resolve) => {
      grade = resolve;
    });
    // Answers nothing itself: the mock platform's own handler does, once the model is done.
    mockServer.use(
      http.post(`${API}/:courseId/steps/:stepId/blocks/:blockId/answer/`, () => graded),
    );
    const text = "Ich nutze ein Programm zur Literaturverwaltung.";
    await user.type(await essayField(), text);
    await waitFor(async () => expect(await kept()).toEqual({ [DRAFT]: text }));
    await user.click(screen.getByRole("button", { name: "Antwort abgeben" }));
    await screen.findByRole("button", { name: "Wird bewertet …" });
    await user.click(screen.getByRole("button", { name: "Zurück zum Kurs" }));
    await heading("Wissenschaftliches Arbeiten");
    grade();
    await waitFor(async () => expect(await kept()).toBeNull());

    // What was handed in comes back from the platform.
    await user.click(await screen.findByRole("button", { name: /Schreibe eine Reflexion/ }));
    expect(await essayField()).toHaveValue(text);
    expect(await essayField()).toHaveAttribute("readonly");
  });

  it("shows an answer that is still being graded when the person comes back", async () => {
    const user = userEvent.setup();
    const bodies = recordBodies("/answer/");
    let grade = () => {};
    const graded = new Promise<void>((resolve) => {
      grade = resolve;
    });
    await atStep("s-essay", ["s-start"]);
    mockServer.use(
      http.post(`${API}/:courseId/steps/:stepId/blocks/:blockId/answer/`, () => graded),
    );
    await user.type(await essayField(), "Eins zwei drei vier fünf");
    await user.click(screen.getByRole("button", { name: "Antwort abgeben" }));
    await leaveAndReturn(user, "Schreibe eine Reflexion");
    // Not offered a second time while the first is on its way.
    expect(await screen.findByRole("button", { name: "Wird bewertet …" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(await essayField()).toHaveValue("Eins zwei drei vier fünf");
    grade();
    expect(await screen.findByText("Bestanden.")).toBeVisible();
    expect(await essayField()).toHaveValue("Eins zwei drei vier fünf");
    expect(bodies).toHaveLength(1);
  });

  it("keeps the text when it could not be handed in", async () => {
    const user = userEvent.setup();
    await atStep("s-essay", ["s-start"]);
    mockServer.use(
      http.post(`${API}/:courseId/steps/:stepId/blocks/:blockId/answer/`, () =>
        HttpResponse.json(
          { success: false, error: "course_essay_failed", detail: "Gerade nicht möglich." },
          { status: 502 },
        ),
      ),
    );
    await user.type(await essayField(), "Eins zwei drei vier fünf");
    await user.click(screen.getByRole("button", { name: "Antwort abgeben" }));
    await screen.findByText("Gerade nicht möglich.");
    await leaveAndReturn(user, "Schreibe eine Reflexion");
    expect(await essayField()).toHaveValue("Eins zwei drei vier fünf");
  });

  it("removes what was typed when the person signs out", async () => {
    const user = userEvent.setup();
    const { services, router } = await atStep("s-essay", ["s-start"]);
    const kept = () => services.bridge.store.get(STORE_KEYS.drafts);
    await user.type(await essayField(), "Nur für mich");
    await waitFor(async () => expect(await kept()).toEqual({ [DRAFT]: "Nur für mich" }));
    await user.click(screen.getByRole("button", { name: /Ingo/ }));
    await user.click(await screen.findByRole("menuitem", { name: "Abmelden" }));
    await user.click(await screen.findByRole("button", { name: "Im Browser anmelden" }));
    expect(await screen.findByRole("button", { name: /Ingo/ })).toBeVisible();
    await router.navigate({
      to: "/kurse/$courseId/$stepId",
      params: { courseId: MOCK_COURSE_ID, stepId: "s-essay" },
    });
    expect(await essayField()).toHaveValue("");
    expect(await kept()).toBeNull();
  });

  it("begins the course again without the texts of the last run", async () => {
    const user = userEvent.setup();
    const { router } = await atStep("s-essay", ["s-start"]);
    await user.type(await essayField(), "Aus dem alten Durchgang");
    await user.click(screen.getByRole("button", { name: "Zurück zum Kurs" }));
    await user.click(await screen.findByRole("button", { name: "Von vorn beginnen" }));
    // The panel and the dialog are still opening: a plain click does not wait for them.
    fireEvent.click(await screen.findByRole("button", { name: "Fortschritt zurücksetzen …" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Fortschritt zurücksetzen" });
    fireEvent.click(within(dialog).getByText("Fortschritt zurücksetzen", { selector: "button" }));
    await screen.findByText("0 von 6 Schritten gesehen");
    // The new run gets as far as the essay.
    seedCourseRun(MOCK_COURSE_ID, "s-essay", ["s-start"]);
    await router.navigate({
      to: "/kurse/$courseId/$stepId",
      params: { courseId: MOCK_COURSE_ID, stepId: "s-essay" },
    });
    expect(await essayField()).toHaveValue("");
  });
});

describe("Kurse: one main action per view", () => {
  const main = () => screen.getByRole("main");

  it("is no single course of the list", async () => {
    seedCourseRun(MOCK_COURSE_ID, "s-quiz", ["s-start"]);
    await renderApp({ path: "/kurse" });
    expect(await screen.findByRole("button", { name: /^Fortsetzen/ })).toBeVisible();
    expect(accentButtons(main())).toEqual([]);
  });

  it("is going on with the course, not taking its new version", async () => {
    seedCourseRun(MOCK_COURSE_ID, "s-quiz", ["s-start"]);
    seedNewerVersion(MOCK_COURSE_ID, {
      version: 3,
      steps_kept: 4,
      answers_kept: 2,
      answers_open: 1,
    });
    await renderApp({ path: COURSE_PATH });
    expect(await screen.findByRole("button", { name: "Zu Version 3 wechseln" })).toBeVisible();
    expect(accentButtons(main())).toEqual([screen.getByRole("button", { name: "Fortsetzen" })]);
  });

  it("is Weiter in a step, beside every answer", async () => {
    const user = userEvent.setup();
    await atStep("s-quiz", ["s-start"]);
    await heading("Teste dein Wissen");
    await user.click(screen.getByRole("radio", { name: "Nur bei wörtlichen Zitaten" }));
    expect(accentButtons(main())).toEqual([screen.getByRole("button", { name: "Weiter" })]);
  });

  it("is Weiter beside an essay", async () => {
    const user = userEvent.setup();
    await atStep("s-essay", ["s-start"]);
    await user.type(await screen.findByRole("textbox", { name: "Deine Antwort" }), "Ich nutze");
    expect(accentButtons(main())).toEqual([screen.getByRole("button", { name: "Weiter" })]);
  });
});

describe("Kurse: finishing", () => {
  it("leads to the course page, which tells how the run stands", async () => {
    const user = userEvent.setup();
    const { router } = await renderApp({ path: `/kurse/${MOCK_SHORT_COURSE_ID}` });
    await user.click(await screen.findByRole("button", { name: "Kurs beginnen" }));
    expect(await heading("Deine Daten, deine Rechte")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Weiter" }));

    expect(await heading("Datenschutz im Studium")).toBeVisible();
    expect(router.state.location.pathname).toBe(`/kurse/${MOCK_SHORT_COURSE_ID}`);
    expect(
      await screen.findByRole("heading", {
        name: "Gut gemacht, du hast den Kurs abgeschlossen.",
        level: 2,
      }),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Von vorn beginnen" }));
    expect(await screen.findByRole("button", { name: "Erneut absolvieren" })).toBeVisible();
  });

  it("walks the whole way through the course", async () => {
    const user = userEvent.setup();
    await renderApp({ path: COURSE_PATH });
    await user.click(await screen.findByRole("button", { name: "Kurs beginnen" }));
    await heading("Was ist gute wissenschaftliche Praxis?");
    await user.click(screen.getByRole("button", { name: "Weiter" }));

    await heading("Teste dein Wissen");
    await user.click(screen.getByRole("radio", { name: "Immer, auch bei sinngemäßer Wiedergabe" }));
    await user.click(
      within(
        screen.getByRole("radiogroup", { name: /Wann musst du/ }).closest("section") as HTMLElement,
      ).getByRole("button", { name: "Antwort prüfen" }),
    );
    await screen.findByText("Richtig.");
    await user.click(screen.getByRole("checkbox", { name: "Autor*in" }));
    await user.click(screen.getByRole("checkbox", { name: "Erscheinungsjahr" }));
    await user.click(
      within(
        screen.getByRole("group", { name: /Welche Angaben/ }).closest("section") as HTMLElement,
      ).getByRole("button", { name: "Antwort prüfen" }),
    );
    await waitFor(() => expect(screen.getAllByText("Richtig.")).toHaveLength(2));
    await user.click(screen.getByRole("button", { name: "Weiter" }));

    await heading("Lücken füllen und ordnen");
    await user.type(screen.getByRole("textbox", { name: /Wie heißt die Kurzform/ }), "et al.");
    await user.click(
      within(
        screen
          .getByRole("textbox", { name: /Wie heißt die Kurzform/ })
          .closest("section") as HTMLElement,
      ).getByRole("button", { name: "Antwort prüfen" }),
    );
    await screen.findByText("Richtig.");
    await user.click(screen.getByRole("button", { name: "Weiter" }));

    await heading("Wähle deinen Weg");
    await user.click(screen.getByRole("radio", { name: "Mit Beispielen" }));
    await user.click(screen.getByRole("button", { name: "Weiter" }));

    await heading("Beispiele aus der Praxis");
    await user.click(screen.getByRole("button", { name: "Weiter" }));

    await heading("Schreibe eine Reflexion");
    await user.type(
      screen.getByRole("textbox", { name: "Deine Antwort" }),
      "Ich nutze ein Programm zur Literaturverwaltung.",
    );
    await user.click(screen.getByRole("button", { name: "Antwort abgeben" }));
    await screen.findByText("Bestanden.");
    await user.click(screen.getByRole("button", { name: "Weiter" }));

    await heading("Abschlussfrage");
    await user.click(screen.getByRole("radio", { name: "Richtig" }));
    await user.click(screen.getByRole("button", { name: "Antwort prüfen" }));
    await screen.findByText("Richtig.");
    await user.click(screen.getByRole("button", { name: "Weiter" }));

    await heading("Wissenschaftliches Arbeiten");
    expect(
      await screen.findByRole("heading", {
        name: "Gut gemacht, du hast den Kurs abgeschlossen.",
        level: 2,
      }),
    ).toBeVisible();
    expect(screen.getByText(/Erreicht: \d+ % der Punkte/)).toBeVisible();
  }, 30_000);
});

/** A step the platform answers with exactly these blocks (each a full `CourseBlock`). */
function stepWith(blocks: Record<string, unknown>[]) {
  mockServer.use(
    http.get(`${API}/:courseId/steps/:stepId/`, () =>
      HttpResponse.json({
        success: true,
        id: "s-start",
        title: "Ein eigener Schritt",
        lesson_title: "Grundlagen",
        summative: false,
        position: 1,
        total: 6,
        previous_step: null,
        blocks: blocks.map((block, index) => ({
          id: `b-${index}`,
          label: "",
          media_url: null,
          required: false,
          must_pass: false,
          supported: true,
          policy: null,
          notice: null,
          state: null,
          ...block,
        })),
        web_url: `${MOCK_PLATFORM_URL}/user/content/courses/${MOCK_COURSE_ID}/steps/s-start/`,
      }),
    ),
  );
}

describe("Kurse: typed blocks and the fallback", () => {
  it("reads each kind's data through its own schema", async () => {
    stepWith([
      { kind: "text", data: { markdown: "Ein **Text**." } },
      { kind: "callout", data: { tone: "warning", title: "Achtung", markdown: "Vorsicht." } },
      {
        kind: "choice",
        data: {
          prompt: "Wie weiter?",
          options: [{ id: "x", label: "Links", description: "" }],
        },
      },
      {
        kind: "quiz",
        required: true,
        data: {
          subtype: "true_false",
          prompt: "Stimmt das?",
          points: 1,
          shuffle: false,
          max_attempts: 0,
        },
      },
    ]);
    await atStep("s-start");
    await heading("Ein eigener Schritt");
    expect(screen.getByText("Text")).toBeVisible();
    expect(screen.getByText("Achtung")).toBeVisible();
    expect(screen.getByRole("radio", { name: "Links" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Richtig" })).toBeInTheDocument();
  });

  it("shows a stored answer in the shape its subtype sends", async () => {
    stepWith([
      {
        kind: "quiz",
        data: {
          subtype: "multiple",
          prompt: "Welche?",
          points: 1,
          shuffle: false,
          max_attempts: 0,
          options: [
            { id: "m1", text: "Eins" },
            { id: "m2", text: "Zwei" },
          ],
        },
        state: {
          answer: ["m2"],
          verdict: { score: 0, max_score: 1, passed: false, feedback: "" },
        },
      },
    ]);
    await atStep("s-start");
    await heading("Ein eigener Schritt");
    expect(screen.getByRole("checkbox", { name: "Zwei" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Eins" })).not.toBeChecked();
  });

  it("opens a kind and a quiz subtype the contract does not describe in the browser", async () => {
    const user = userEvent.setup();
    stepWith([
      { kind: "whiteboard", supported: false, data: { board: "x" } },
      {
        kind: "quiz",
        data: {
          subtype: "hotspot",
          prompt: "Tippe auf die Stelle.",
          points: 1,
          shuffle: false,
          max_attempts: 0,
        },
      },
      // A supported kind with data the app cannot answer from.
      { kind: "choice", data: { prompt: "Wohin?", options: [] } },
    ]);
    const result = await atStep("s-start");
    const openExternal = vi.spyOn(result.services.bridge, "openExternal").mockResolvedValue();
    await heading("Ein eigener Schritt");
    const fallbacks = await screen.findAllByText("Diesen Teil machst du im Browser.");
    expect(fallbacks).toHaveLength(3);
    await user.click(
      screen.getAllByRole("button", { name: "Im Browser öffnen" })[1] as HTMLElement,
    );
    expect(openExternal).toHaveBeenCalledWith(
      `${MOCK_PLATFORM_URL}/user/content/courses/${MOCK_COURSE_ID}/steps/s-start/`,
    );
    expect(screen.queryByRole("radiogroup")).not.toBeInTheDocument();
  });
});

describe("Kurse: caption tracks", () => {
  it("renders a captions track for each file, loaded through the platform client", async () => {
    const user = userEvent.setup();
    const fetched: string[] = [];
    mockServer.events.on("request:start", ({ request }) => {
      const { pathname } = new URL(request.url);
      if (pathname.includes("/media/")) fetched.push(pathname.split("/").pop() ?? "");
    });
    const { container } = await atStep("s-start");
    await heading("Was ist gute wissenschaftliche Praxis?");
    await user.click(screen.getByRole("button", { name: "Video laden: Zitieren in drei Minuten" }));
    await waitFor(() => expect(container.querySelectorAll("video track")).toHaveLength(2));

    const [german, blank] = Array.from(container.querySelectorAll("video track"));
    expect(german).toHaveAttribute("kind", "captions");
    expect(german).toHaveAttribute("srclang", "de");
    expect(german).toHaveAttribute("label", "Deutsch");
    expect(german?.getAttribute("src")).toMatch(/^blob:/);
    // The author set no language and no name: the track is labelled `de`, as on the web.
    expect(blank).toHaveAttribute("kind", "captions");
    expect(blank).toHaveAttribute("srclang", "de");
    expect(blank).toHaveAttribute("label", "de");
    expect(fetched).toContain("a0a0a0a0-0003-4a00-8000-00000000a003");
    expect(fetched).toContain("a0a0a0a0-0004-4a00-8000-00000000a004");
  });

  it("leaves a track out when its file does not load and plays on", async () => {
    const user = userEvent.setup();
    mockServer.use(
      http.get(`${API}/:courseId/media/a0a0a0a0-0003-4a00-8000-00000000a003`, () =>
        HttpResponse.json(
          { success: false, error: "course_media_not_found", detail: "Weg." },
          { status: 404 },
        ),
      ),
    );
    const { container } = await atStep("s-start");
    await heading("Was ist gute wissenschaftliche Praxis?");
    await user.click(screen.getByRole("button", { name: "Video laden: Zitieren in drei Minuten" }));
    await waitFor(() => expect(container.querySelectorAll("video track")).toHaveLength(1));
    expect(container.querySelector("video track")).toHaveAttribute("label", "de");
  });

  it("adds no track to a video without captions", async () => {
    const user = userEvent.setup();
    stepWith([
      {
        kind: "video",
        media_url: `${API}/${MOCK_COURSE_ID}/media/a0a0a0a0-0002-4a00-8000-00000000a002`,
        data: {
          asset: "a0a0a0a0-0002-4a00-8000-00000000a002",
          title: "Ohne Untertitel",
          captions: [],
          caption_tracks: [],
        },
      },
    ]);
    const { container } = await atStep("s-start");
    await user.click(await screen.findByRole("button", { name: "Video laden: Ohne Untertitel" }));
    await waitFor(() => expect(container.querySelector("video")).not.toBeNull());
    expect(container.querySelectorAll("track")).toHaveLength(0);
  });
});

describe("Kurse: flashcard decks", () => {
  it("offers the course's decks on the course page and studies one in the app", async () => {
    const user = userEvent.setup();
    const { router } = await renderApp({ path: COURSE_PATH });
    const section = await screen.findByRole("region", { name: "Lernkarten zum Kurs" });
    // The title comes from the person's decks.
    expect(await within(section).findByText("Statistik-Grundlagen")).toBeVisible();
    await user.click(
      within(section).getByRole("button", { name: "Lernkarten öffnen: Statistik-Grundlagen" }),
    );
    expect(
      await screen.findByRole("heading", { name: "Statistik-Grundlagen", level: 1 }),
    ).toBeVisible();
    expect(router.state.location.pathname).toBe("/karteikarten");
    expect(router.state.location.search).toEqual({ deck: MOCK_COURSE_DECK_ID });
  });

  it("names a deck by the course's own titles, not the person's deck list", async () => {
    const lookups: string[] = [];
    mockServer.events.on("request:start", ({ request }) => {
      lookups.push(new URL(request.url).pathname);
    });
    mockServer.use(
      http.get(`${MOCK_PLATFORM_URL}/api/v1/flashcards/decks/`, () =>
        HttpResponse.json({ success: true, decks: [] }),
      ),
    );
    await renderApp({ path: COURSE_PATH });
    const section = await screen.findByRole("region", { name: "Lernkarten zum Kurs" });
    expect(
      within(section).getByRole("button", {
        name: "Lernkarten öffnen: Statistik-Grundlagen",
      }),
    ).toBeVisible();
    expect(lookups).not.toContain("/api/v1/flashcards/decks/");
  });

  it("offers no decks for a course without flashcards", async () => {
    await renderApp({ path: `/kurse/${MOCK_SHORT_COURSE_ID}` });
    await heading("Datenschutz im Studium");
    expect(screen.queryByRole("region", { name: "Lernkarten zum Kurs" })).not.toBeInTheDocument();
  });

  it("offers no decks while flashcards are off on the platform", async () => {
    mockServer.use(
      http.get(`${MOCK_PLATFORM_URL}/api/v1/client/config/`, () =>
        HttpResponse.json({
          ...clientConfig,
          features: { ...clientConfig.features, flashcards: false },
        }),
      ),
    );
    await renderApp({ path: COURSE_PATH });
    await heading("Wissenschaftliches Arbeiten");
    expect(screen.queryByRole("region", { name: "Lernkarten zum Kurs" })).not.toBeInTheDocument();
  });

  it("opens a flashcards block's deck in the app", async () => {
    const user = userEvent.setup();
    const { router, services } = await atStep("s-start");
    const openExternal = vi.spyOn(services.bridge, "openExternal").mockResolvedValue();
    await heading("Was ist gute wissenschaftliche Praxis?");
    const block = (await screen.findByText("Statistik-Grundlagen")).closest(
      "section",
    ) as HTMLElement;
    expect(
      within(block).getByText("1 Karte · Zum Abschluss musst du 1 Karte gelernt haben"),
    ).toBeVisible();
    await user.click(
      within(block).getByRole("button", { name: "Lernkarten öffnen: Statistik-Grundlagen" }),
    );
    expect(
      await screen.findByRole("heading", { name: "Statistik-Grundlagen", level: 1 }),
    ).toBeVisible();
    expect(router.state.location.search).toEqual({ deck: MOCK_COURSE_DECK_ID });
    expect(openExternal).not.toHaveBeenCalled();
  });

  it("opens the step in the browser when the block names no deck", async () => {
    const user = userEvent.setup();
    stepWith([
      {
        kind: "flashcards",
        supported: false,
        data: {
          deck_key: "",
          title: "Gesperrter Stapel",
          card_count: 4,
          study_url: "/user/content/flashcards/x/study/",
          required_cards: 0,
        },
      },
    ]);
    const result = await atStep("s-start");
    const openExternal = vi.spyOn(result.services.bridge, "openExternal").mockResolvedValue();
    await heading("Ein eigener Schritt");
    expect(screen.queryByRole("button", { name: /Lernkarten öffnen/ })).not.toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: "Im Browser öffnen" }));
    expect(openExternal).toHaveBeenCalledWith(
      `${MOCK_PLATFORM_URL}/user/content/courses/${MOCK_COURSE_ID}/steps/s-start/`,
    );
  });
});

describe("Kurse: versions", () => {
  const SWITCH = { version: 3, steps_kept: 4, answers_kept: 2, answers_open: 1 };

  it("shows the version of the run", async () => {
    seedCourseRun(MOCK_COURSE_ID, "s-quiz", ["s-start"]);
    await renderApp({ path: COURSE_PATH });
    await heading("Wissenschaftliches Arbeiten");
    expect(await screen.findByText("Version 1")).toBeVisible();
    expect(screen.queryByRole("button", { name: /wechseln/ })).not.toBeInTheDocument();
  });

  it("shows no version before a run begins", async () => {
    await renderApp({ path: COURSE_PATH });
    await heading("Wissenschaftliches Arbeiten");
    expect(screen.queryByText(/^Version \d/)).not.toBeInTheDocument();
  });

  it("offers the switch with what is kept and moves the run", async () => {
    const user = userEvent.setup();
    seedCourseRun(MOCK_COURSE_ID, "s-quiz", ["s-start"]);
    seedNewerVersion(MOCK_COURSE_ID, SWITCH);
    const posts: string[] = [];
    mockServer.events.on("request:start", ({ request }) => {
      if (request.method === "POST") posts.push(new URL(request.url).pathname);
    });
    await renderApp({ path: COURSE_PATH });
    const panel = await screen.findByRole("region", {
      name: "Neue Version verfügbar: Version 3",
    });
    expect(within(panel).getByText("4 gesehene Schritte bleiben erhalten")).toBeVisible();
    expect(within(panel).getByText("2 Antworten bleiben erhalten")).toBeVisible();
    expect(
      within(panel).getByText("1 Aufgabe hat sich geändert und ist wieder offen"),
    ).toBeVisible();
    expect(screen.getByText("Version 1")).toBeVisible();

    await user.click(within(panel).getByRole("button", { name: "Zu Version 3 wechseln" }));
    expect(await screen.findByText("Du bist jetzt auf Version 3.")).toBeVisible();
    expect(screen.getByText("Version 3")).toBeVisible();
    expect(screen.queryByRole("button", { name: /wechseln/ })).not.toBeInTheDocument();
    expect(posts).toEqual([`/api/v1/courses/${MOCK_COURSE_ID}/version/`]);
  });

  it("says there is nothing to switch when the platform refuses and reads the course again", async () => {
    const user = userEvent.setup();
    seedCourseRun(MOCK_COURSE_ID, "s-quiz", ["s-start"]);
    seedNewerVersion(MOCK_COURSE_ID, SWITCH);
    let reads = 0;
    mockServer.events.on("request:start", ({ request }) => {
      if (
        request.method === "GET" &&
        new URL(request.url).pathname === `/api/v1/courses/${MOCK_COURSE_ID}/`
      ) {
        reads += 1;
      }
    });
    await renderApp({ path: COURSE_PATH });
    const button = await screen.findByRole("button", { name: "Zu Version 3 wechseln" });
    // The run moved on elsewhere: the platform has nothing to switch any more.
    resetCourses();
    seedCourseRun(MOCK_COURSE_ID, "s-quiz", ["s-start"]);
    await user.click(button);
    expect(
      await screen.findByText(
        "Es gibt nichts zu wechseln: Dein Kurs läuft schon auf der neuesten Version.",
      ),
    ).toBeVisible();
    await waitFor(() => expect(reads).toBeGreaterThan(1));
    expect(screen.queryByRole("button", { name: /wechseln/ })).not.toBeInTheDocument();
  });

  it("shows the server's reason when the switch fails otherwise", async () => {
    const user = userEvent.setup();
    seedCourseRun(MOCK_COURSE_ID, "s-quiz", ["s-start"]);
    seedNewerVersion(MOCK_COURSE_ID, SWITCH);
    mockServer.use(
      http.post(`${API}/:courseId/version/`, () =>
        HttpResponse.json(
          { success: false, error: "server_error", detail: "Gerade nicht erreichbar." },
          { status: 500 },
        ),
      ),
    );
    await renderApp({ path: COURSE_PATH });
    await user.click(await screen.findByRole("button", { name: "Zu Version 3 wechseln" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Gerade nicht erreichbar.");
    expect(screen.getByRole("button", { name: "Zu Version 3 wechseln" })).toBeVisible();
  });

  it("shows a newer version of a finished course without a switch", async () => {
    await renderApp({ path: `/kurse/${MOCK_DONE_COURSE_ID}` });
    expect(
      await screen.findByText(
        "Version 2 ist verfügbar. Wenn du den Kurs erneut absolvierst, startest du darauf.",
      ),
    ).toBeVisible();
    expect(screen.getByText("Version 1")).toBeVisible();
    expect(screen.queryByRole("button", { name: /wechseln/ })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Von vorn beginnen" }));
    expect(await screen.findByRole("button", { name: "Erneut absolvieren" })).toBeVisible();
  });
});
