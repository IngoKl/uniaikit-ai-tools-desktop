import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { getResponse, HttpResponse, http, type RequestHandler } from "msw";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createHandlers } from "@/mocks/handlers";
import { learningOverviewFixture, learningStateFixture } from "@/mocks/learning";
import { MOCK_PLATFORM_URL } from "@/platform/browser";
import { accentButtons } from "@/test/accent";
import { mockServer, renderApp } from "@/test/renderApp";

const ROOT = `${MOCK_PLATFORM_URL}/api/v1/assistants/learning_assistant`;

beforeAll(() => mockServer.listen({ onUnhandledFrame: "error" }));
// The mock keeps what a learner starts and logs, so each test gets a new one.
afterEach(() => mockServer.resetHandlers(...createHandlers({ frameDelayMs: 0 })));
afterAll(() => mockServer.close());

/** The JSON bodies sent to `path` while the test runs. */
function bodiesSentTo(method: string, path: string) {
  const bodies: Record<string, unknown>[] = [];
  const listener = ({ request }: { request: Request }) => {
    if (request.method !== method || new URL(request.url).pathname !== path) return;
    void request
      .clone()
      .json()
      .then((body: Record<string, unknown>) => bodies.push(body));
  };
  mockServer.events.on("request:start", listener);
  return {
    bodies,
    stop: () => mockServer.events.removeListener("request:start", listener),
  };
}

async function openChat() {
  const user = userEvent.setup();
  const app = await renderApp({ path: "/lernen" });
  expect(await screen.findByRole("heading", { level: 1, name: "Lumi" })).toBeVisible();
  return { user, ...app };
}

/** A Lerneinheit of three minutes just ended; the wrap-up holds „Mittelwert“ as key point. */
async function finishLerneinheit(user: UserEvent) {
  const card = await screen.findByRole("region", { name: "Lerneinheit" });
  await user.type(within(card).getByRole("textbox", { name: "Wofür?" }), "Statistik üben");
  await user.click(within(card).getByRole("button", { name: "Lerneinheit starten" }));
  expect(await within(card).findByRole("timer")).toBeVisible();
  const later = Date.now() + 3 * 60_000;
  vi.spyOn(Date, "now").mockReturnValue(later);
  await user.click(within(card).getByRole("button", { name: "Beenden" }));
  await user.type(await within(card).findByRole("textbox", { name: "Kernpunkte" }), "Mittelwert");
}

/**
 * Handles the first request that logs a Lerneinheit with `first`; the mock
 * platform answers the others. Returns the `Idempotency-Key` of each.
 */
function firstLog(first: (request: Request) => Promise<Response> | Response) {
  const keys: (string | null)[] = [];
  mockServer.use(
    http.post(`${ROOT}/sessions/`, ({ request }) => {
      keys.push(request.headers.get("Idempotency-Key"));
      return keys.length === 1 ? first(request) : undefined;
    }),
  );
  return keys;
}

/** The platform keeps the first Lerneinheit, but its answer never arrives. */
function loseFirstAnswer() {
  const platform = [...mockServer.listHandlers()] as RequestHandler[];
  return firstLog(async (request) => {
    await getResponse(platform, request);
    return HttpResponse.error();
  });
}

/** jsdom lays nothing out: here every message is 100 px high, and four fit into the log. */
function layOutMessages() {
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(400);
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.querySelectorAll("ol > li").length * 100;
  });
  vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return [...(this.parentElement?.children ?? [])].indexOf(this) * 100;
  });
}

/** What scrolls in the chat: the element around the messages. */
const scroller = () =>
  screen.getByRole("list", { name: "Nachrichten" }).parentElement as HTMLElement;

describe("the Lernbegleitung", () => {
  it("tells the learner they are chatting with an AI", async () => {
    await openChat();

    expect(
      screen.getByText(
        "Du chattest mit einer KI. Die Antworten werden automatisch erzeugt und können Fehler enthalten.",
      ),
    ).toBeVisible();
  });

  it("sends a learner who has not set it up to the browser", async () => {
    mockServer.use(
      http.get(`${ROOT}/`, () =>
        HttpResponse.json({ ...learningStateFixture(), set_up: false, name: "" }),
      ),
    );
    const user = userEvent.setup();
    const { services } = await renderApp({ path: "/lernen" });
    const open = vi.spyOn(services.bridge, "openExternal").mockResolvedValue();

    expect(await screen.findByRole("heading", { level: 1, name: "Lernbegleitung" })).toBeVisible();
    expect(screen.queryByRole("textbox", { name: /Nachricht an/ })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Im Browser einrichten" }));
    expect(open).toHaveBeenCalledWith("https://platform.mock/learning-assistant/setup/");
  });

  it("shows the transcript page by page and the side panel", async () => {
    const { user } = await openChat();
    expect(await screen.findByText("Antwort 12")).toBeVisible();
    expect(screen.queryByText("Antwort 3")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Ältere Nachrichten laden" }));
    expect(await screen.findByText("Antwort 3")).toBeVisible();

    const panel = screen.getByRole("complementary", { name: "Überblick" });
    // Small cards are headed, not landmarks of their own.
    const nowHeading = await within(panel).findByRole("heading", { name: "Jetzt dran" });
    expect(within(panel).queryByRole("region", { name: "Jetzt dran" })).toBeNull();
    const now = nowHeading.parentElement as HTMLElement;
    expect(within(now).getByText(/Kapitel 3 lesen/)).toBeVisible();
    // Apart from the timer card's „Lerneinheit starten“.
    expect(within(now).getByRole("button", { name: "Geplante Lerneinheit starten" })).toBeVisible();
    expect(within(panel).getByRole("radio", { name: "25 Min." })).toBeChecked();
    expect(within(panel).getByText("Hausarbeit Soziologie")).toBeVisible();
    expect(within(panel).getByText("Klausur Statistik")).toBeVisible();
    expect(within(panel).getByRole("button", { name: "Lern-Check-in" })).toBeVisible();

    // The project's conversation, from the switcher.
    await user.selectOptions(screen.getByRole("combobox", { name: "Gespräch" }), "hausarbeit");
    expect(await screen.findByText("Gliederung")).toBeVisible();
  });

  it("gives the accent to what comes first", async () => {
    const { user } = await openChat();
    const main = screen.getByRole("main");
    const planned = await screen.findByRole("button", { name: "Geplante Lerneinheit starten" });
    expect(accentButtons(main)).toEqual([planned]);

    // A running Lerneinheit competes with nothing; its end asks for the key points.
    await finishLerneinheit(user);
    expect(planned).toBeVisible();
    expect(accentButtons(main)).toEqual([
      screen.getByRole("button", { name: "Lerneinheit abschließen" }),
    ]);
  });

  it.each([
    { due: true, first: "Check-in starten" },
    { due: false, first: "Gespräch beginnen" },
  ])("gives it to „$first“ before a planned session", async ({ due, first }) => {
    mockServer.use(
      http.get(`${ROOT}/overview/`, () => {
        const overview = learningOverviewFixture("", false);
        return HttpResponse.json({ ...overview, checkins: { ...overview.checkins, due } });
      }),
      http.get(`${ROOT}/history/`, () =>
        HttpResponse.json({
          success: true,
          thread: "",
          messages: [],
          has_more: false,
          next_before: null,
        }),
      ),
    );
    await openChat();
    const chat = screen.getByRole("region", { name: "Gespräch mit Lumi" });
    expect(await within(chat).findByRole("button", { name: "Gespräch beginnen" })).toBeVisible();
    expect(
      await screen.findByRole("button", { name: "Geplante Lerneinheit starten" }),
    ).toBeVisible();
    expect(accentButtons(screen.getByRole("main"))).toEqual([
      within(chat).getByRole("button", { name: first }),
    ]);
  });

  it("opens on the newest message, with the message box beside it, and follows the answers", async () => {
    layOutMessages();
    const { user } = await openChat();
    // The ten newest messages.
    await waitFor(() => expect(scroller().scrollTop).toBe(1000));
    const composer = screen.getByRole("textbox", { name: "Nachricht an Lumi" });
    expect(scroller()).not.toContainElement(composer);

    // From further up: the question, then the answer come into view.
    fireEvent.scroll(scroller(), { target: { scrollTop: 100 } });
    await user.type(composer, "Bitte einen Timer{Enter}");
    expect(await screen.findByText(/Los geht’s/)).toBeVisible();
    expect(scroller().scrollTop).toBe(scroller().scrollHeight);
  });

  it("leaves the learner's place alone when older messages load", async () => {
    layOutMessages();
    const { user } = await openChat();
    const older = await screen.findByRole("button", { name: "Ältere Nachrichten laden" });
    const oldest = screen.getByRole("list", { name: "Nachrichten" })
      .firstElementChild as HTMLElement;

    fireEvent.scroll(scroller(), { target: { scrollTop: 0 } });
    await user.click(older);

    await waitFor(() => expect(oldest.offsetTop).toBeGreaterThan(0));
    expect(scroller().scrollTop).toBe(oldest.offsetTop);
  });

  it("starts the timer from an answer's page move and sends it with the next turn", async () => {
    const turns = bodiesSentTo("POST", "/api/v1/assistants/learning_assistant/turns/");
    const { user } = await openChat();
    await screen.findByText("Antwort 12");
    const composer = screen.getByRole("textbox", { name: "Nachricht an Lumi" });

    await user.type(composer, "Bitte einen Timer");
    await user.click(screen.getByRole("button", { name: "Senden" }));
    // Sent with the button: focus goes back to the composer.
    expect(composer).toHaveFocus();

    expect(await screen.findByText(/Los geht’s/)).toBeVisible();
    // The answer is announced (as Nib does).
    await waitFor(() =>
      expect(
        screen
          .getAllByRole("status")
          .some((status) => status.textContent?.includes("Lumi: Los geht’s: 25 Minuten")),
      ).toBe(true),
    );
    const panel = screen.getByRole("complementary", { name: "Überblick" });
    expect(await within(panel).findByRole("timer")).toHaveTextContent(/^2[45]:\d\d$/);
    expect(within(panel).getByText("Kapitel 3")).toBeVisible();

    await user.type(composer, "Wie lange noch?");
    await user.click(screen.getByRole("button", { name: "Senden" }));
    await waitFor(() => expect(turns.bodies).toHaveLength(2));
    turns.stop();

    expect(turns.bodies[0]).toMatchObject({
      kind: "message",
      message: "Bitte einen Timer",
      thread: "",
    });
    expect(turns.bodies[0]).not.toHaveProperty("timer");
    expect(turns.bodies[0]?.client_turn_id).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    expect(turns.bodies[1]?.client_turn_id).not.toBe(turns.bodies[0]?.client_turn_id);
    expect(turns.bodies[1]?.timer).toMatchObject({
      label: "Kapitel 3",
      total_minutes: 25,
      state: "running",
    });
    // The answer's quick replies and proposal card come with it.
    expect(await screen.findByRole("button", { name: "Pause machen" })).toBeVisible();
  });

  it("says why a check-in cannot start", async () => {
    mockServer.use(
      http.post(`${ROOT}/checkins/`, () =>
        HttpResponse.json({ success: false, error: "checkins_off", detail: "" }, { status: 409 }),
      ),
    );
    const { user } = await openChat();
    const panel = screen.getByRole("complementary", { name: "Überblick" });
    await user.click(await within(panel).findByRole("button", { name: "Lern-Check-in" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Check-ins sind auf dieser Plattform gerade ausgeschaltet.",
    );
  });

  it("starts a check-in and shows its answer chips", async () => {
    // A started one (`kind: learning`) opens with the pulse question.
    const { user } = await openChat();
    const panel = screen.getByRole("complementary", { name: "Überblick" });
    await user.click(await within(panel).findByRole("button", { name: "Lern-Check-in" }));

    const chips = await screen.findByRole("group", { name: "Wie kommst du gerade voran?" });
    await user.click(within(chips).getByRole("button", { name: "Hänge fest" }));
    expect(await screen.findByText("Ich hänge gerade fest.")).toBeVisible();
  });

  it("asks for the key points when the Lerneinheit ends and logs them", async () => {
    const logs = bodiesSentTo("POST", "/api/v1/assistants/learning_assistant/sessions/");
    const { user } = await openChat();
    const panel = screen.getByRole("region", { name: "Lerneinheit" });
    await user.type(within(panel).getByRole("textbox", { name: "Wofür?" }), "Statistik üben");
    await user.click(within(panel).getByRole("button", { name: "Lerneinheit starten" }));
    expect(await within(panel).findByRole("timer")).toBeVisible();
    // The session's opener answers; its `timer.start` does not restart the clock.
    expect(await screen.findByText(/Viel Erfolg in deiner Lerneinheit/)).toBeVisible();
    expect(within(panel).getByText("Statistik üben")).toBeVisible();

    const later = Date.now() + 3 * 60_000;
    vi.spyOn(Date, "now").mockReturnValue(later);
    await user.click(within(panel).getByRole("button", { name: "Beenden" }));

    expect(
      await within(panel).findByText("Du hast 3 Minuten gelernt. Was hast du geschafft?"),
    ).toBeVisible();
    await user.type(within(panel).getByRole("textbox", { name: "Kernpunkte" }), "Mittelwert");
    await user.click(within(panel).getByRole("button", { name: "Lerneinheit abschließen" }));

    expect(await within(panel).findByRole("button", { name: "Lerneinheit starten" })).toBeVisible();
    await waitFor(() => expect(logs.bodies).toHaveLength(1));
    logs.stop();
    expect(logs.bodies[0]).toMatchObject({
      minutes: 3,
      label: "Statistik üben",
      note: "Mittelwert",
      journal: false,
    });
    expect(typeof logs.bodies[0]?.started_at).toBe("string");
  });

  it("counts a Lerneinheit once when it is sent again after a lost answer", async () => {
    const keys = loseFirstAnswer();
    const { user, router } = await openChat();
    await finishLerneinheit(user);
    await user.click(screen.getByRole("button", { name: "Lerneinheit abschließen" }));
    expect(await screen.findByRole("alert")).toBeVisible();

    // The person looks something up before trying again.
    await router.navigate({ to: "/karteikarten", search: {} });
    expect(await screen.findByRole("heading", { level: 1, name: "Lernkarten" })).toBeVisible();
    await router.navigate({ to: "/lernen" });
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "Kernpunkte" })).toHaveValue("Mittelwert"),
    );
    await user.click(screen.getByRole("button", { name: "Lerneinheit abschließen" }));
    expect(await screen.findByRole("button", { name: "Lerneinheit starten" })).toBeVisible();
    expect(keys).toHaveLength(2);
    expect(keys[0]).toEqual(expect.any(String));
    expect(keys[1]).toBe(keys[0]);

    await user.click(screen.getByRole("tab", { name: "Lerneinheiten" }));
    expect(await screen.findAllByText("Statistik üben")).toHaveLength(1);
  });

  it("says so when the platform already keeps the key points as first sent", async () => {
    loseFirstAnswer();
    const { user } = await openChat();
    await finishLerneinheit(user);
    await user.click(screen.getByRole("button", { name: "Lerneinheit abschließen" }));
    expect(await screen.findByRole("alert")).toBeVisible();

    const note = screen.getByRole("textbox", { name: "Kernpunkte" });
    await user.type(note, " und Median");
    await user.click(screen.getByRole("button", { name: "Lerneinheit abschließen" }));
    expect(await screen.findByText(/^Diese Lerneinheit ist schon gespeichert/)).toBeVisible();
    // The later text stays readable; it cannot be sent, nor the Lerneinheit discarded.
    expect(note).toHaveValue("Mittelwert und Median");
    expect(note).toHaveAttribute("readonly");
    expect(screen.queryByRole("button", { name: "Verwerfen" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Schließen" }));
    expect(await screen.findByRole("button", { name: "Lerneinheit starten" })).toBeVisible();
  });

  it("waits for a Lerneinheit the platform is still logging", async () => {
    const keys = firstLog(() =>
      HttpResponse.json(
        {
          success: false,
          error: "idempotency_in_progress",
          detail: "Diese Anfrage wird noch bearbeitet.",
        },
        { status: 409 },
      ),
    );
    const { user } = await openChat();
    await finishLerneinheit(user);
    await user.click(screen.getByRole("button", { name: "Lerneinheit abschließen" }));
    expect(await screen.findByRole("button", { name: "Lerneinheit starten" })).toBeVisible();
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
  });

  it("lists the logged Lerneinheiten with their totals", async () => {
    await renderApp({ path: "/lernen?pane=sessions" });
    expect(await screen.findByRole("tab", { name: "Lerneinheiten", selected: true })).toBeVisible();
    expect(screen.getByRole("tabpanel", { name: "Lerneinheiten" })).toBeVisible();
    const totals = (await screen.findByRole("heading", { name: "Summen" }))
      .parentElement as HTMLElement;
    expect(within(totals).getByText("Diese Woche")).toBeVisible();
    const list = screen.getByRole("heading", { name: "Deine Lerneinheiten" })
      .parentElement as HTMLElement;
    expect(within(list).getByText("Kapitel 2 lesen")).toBeVisible();
    expect(within(list).getByText("Begriffe geklärt")).toBeVisible();
    expect(within(list).getAllByText(/25 Minuten/).length).toBeGreaterThan(0);
  });

  it("pauses it from the settings and offers to resume", async () => {
    const user = userEvent.setup();
    await renderApp({ path: "/lernen?pane=settings" });
    const pause = await screen.findByRole("switch", { name: "Lumi pausieren" });
    expect(pause).toHaveAccessibleDescription(/Während der Pause gibt es keine Check-ins/);
    await user.click(pause);
    // Saving keeps the switch usable, so focus stays on it.
    expect(pause).toBeEnabled();
    expect(pause).toHaveFocus();
    expect(
      await screen.findByText("Lumi ist pausiert: Check-ins und Erinnerungen ruhen."),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Fortsetzen" }));
    await waitFor(() =>
      expect(screen.queryByText("Lumi ist pausiert: Check-ins und Erinnerungen ruhen.")).toBeNull(),
    );

    // The mini timer window is a setting of this PC, off until turned on.
    const mini = screen.getByRole("switch", { name: "Kleines Timer-Fenster im Vordergrund" });
    await waitFor(() => expect(mini).toBeEnabled());
    expect(mini).not.toBeChecked();
    await act(async () => {
      await user.click(mini);
    });
    await waitFor(() => expect(mini).toBeChecked());
  });
});
