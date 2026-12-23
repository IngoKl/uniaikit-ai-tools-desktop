import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { clientConfig } from "@/mocks/fixtures";
import { MOCK_COURSE_DECK_ID, MOCK_DECK_ID, resetFlashcards } from "@/mocks/flashcards";
import { STORE_KEYS } from "@/platform/bridge";
import { MOCK_PLATFORM_URL } from "@/platform/browser";
import { accentButtons } from "@/test/accent";
import { mockServer, renderApp } from "@/test/renderApp";
import { mediaName, shiftCounts } from "./flashcards";

beforeAll(() => mockServer.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  mockServer.resetHandlers();
  mockServer.events.removeAllListeners();
  resetFlashcards();
  vi.restoreAllMocks();
});
afterAll(() => mockServer.close());

const DECK_URL = `${MOCK_PLATFORM_URL}/api/v1/flashcards/decks/${MOCK_DECK_ID}`;
const COURSE_DECK_URL = `${MOCK_PLATFORM_URL}/api/v1/flashcards/decks/${MOCK_COURSE_DECK_ID}`;

function studyDeck() {
  return renderApp({ path: `/karteikarten?deck=${MOCK_DECK_ID}` });
}

/** Every rating the app sends, in order. */
function recordRatings() {
  const ratings: unknown[] = [];
  mockServer.events.on("request:start", async ({ request }) => {
    if (new URL(request.url).pathname.endsWith("/reviews/")) {
      ratings.push(await request.clone().json());
    }
  });
  return ratings;
}

describe("Lernkarten", () => {
  it("lists the decks with what is due and opens one on the web", async () => {
    const user = userEvent.setup();
    const result = await renderApp({ path: "/karteikarten" });
    const openExternal = vi.spyOn(result.services.bridge, "openExternal").mockResolvedValue();

    const list = await screen.findByRole("list", { name: "Deine Stapel" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(3);
    const biology = within(list).getByRole("region", { name: "Zellbiologie" });
    expect(within(biology).getByText("3 Karten")).toBeInTheDocument();
    expect(within(biology).getByText("Neu: 2 · Lernen: 0 · Wiederholen: 1")).toBeInTheDocument();
    const english = within(list).getByRole("region", { name: "Englisch Unit 3" });
    expect(within(english).getByText("Heute nichts fällig")).toBeInTheDocument();
    expect(within(english).getByText("Ohne Beschreibung")).toBeInTheDocument();
    const course = within(list).getByRole("region", { name: "Statistik-Grundlagen" });
    expect(within(course).getByText("Aus einem Kurs")).toBeInTheDocument();

    await user.click(
      within(biology).getByRole("button", { name: "Im Browser öffnen: Zellbiologie" }),
    );
    expect(openExternal).toHaveBeenCalledWith(
      `${MOCK_PLATFORM_URL}/user/content/flashcards/${MOCK_DECK_ID}/study/`,
    );
  });

  it("has one main action, however many decks are due", async () => {
    await renderApp({ path: "/karteikarten" });
    expect(await screen.findByRole("button", { name: "Lernen: Zellbiologie" })).toBeVisible();
    expect(accentButtons(screen.getByRole("main"))).toEqual([
      screen.getByRole("button", { name: "Heute lernen" }),
    ]);
  });

  it("opens a deck's session from the list", async () => {
    const user = userEvent.setup();
    const { router } = await renderApp({ path: "/karteikarten" });
    await user.click(await screen.findByRole("button", { name: "Lernen: Zellbiologie" }));
    expect(await screen.findByRole("heading", { name: "Zellbiologie", level: 1 })).toBeVisible();
    expect(router.state.location.search).toEqual({ deck: MOCK_DECK_ID });

    await user.click(screen.getByRole("button", { name: "Zurück zu den Stapeln" }));
    expect(await screen.findByRole("list", { name: "Deine Stapel" })).toBeVisible();
  });

  it("shows the front, reveals the back and sends the person's own rating", async () => {
    const user = userEvent.setup();
    const ratings = recordRatings();
    await studyDeck();

    expect(await screen.findByText("Mitochondrien")).toBeVisible();
    expect(screen.queryByRole("region", { name: "Rückseite" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Gut/ })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Antwort zeigen" }));
    expect(screen.getByText("Sie stellen durch Zellatmung ATP bereit.")).toBeVisible();
    const group = screen.getByRole("group", { name: "Wie gut wusstest du es?" });
    const good = within(group).getByRole("button", { name: "Gut 10 Min." });
    expect(good).toHaveFocus();
    expect(within(group).getAllByRole("button")).toHaveLength(4);

    await user.click(within(group).getByRole("button", { name: "Einfach 4 T." }));
    expect(await screen.findByText("Wo findet die Proteinbiosynthese statt?")).toBeVisible();
    expect(screen.getByRole("region", { name: "Karte 2 von 3" })).toHaveFocus();
    expect(ratings).toHaveLength(1);
    expect(ratings[0]).toMatchObject({ key: "c-mito", rating: 4 });
  });

  it("updates the counts after each rating without reshuffling the cards", async () => {
    const user = userEvent.setup();
    await studyDeck();
    await screen.findByText("Mitochondrien");
    const status = screen.getByRole("status");
    expect(status).toHaveTextContent("Neu: 2 · Lernen: 0 · Wiederholen: 1");

    await user.keyboard(" ");
    await user.keyboard("4");
    expect(await screen.findByText("Wo findet die Proteinbiosynthese statt?")).toBeVisible();
    await waitFor(() => expect(status).toHaveTextContent("Neu: 2 · Lernen: 0 · Wiederholen: 0"));
    expect(screen.getByRole("region", { name: "Karte 2 von 3" })).toBeVisible();
  });

  it("updates today's counts by the rated deck's change", async () => {
    const user = userEvent.setup();
    await renderApp({ path: "/karteikarten" });
    await user.click(await screen.findByRole("button", { name: "Heute lernen" }));
    await screen.findByRole("heading", { name: "Heute lernen", level: 1 });
    const status = screen.getByRole("status");
    const before = status.textContent;
    await user.keyboard(" ");
    await user.keyboard("4");
    await waitFor(() => expect(status.textContent).not.toBe(before));
    expect(status).toHaveTextContent(/Wiederholen: \d+/);
  });

  it("shifts a sum of counts by one deck's change", () => {
    const counts = (n: number, l: number, r: number) => ({
      new: n,
      learning: l,
      review: r,
      due: l + r,
      total: 10,
    });
    expect(shiftCounts(counts(5, 1, 4), counts(2, 0, 1), counts(1, 1, 0))).toEqual(counts(4, 2, 3));
    expect(shiftCounts(counts(0, 0, 0), counts(1, 0, 0), counts(0, 0, 0)).new).toBe(0);
  });

  it("studies with the keyboard: Space shows the answer, 1–4 rate it", async () => {
    const user = userEvent.setup();
    const ratings = recordRatings();
    await studyDeck();
    await screen.findByText("Mitochondrien");

    // A rating key does nothing before the back is shown.
    await user.keyboard("3");
    expect(ratings).toHaveLength(0);

    await user.keyboard(" ");
    expect(screen.getByRole("group", { name: "Wie gut wusstest du es?" })).toBeVisible();
    await user.keyboard("2");
    expect(await screen.findByText("Wo findet die Proteinbiosynthese statt?")).toBeVisible();
    await waitFor(() => expect(ratings).toHaveLength(1));
    expect(ratings[0]).toMatchObject({ key: "c-mito", rating: 2 });
  });

  it("rates nothing by a digit pressed outside the card", async () => {
    const user = userEvent.setup();
    const ratings = recordRatings();
    await studyDeck();
    await screen.findByText("Mitochondrien");
    await user.keyboard(" ");

    screen.getByRole("button", { name: "Zurück zu den Stapeln" }).focus();
    await user.keyboard("3");
    (document.activeElement as HTMLElement).blur();
    await user.keyboard("3");
    expect(screen.getByText("Mitochondrien")).toBeVisible();
    expect(ratings).toHaveLength(0);

    screen.getByRole("button", { name: /^Gut/ }).focus();
    await user.keyboard("3");
    await waitFor(() => expect(ratings).toHaveLength(1));
  });

  it("asks for the session again when a deck is reopened", async () => {
    const user = userEvent.setup();
    let fetched = 0;
    mockServer.events.on("request:start", ({ request }) => {
      if (new URL(request.url).pathname.endsWith("/session/")) fetched += 1;
    });
    await renderApp({ path: "/karteikarten" });
    await user.click(await screen.findByRole("button", { name: "Lernen: Zellbiologie" }));
    await user.click(await screen.findByRole("button", { name: "Antwort zeigen" }));
    await user.click(screen.getByRole("button", { name: /Einfach/ }));
    expect(await screen.findByText("Wo findet die Proteinbiosynthese statt?")).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Zurück zu den Stapeln" }));
    await user.click(await screen.findByRole("button", { name: "Lernen: Zellbiologie" }));
    expect(await screen.findByText("Wo findet die Proteinbiosynthese statt?")).toBeVisible();
    expect(screen.queryByText("Mitochondrien")).not.toBeInTheDocument();
    expect(fetched).toBe(2);
  });

  it("repeats a rating after a server error under the same Idempotency-Key", async () => {
    const user = userEvent.setup();
    const keys: (string | null)[] = [];
    mockServer.use(
      http.post(`${DECK_URL}/reviews/`, ({ request }) => {
        keys.push(request.headers.get("Idempotency-Key"));
        if (keys.length > 1) return undefined;
        return HttpResponse.json(
          { success: false, error: "server_error", detail: "Gerade geht es nicht." },
          { status: 503 },
        );
      }),
    );
    await studyDeck();
    await user.click(await screen.findByRole("button", { name: "Antwort zeigen" }));
    await user.click(screen.getByRole("button", { name: /Gut/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Gerade geht es nicht.");

    await user.click(screen.getByRole("button", { name: /Gut/ }));
    expect(await screen.findByText("Wo findet die Proteinbiosynthese statt?")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Antwort zeigen" }));
    await user.click(screen.getByRole("button", { name: /Gut/ }));
    await waitFor(() => expect(keys).toHaveLength(3));
    expect(keys[0]).toEqual(expect.any(String));
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
  });

  it("waits for a rating still at work on the platform and repeats it under the same key", async () => {
    const user = userEvent.setup();
    const keys: (string | null)[] = [];
    mockServer.use(
      http.post(`${DECK_URL}/reviews/`, ({ request }) => {
        keys.push(request.headers.get("Idempotency-Key"));
        if (keys.length > 1) return undefined;
        return HttpResponse.json(
          {
            success: false,
            error: "idempotency_in_progress",
            detail: "Diese Anfrage wird noch bearbeitet.",
          },
          { status: 409 },
        );
      }),
    );
    await studyDeck();
    await user.click(await screen.findByRole("button", { name: "Antwort zeigen" }));
    await user.click(screen.getByRole("button", { name: /Gut/ }));

    expect(
      await screen.findByText("Wo findet die Proteinbiosynthese statt?", {}, { timeout: 3000 }),
    ).toBeVisible();
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("keeps the card while the platform still works on its rating", async () => {
    const user = userEvent.setup();
    const keys: (string | null)[] = [];
    mockServer.use(
      http.post(`${DECK_URL}/reviews/`, ({ request }) => {
        keys.push(request.headers.get("Idempotency-Key"));
        return HttpResponse.json(
          {
            success: false,
            error: "idempotency_in_progress",
            detail: "Diese Anfrage wird noch bearbeitet.",
          },
          { status: 409 },
        );
      }),
    );
    await studyDeck();
    await user.click(await screen.findByRole("button", { name: "Antwort zeigen" }));
    await user.click(screen.getByRole("button", { name: /Gut/ }));

    expect(await screen.findByRole("alert", {}, { timeout: 5000 })).toBeVisible();
    expect(screen.getByText("Mitochondrien")).toBeVisible();
    expect(new Set(keys).size).toBe(1);
  });

  it("counts two keys pressed at once as one rating", async () => {
    const user = userEvent.setup();
    const ratings = recordRatings();
    await studyDeck();
    await screen.findByText("Mitochondrien");
    await user.keyboard(" ");
    // Both arrive before the view could show that the first is on its way.
    const good = screen.getByRole("button", { name: /^Gut/ });
    fireEvent.keyDown(good, { key: "3" });
    fireEvent.keyDown(good, { key: "4" });

    expect(await screen.findByText("Wo findet die Proteinbiosynthese statt?")).toBeVisible();
    expect(ratings).toEqual([expect.objectContaining({ key: "c-mito", rating: 3 })]);
  });

  /** Studies the deck of one card; `reload` answers for what comes after it. */
  async function studyLastCard(reload: () => Promise<Response | undefined>) {
    let asked = 0;
    mockServer.use(
      http.get(`${COURSE_DECK_URL}/session/`, () => {
        asked += 1;
        return asked === 2 ? reload() : undefined;
      }),
    );
    await renderApp({ path: `/karteikarten?deck=${MOCK_COURSE_DECK_ID}` });
    await screen.findByText("Was ist der Median?");
  }

  it("takes no rating while the next cards load", async () => {
    const user = userEvent.setup();
    const ratings = recordRatings();
    let arrive = () => {};
    const waiting = new Promise<undefined>((resolve) => {
      arrive = () => resolve(undefined);
    });
    await studyLastCard(() => waiting);
    await user.keyboard(" ");
    await user.keyboard("4");
    expect(await screen.findByText("Die Karten werden geladen …")).toBeVisible();

    await user.keyboard(" ");
    await user.keyboard("1");
    arrive();
    expect(await screen.findByRole("heading", { name: "Für heute geschafft" })).toBeVisible();
    expect(ratings).toEqual([expect.objectContaining({ key: "s-median", rating: 4 })]);
  });

  it("takes no rating after the next cards failed to load", async () => {
    const user = userEvent.setup();
    const ratings = recordRatings();
    await studyLastCard(async () =>
      HttpResponse.json(
        { success: false, error: "server_error", detail: "Gerade geht es nicht." },
        { status: 503 },
      ),
    );
    await user.keyboard(" ");
    await user.keyboard("4");
    expect(await screen.findByRole("alert")).toHaveTextContent("Gerade geht es nicht.");

    await user.keyboard(" ");
    await user.keyboard("1");
    await user.click(screen.getByRole("button", { name: "Erneut versuchen" }));
    expect(await screen.findByRole("heading", { name: "Für heute geschafft" })).toBeVisible();
    expect(ratings).toEqual([expect.objectContaining({ key: "s-median", rating: 4 })]);
  });

  it("moves on when the platform already holds the card's rating", async () => {
    const user = userEvent.setup();
    let calls = 0;
    mockServer.use(
      http.post(`${DECK_URL}/reviews/`, () => {
        calls += 1;
        return calls === 1
          ? HttpResponse.json(
              { success: false, error: "server_error", detail: "Gerade geht es nicht." },
              { status: 503 },
            )
          : HttpResponse.json(
              {
                success: false,
                error: "idempotency_key_reused",
                detail: "Diese Anfrage kam schon einmal mit anderem Inhalt.",
              },
              { status: 422 },
            );
      }),
    );
    await studyDeck();
    await user.click(await screen.findByRole("button", { name: "Antwort zeigen" }));
    await user.click(screen.getByRole("button", { name: /Gut/ }));
    await screen.findByRole("alert");

    await user.click(screen.getByRole("button", { name: /Einfach/ }));
    expect(await screen.findByText("Wo findet die Proteinbiosynthese statt?")).toBeVisible();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("leaves Space to a focused button", async () => {
    const user = userEvent.setup();
    await studyDeck();
    await screen.findByText("Mitochondrien");
    screen.getByRole("button", { name: "Zurück zu den Stapeln" }).focus();
    await user.keyboard(" ");
    // The button took the key: back on the list, the answer never shown.
    expect(await screen.findByRole("list", { name: "Deine Stapel" })).toBeVisible();
    expect(screen.queryByRole("group", { name: "Wie gut wusstest du es?" })).toBeNull();
  });

  it("does not take keys meant for the answer box", async () => {
    const user = userEvent.setup();
    await studyDeck();
    await screen.findByText("Mitochondrien");
    const box = screen.getByRole("textbox", { name: "Deine Antwort (optional)" });
    await user.type(box, "ATP 1");
    expect(box).toHaveValue("ATP 1");
    expect(screen.queryByRole("group", { name: "Wie gut wusstest du es?" })).toBeNull();
  });

  it("keeps a typed answer when the person leaves the card, until it is rated", async () => {
    const user = userEvent.setup();
    const { services } = await studyDeck();
    const kept = () => services.bridge.store.get(STORE_KEYS.drafts);
    const box = () => screen.findByRole("textbox", { name: "Deine Antwort (optional)" });
    await user.type(await box(), "Energie");
    await user.click(screen.getByRole("button", { name: "Zurück zu den Stapeln" }));
    await user.click(await screen.findByRole("button", { name: "Lernen: Zellbiologie" }));
    expect(await box()).toHaveValue("Energie");
    await waitFor(async () =>
      expect(await kept()).toEqual({ [`card/${MOCK_DECK_ID}/c-mito`]: "Energie" }),
    );

    await user.click(screen.getByRole("button", { name: "Antwort zeigen" }));
    await user.click(screen.getByRole("button", { name: /Gut/ }));
    expect(await screen.findByText("Wo findet die Proteinbiosynthese statt?")).toBeVisible();
    expect(await box()).toHaveValue("");
    await waitFor(async () => expect(await kept()).toBeNull());
  });

  it("asks the model to check a typed answer before the back is shown", async () => {
    const user = userEvent.setup();
    await studyDeck();
    await screen.findByText("Mitochondrien");
    // Help that would give the answer away waits for the back.
    expect(screen.queryByRole("button", { name: "Erklär mir die Karte" })).toBeNull();

    await user.type(screen.getByRole("textbox", { name: "Deine Antwort (optional)" }), "Energie");
    await user.click(screen.getByRole("button", { name: "Antwort prüfen" }));
    const help = await screen.findByText(/Deine Antwort „Energie“ trifft den Kern/);
    expect(help).toBeVisible();
    expect(screen.getByText("Vom Modell geschrieben; es kann sich irren.")).toBeVisible();
  });

  it("explains a card once the back is shown", async () => {
    const user = userEvent.setup();
    await studyDeck();
    await user.click(await screen.findByRole("button", { name: "Antwort zeigen" }));
    await user.click(screen.getByRole("button", { name: "Erklär mir die Karte" }));
    expect(await screen.findByText("Erklärung:")).toBeVisible();
  });

  it("shows the server's reason when the model's help is refused", async () => {
    const user = userEvent.setup();
    mockServer.use(
      http.post(`${DECK_URL}/assist/`, () =>
        HttpResponse.json(
          {
            success: false,
            error: "insufficient_credits",
            detail: "Dein Guthaben reicht dafür nicht.",
          },
          { status: 402 },
        ),
      ),
    );
    await studyDeck();
    await user.click(await screen.findByRole("button", { name: "Antwort zeigen" }));
    await user.click(screen.getByRole("button", { name: "Beispiel" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Dein Guthaben reicht dafür nicht.");
  });

  it("loads a card's image through the platform client", async () => {
    const user = userEvent.setup();
    // jsdom has no object URLs; give the class a pair for this test only.
    Object.assign(URL, { createObjectURL: () => "blob:mock/ribosom", revokeObjectURL: () => {} });
    onTestFinished(() => {
      Reflect.deleteProperty(URL, "createObjectURL");
      Reflect.deleteProperty(URL, "revokeObjectURL");
    });
    const requested: string[] = [];
    mockServer.events.on("request:start", ({ request }) => {
      if (request.url.includes("/media/")) requested.push(new URL(request.url).pathname);
    });
    await studyDeck();
    await user.click(await screen.findByRole("button", { name: "Antwort zeigen" }));
    await user.click(screen.getByRole("button", { name: /Einfach/ }));
    await user.click(await screen.findByRole("button", { name: "Antwort zeigen" }));

    const back = screen.getByRole("region", { name: "Rückseite" });
    await waitFor(() =>
      expect(back.querySelector("img")?.getAttribute("src")).toBe("blob:mock/ribosom"),
    );
    expect(requested).toEqual([`/api/v1/flashcards/decks/${MOCK_DECK_ID}/media/ribosom.png`]);
    // The Markdown's own image is not loaded; its description stands in.
    expect(within(back).getByText("[Ribosom]")).toBeInTheDocument();
  });

  it("plays a card's sound and reads a side aloud on request", async () => {
    const user = userEvent.setup();
    let made = 0;
    Object.assign(URL, {
      createObjectURL: () => {
        made += 1;
        return `blob:mock/${made}`;
      },
      revokeObjectURL: () => {},
    });
    onTestFinished(() => {
      Reflect.deleteProperty(URL, "createObjectURL");
      Reflect.deleteProperty(URL, "revokeObjectURL");
    });
    const spoken: unknown[] = [];
    mockServer.events.on("request:start", async ({ request }) => {
      if (new URL(request.url).pathname.endsWith("/speak/")) {
        spoken.push(await request.clone().json());
      }
    });
    await studyDeck();
    for (let card = 0; card < 2; card += 1) {
      await user.click(await screen.findByRole("button", { name: "Antwort zeigen" }));
      await user.click(screen.getByRole("button", { name: /Einfach/ }));
    }
    const front = await screen.findByRole("region", { name: "Vorderseite" });
    await waitFor(() =>
      expect(within(front).getByLabelText("Vorderseite: Tonaufnahme 1")).toHaveAttribute(
        "src",
        expect.stringMatching(/^blob:mock\//),
      ),
    );
    await user.click(within(front).getByRole("button", { name: "Vorderseite vorlesen" }));
    expect(await within(front).findByLabelText("Vorgelesen")).toHaveAttribute(
      "src",
      expect.stringMatching(/^blob:mock\//),
    );
    expect(spoken).toEqual([{ key: "c-kern", side: "front" }]);

    mockServer.use(
      http.post(`${DECK_URL}/speak/`, () =>
        HttpResponse.json(
          {
            success: false,
            error: "flashcard_speech_unavailable",
            detail: "Vorlesen ist hier nicht verfügbar.",
          },
          { status: 403 },
        ),
      ),
    );
    await user.click(screen.getByRole("button", { name: "Antwort zeigen" }));
    const back = screen.getByRole("region", { name: "Rückseite" });
    await user.click(within(back).getByRole("button", { name: "Rückseite vorlesen" }));
    expect(await within(back).findByRole("alert")).toHaveTextContent(
      "Vorlesen ist hier nicht verfügbar.",
    );
  });

  it("plays one sound at a time and stops a card's sounds when the next card shows", async () => {
    const user = userEvent.setup();
    let made = 0;
    Object.assign(URL, {
      createObjectURL: () => {
        made += 1;
        return `blob:mock/${made}`;
      },
      revokeObjectURL: () => {},
    });
    onTestFinished(() => {
      Reflect.deleteProperty(URL, "createObjectURL");
      Reflect.deleteProperty(URL, "revokeObjectURL");
    });
    const paused: HTMLMediaElement[] = [];
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(function (
      this: HTMLMediaElement,
    ) {
      paused.push(this);
    });
    await studyDeck();
    const firstFront = await screen.findByRole("region", { name: "Vorderseite" });
    await user.click(screen.getByRole("button", { name: "Antwort zeigen" }));
    await user.click(screen.getByRole("button", { name: /Einfach/ }));
    await screen.findByText("Wo findet die Proteinbiosynthese statt?");
    expect(firstFront.isConnected).toBe(false);

    await user.click(screen.getByRole("button", { name: "Antwort zeigen" }));
    await user.click(screen.getByRole("button", { name: /Einfach/ }));
    const front = await screen.findByRole("region", { name: "Vorderseite" });
    await user.click(within(front).getByRole("button", { name: "Vorderseite vorlesen" }));
    const frontSpoken = await within(front).findByLabelText("Vorgelesen");
    const recording = within(front).getByLabelText("Vorderseite: Tonaufnahme 1");
    await user.click(screen.getByRole("button", { name: "Antwort zeigen" }));
    const back = screen.getByRole("region", { name: "Rückseite" });
    await user.click(within(back).getByRole("button", { name: "Rückseite vorlesen" }));
    const backSpoken = await within(back).findByLabelText("Vorgelesen");

    backSpoken.dispatchEvent(new Event("play"));
    expect(paused).toEqual(expect.arrayContaining([frontSpoken, recording]));
    expect(paused).not.toContain(backSpoken);
  });

  it("leaves the keys to an open dialog over the card", async () => {
    const user = userEvent.setup();
    const ratings = recordRatings();
    await studyDeck();
    await screen.findByText("Mitochondrien");
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    const inside = document.createElement("div");
    inside.tabIndex = -1;
    dialog.append(inside);
    document.body.append(dialog);
    onTestFinished(() => dialog.remove());

    inside.focus();
    await user.keyboard(" ");
    expect(screen.queryByRole("region", { name: "Rückseite" })).not.toBeInTheDocument();

    dialog.remove();
    await user.click(screen.getByRole("button", { name: "Antwort zeigen" }));
    document.body.append(dialog);
    inside.focus();
    await user.keyboard("3");
    expect(ratings).toHaveLength(0);
  });

  it("says so when nothing is due and fetches again after the last card", async () => {
    const user = userEvent.setup();
    await renderApp({ path: "/karteikarten?deck=e1a4c7b3-9d2f-4e68-b5a0-1c3f7d9e2b03" });
    await user.click(await screen.findByRole("button", { name: "Antwort zeigen" }));
    await user.click(screen.getByRole("button", { name: /Gut/ }));
    expect(await screen.findByRole("heading", { name: "Für heute geschafft" })).toBeVisible();
  });

  it("labels cards handed out ahead of time instead of counting zero", async () => {
    mockServer.use(
      http.get(`${MOCK_PLATFORM_URL}/api/v1/flashcards/today/`, () =>
        HttpResponse.json({
          success: true,
          items: [
            {
              key: "c-mito",
              card_id: "c-mito",
              is_new: false,
              deck_id: MOCK_DECK_ID,
              deck_title: "Zellbiologie",
              front: { markdown: "Welche Aufgabe haben Mitochondrien?", media: [], audio: [] },
              back: { markdown: "ATP", media: [] },
              previews: [],
            },
          ],
          counts: { new: 0, learning: 0, review: 0, due: 0, total: 3 },
          speech: false,
        }),
      ),
    );
    await renderApp({ path: "/karteikarten?today=true" });
    expect(await screen.findByText("Welche Aufgabe haben Mitochondrien?")).toBeVisible();
    expect(screen.getByRole("status")).toHaveTextContent(
      "Vorauslernen: Gerade ist nichts fällig. Diese Karten kämen in wenigen Minuten wieder dran.",
    );
    expect(screen.queryByText(/Neu: 0/)).not.toBeInTheDocument();
  });

  it("studies today across every deck and rates each item in its own deck", async () => {
    const user = userEvent.setup();
    const ratings: string[] = [];
    mockServer.events.on("request:start", ({ request }) => {
      const path = new URL(request.url).pathname;
      if (path.endsWith("/reviews/")) ratings.push(path);
    });
    const { router } = await renderApp({ path: "/karteikarten" });
    await user.click(await screen.findByRole("button", { name: "Heute lernen" }));
    expect(await screen.findByRole("heading", { name: "Heute lernen", level: 1 })).toBeVisible();
    expect(router.state.location.search).toEqual({ today: true });
    expect(screen.getByText("Aus „Zellbiologie“")).toBeVisible();
    await user.keyboard(" ");
    await user.keyboard("3");
    await waitFor(() => expect(ratings).toHaveLength(1));
    expect(ratings[0]).toBe(`/api/v1/flashcards/decks/${MOCK_DECK_ID}/reviews/`);
    // The next card shows once the rating is answered.
    expect(await screen.findByRole("button", { name: "Antwort zeigen" })).toBeVisible();
  });

  it("shows a deck's exam date and, when done, what comes due next", async () => {
    const user = userEvent.setup();
    const result = await renderApp({ path: "/karteikarten" });
    const list = await screen.findByRole("list", { name: "Deine Stapel" });
    const biology = within(list).getByRole("region", { name: "Zellbiologie" });
    expect(within(biology).getByText(/^Prüfung am /)).toBeInTheDocument();
    await result.router.navigate({ to: "/karteikarten", search: { deck: MOCK_DECK_ID } });
    expect(await screen.findByText(/^Prüfung am /)).toBeVisible();
    await result.router.navigate({
      to: "/karteikarten",
      search: { deck: "e1a4c7b3-9d2f-4e68-b5a0-1c3f7d9e2b03" },
    });
    await user.click(await screen.findByRole("button", { name: "Antwort zeigen" }));
    await user.click(screen.getByRole("button", { name: /Einfach/ }));
    expect(await screen.findByRole("heading", { name: "Für heute geschafft" })).toBeVisible();
    const forecast = screen.getByRole("region", { name: "Fällig in den nächsten 7 Tagen" });
    expect(within(forecast).getByText("Heute")).toBeInTheDocument();
    expect(within(forecast).getByText("Morgen")).toBeInTheDocument();
  });

  it("shows the server's reason for a deck it cannot open", async () => {
    await renderApp({ path: "/karteikarten?deck=gibt-es-nicht" });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Diesen Stapel gibt es nicht oder du darfst ihn nicht öffnen.",
    );
    expect(screen.getByRole("button", { name: "Zurück zu den Stapeln" })).toBeVisible();
  });

  it("says so when flashcards are switched off", async () => {
    mockServer.use(
      http.get(`${MOCK_PLATFORM_URL}/api/v1/client/config/`, () =>
        HttpResponse.json({
          ...clientConfig,
          features: { ...clientConfig.features, flashcards: false },
        }),
      ),
    );
    await renderApp({ path: "/karteikarten" });
    expect(
      await screen.findByText("Lernkarten sind auf UniAiKit (Mock) ausgeschaltet."),
    ).toBeVisible();
  });
});

describe("mediaName", () => {
  it("takes the name after medien/", () => {
    expect(mediaName("medien/ribosom.png")).toBe("ribosom.png");
    expect(mediaName("bild.png")).toBe("bild.png");
  });
});
