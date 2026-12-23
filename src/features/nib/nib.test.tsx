import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clientConfig } from "@/mocks/fixtures";
import { nibMock, resetNibMock } from "@/mocks/nib";
import { MOCK_PLATFORM_URL } from "@/platform/browser";
import { holdRunEvents, mockServer, renderApp } from "@/test/renderApp";
import {
  NIB_PET_KEY,
  NIB_PET_REMINDER_MINUTES_KEY,
  NIB_PET_REMINDERS_KEY,
  NIB_PET_WANDER_KEY,
} from "./nib";
import { TRANSCRIPT_KEY } from "./transcript";

beforeAll(() => mockServer.listen({ onUnhandledFrame: "error" }));
beforeEach(() => resetNibMock());
afterEach(() => mockServer.resetHandlers());
afterAll(() => mockServer.close());

const base = MOCK_PLATFORM_URL;
const answers = () => screen.getAllByRole("article", { name: "Antwort von Nib", hidden: true });
const composer = () => screen.getByRole("textbox", { name: "Nachricht an Nib" });

/**
 * A confirmation dialog. Under jsdom, Fluent's focus trap (tabster) now and then leaves
 * the open dialog, or the page after it closed, marked aria-hidden (its name then is
 * not computed); the inbox tests show the same. So these queries include hidden
 * elements and find the dialog by its title text; its role and buttons are still checked.
 */
const findDialog = async (title: string) => {
  let found: HTMLElement | undefined;
  await waitFor(() => {
    found = screen
      .getAllByRole("alertdialog", { hidden: true })
      .find((dialog) => dialog.textContent?.startsWith(title));
    expect(found).toBeDefined();
  });
  return found as HTMLElement;
};
const dialogButton = (dialog: HTMLElement, name: string) =>
  within(dialog).getByRole("button", { name, hidden: true });

async function openWithWelcome() {
  const view = await renderApp({ path: "/nib" });
  await waitFor(() => expect(answers()[0]).toHaveTextContent(/Schön, dass du da bist/));
  return view;
}

async function sendMessage(user: ReturnType<typeof userEvent.setup>, text: string) {
  await user.type(composer(), text);
  await user.click(screen.getByRole("button", { name: "Senden" }));
  await screen.findByRole("heading", { name: "Notiz an dich" });
}

describe("Nib", () => {
  it("tells the person they are chatting with an AI", async () => {
    await openWithWelcome();

    expect(
      screen.getByText(
        "Du chattest mit einer KI. Die Antworten werden automatisch erzeugt und können Fehler enthalten.",
      ),
    ).toBeVisible();
  });

  it("starts Nibdive from its header when the platform offers it", async () => {
    const user = userEvent.setup();
    const { services } = await openWithWelcome();
    const open = vi.spyOn(services.bridge.agentPill, "open");

    await user.click(screen.getByRole("button", { name: "Nibdive starten" }));

    expect(open).toHaveBeenCalledTimes(1);
  });

  it("offers no Nibdive button when the platform does not offer Nibdive", async () => {
    mockServer.use(
      http.get(`${base}/api/v1/client/config/`, () =>
        HttpResponse.json({
          ...clientConfig,
          features: { ...clientConfig.features, computer_use: false },
        }),
      ),
    );
    await openWithWelcome();

    expect(screen.queryByRole("button", { name: "Nibdive starten" })).not.toBeInTheDocument();
  });

  it("greets on first open and keeps the transcript in the local store", async () => {
    const { services } = await openWithWelcome();

    expect(screen.getByRole("heading", { level: 1, name: "Nib" })).toBeVisible();
    expect(nibMock.turns).toEqual([{ kind: "welcome" }]);
    expect(answers()).toHaveLength(1);
    // The greeting's quick replies.
    expect(screen.getByRole("group", { name: "Schnellantworten" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Erzähl mir von dir" })).toBeVisible();
    // The answer is announced.
    expect(screen.getAllByRole("status").some((s) => s.textContent?.includes("Nib: Hallo"))).toBe(
      true,
    );

    await waitFor(async () => {
      const stored = (await services.bridge.store.get(TRANSCRIPT_KEY)) as {
        messages: { role: string; signature?: string }[];
      };
      expect(stored.messages).toHaveLength(1);
      expect(stored.messages[0]).toMatchObject({ role: "assistant", signature: "sig-welcome-1" });
    });

    // A quick reply goes away while its turn runs: focus waits in the composer.
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Erzähl mir von dir" }));
    expect(composer()).toHaveFocus();
    await waitFor(() => expect(answers()).toHaveLength(2));
    expect(composer()).toHaveFocus();
  });

  it("sends a turn with the signed history and shows the answer's cards", async () => {
    const user = userEvent.setup();
    await openWithWelcome();

    await sendMessage(user, "Welche Werkzeuge gibt es?");

    expect(nibMock.turns[1]).toEqual({
      kind: "message",
      message: "Welche Werkzeuge gibt es?",
      conversation: [
        {
          role: "assistant",
          content: "Hallo, ich bin **Nib**! Schön, dass du da bist. Wobei kann ich dir helfen?",
          signature: "sig-welcome-1",
        },
        { role: "user", content: "Welche Werkzeuge gibt es?" },
      ],
    });
    expect(screen.getByRole("article", { name: "Deine Nachricht" })).toHaveTextContent(
      "Welche Werkzeuge gibt es?",
    );
    const answer = answers()[1] as HTMLElement;
    expect(within(answer).getByText("Zusammenfassung", { selector: "strong" })).toBeVisible();

    // Suggested tools: the desktop tool opens in the app, the chatbot on the web.
    const suggestions = within(answer).getByRole("list", { name: "Passende Werkzeuge" });
    const open = await within(suggestions).findByRole("button", {
      name: "Zusammenfassung öffnen",
    });
    expect(
      within(suggestions).getByRole("button", { name: "Allgemeiner Assistent im Browser öffnen" }),
    ).toBeVisible();

    // Quick replies of the new answer replace the greeting's.
    expect(screen.getByRole("button", { name: "Ja, gern" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Erzähl mir von dir" })).not.toBeInTheDocument();

    // The unlocked achievement shows as a toast.
    expect(await screen.findByText(/Erstes Gespräch/)).toBeVisible();

    await user.click(open);
    expect(await screen.findByRole("heading", { level: 1, name: "Zusammenfassung" })).toBeVisible();
  });

  it("runs a proposal with the edited text and undoes it", async () => {
    const user = userEvent.setup();
    await openWithWelcome();
    await sendMessage(user, "Leg mir eine Notiz an");

    const card = screen.getByRole("article", { name: "Notiz an dich" });
    // One level below the page's h1.
    expect(within(card).getByRole("heading", { level: 2, name: "Notiz an dich" })).toBeVisible();
    const field = within(card).getByRole("textbox", { name: /Text der Notiz/ });
    expect(field).toHaveValue("Werkzeug „Zusammenfassung“ ausprobieren.");
    await user.clear(field);
    await user.type(field, "Morgen ausprobieren");
    await user.click(within(card).getByRole("button", { name: "Ausführen" }));

    const status = await screen.findByText(/Die Notiz liegt in deinen Nachrichten/);
    expect(status.closest("[role=status]")).toHaveFocus();
    expect(nibMock.approvals.get("nib-proposal-2")).toEqual({ text: "Morgen ausprobieren" });

    await user.click(screen.getByRole("button", { name: "Rückgängig machen" }));
    expect(await screen.findByText(/Rückgängig gemacht/)).toBeVisible();
    expect(nibMock.proposals.get("nib-proposal-2")).toBe("undone");
  });

  it("rejects a proposal", async () => {
    const user = userEvent.setup();
    await openWithWelcome();
    await sendMessage(user, "Leg mir eine Notiz an");

    const card = screen.getByRole("article", { name: "Notiz an dich" });
    await user.click(within(card).getByRole("button", { name: "Ablehnen" }));
    expect(await screen.findByText(/Abgelehnt\./)).toBeVisible();
    expect(nibMock.proposals.get("nib-proposal-2")).toBe("dismissed");
  });

  it("starts over after asking, and greets again", async () => {
    const user = userEvent.setup();
    const { services } = await openWithWelcome();
    await sendMessage(user, "Hallo Nib");
    expect(answers()).toHaveLength(2);

    await user.click(screen.getByRole("button", { name: "Neu beginnen" }));
    const dialog = await findDialog("Neu beginnen?");
    expect(dialog).toHaveTextContent("Alle bisherigen Nachrichten gehen verloren.");
    await user.click(dialogButton(dialog, "Neu beginnen"));

    await waitFor(() => expect(nibMock.turns).toHaveLength(3));
    expect(nibMock.turns[2]).toEqual({ kind: "welcome" });
    await waitFor(() => expect(answers()).toHaveLength(1));
    expect(
      screen.queryByRole("article", { name: "Deine Nachricht", hidden: true }),
    ).not.toBeInTheDocument();
    await waitFor(async () => {
      const stored = (await services.bridge.store.get(TRANSCRIPT_KEY)) as {
        messages: unknown[];
      };
      expect(stored.messages).toHaveLength(1);
    });
  });

  it("deletes messages older than 30 days when the transcript is read", async () => {
    const { services, router } = await renderApp({ path: "/" });
    const message = (content: string, at: string) => ({ id: content, role: "user", content, at });
    await services.bridge.store.set(TRANSCRIPT_KEY, {
      version: 1,
      messages: [
        message("Alte Frage", new Date(Date.now() - 31 * 24 * 3600 * 1000).toISOString()),
        message("Frische Frage", new Date(Date.now() - 24 * 3600 * 1000).toISOString()),
      ],
    });

    await router.navigate({ to: "/nib" });

    expect(await screen.findByText("Frische Frage")).toBeVisible();
    expect(screen.queryByText("Alte Frage")).not.toBeInTheDocument();
    await waitFor(async () => {
      const stored = (await services.bridge.store.get(TRANSCRIPT_KEY)) as {
        messages: { content: string }[];
      };
      expect(stored.messages.map((m) => m.content)).not.toContain("Alte Frage");
    });
  });

  it("keeps a refused message as unsent with the server's reason, and sends it again", async () => {
    const user = userEvent.setup();
    await openWithWelcome();
    mockServer.use(
      http.post(
        `${base}/api/v1/assistants/nib/turns/`,
        () =>
          HttpResponse.json(
            {
              success: false,
              error: "rate_limited",
              detail:
                "Du hast Nib gerade sehr oft geschrieben. Versuche es in einer Minute wieder.",
            },
            { status: 429, headers: { "Retry-After": "60" } },
          ),
        { once: true },
      ),
    );

    await user.type(composer(), "Noch eine Frage");
    await user.click(screen.getByRole("button", { name: "Senden" }));

    const conversation = screen.getByRole("list", { name: "Unterhaltung" });
    expect(
      await within(conversation).findByText(
        "Nicht gesendet: Du hast Nib gerade sehr oft geschrieben. Versuche es in einer Minute wieder.",
      ),
    ).toBeVisible();
    expect(nibMock.turns).toHaveLength(1);

    await user.click(screen.getByRole("button", { name: "Erneut senden" }));
    await screen.findByRole("heading", { name: "Notiz an dich" });
    expect(screen.queryByText(/Nicht gesendet/)).not.toBeInTheDocument();
    // The unsent copy is not part of the history.
    expect(nibMock.turns[1]?.conversation?.filter((m) => m.role === "user")).toHaveLength(1);
  });

  it.each([
    ["another view is", { to: "/" }],
    ["Nib's settings are", { to: "/nib", search: { pane: "settings" } }],
  ] as const)("keeps an answer that comes while %s open", async (_, elsewhere) => {
    const user = userEvent.setup();
    const { router, services } = await openWithWelcome();
    const release = holdRunEvents();
    await user.type(composer(), "Welche Werkzeuge gibt es?");
    await user.click(screen.getByRole("button", { name: "Senden" }));
    await waitFor(() => expect(nibMock.turns).toHaveLength(2));

    await router.navigate(elsewhere);
    await waitFor(() => expect(screen.queryByText("Welche Werkzeuge gibt es?")).toBeNull());
    release();
    await waitFor(async () => {
      const stored = (await services.bridge.store.get(TRANSCRIPT_KEY)) as {
        messages: { role: string }[];
      };
      expect(stored.messages.map((m) => m.role)).toEqual(["assistant", "user", "assistant"]);
    });

    await router.navigate({ to: "/nib" });
    expect(await screen.findByRole("heading", { name: "Notiz an dich" })).toBeVisible();
    expect(answers()).toHaveLength(2);
    expect(nibMock.turns).toHaveLength(2);
  });

  it("offers a message again that failed while another view was open", async () => {
    const user = userEvent.setup();
    const { router, services } = await openWithWelcome();
    let refuse = () => {};
    const refused = new Promise<void>((resolve) => {
      refuse = resolve;
    });
    mockServer.use(
      http.post(
        `${base}/api/v1/assistants/nib/turns/`,
        async () => {
          await refused;
          return HttpResponse.json(
            { success: false, error: "rate_limited", detail: "Versuche es gleich noch einmal." },
            { status: 429 },
          );
        },
        { once: true },
      ),
    );
    await user.type(composer(), "Noch eine Frage{Enter}");

    await router.navigate({ to: "/" });
    await waitFor(() => expect(screen.queryByText("Noch eine Frage")).toBeNull());
    refuse();
    await waitFor(async () => {
      const stored = (await services.bridge.store.get(TRANSCRIPT_KEY)) as {
        messages: { unsent?: unknown }[];
      };
      expect(stored.messages.at(-1)?.unsent).toBeDefined();
    });

    await router.navigate({ to: "/nib" });
    expect(
      await screen.findByText("Nicht gesendet: Versuche es gleich noch einmal."),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "Erneut senden" })).toBeVisible();
  });

  it("greets once when the person looks elsewhere before the welcome is there", async () => {
    const user = userEvent.setup();
    const release = holdRunEvents();
    const { router } = await renderApp({ path: "/nib" });
    const title = { level: 1, name: "Nib" };
    await waitFor(() => expect(nibMock.turns).toHaveLength(1));

    await router.navigate({ to: "/" });
    await waitFor(() => expect(screen.queryByRole("heading", title)).not.toBeInTheDocument());
    await router.navigate({ to: "/nib" });
    await screen.findByRole("heading", title);
    release();

    await waitFor(() => expect(answers()[0]).toHaveTextContent(/Schön, dass du da bist/));
    await user.type(composer(), "Welche Werkzeuge gibt es?{Enter}");
    await screen.findByRole("heading", { name: "Notiz an dich" });
    expect(nibMock.turns.map((turn) => turn.kind)).toEqual(["welcome", "message"]);
  });

  it("neither greets nor writes while the stored transcript cannot be read", async () => {
    const user = userEvent.setup();
    let failing = true;
    const read = Storage.prototype.getItem;
    const getItem = vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (
      this: Storage,
      key: string,
    ) {
      if (failing && key.endsWith(TRANSCRIPT_KEY)) throw new Error("store unavailable");
      return read.call(this, key);
    });
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    try {
      await renderApp({ path: "/nib" });
      const alert = await screen.findByRole("alert");
      expect(nibMock.turns).toHaveLength(0);
      expect(screen.queryByRole("textbox", { name: "Nachricht an Nib" })).not.toBeInTheDocument();
      expect(setItem.mock.calls.some(([key]) => key.endsWith(TRANSCRIPT_KEY))).toBe(false);

      failing = false;
      await user.click(within(alert).getByRole("button", { name: "Erneut versuchen" }));
      await waitFor(() => expect(answers()[0]).toHaveTextContent(/Schön, dass du da bist/));
      expect(nibMock.turns).toEqual([{ kind: "welcome" }]);
    } finally {
      getItem.mockRestore();
      setItem.mockRestore();
    }
  });

  it("shows the server's sentence when Nib is not offered in the app", async () => {
    mockServer.use(
      http.get(`${base}/api/v1/assistants/nib/`, () =>
        HttpResponse.json(
          {
            success: false,
            error: "nib_disabled",
            detail: "Nib ist in der Desktop-App nicht freigeschaltet.",
          },
          { status: 403 },
        ),
      ),
    );
    await renderApp({ path: "/nib" });
    expect(
      await screen.findByText("Nib ist in der Desktop-App nicht freigeschaltet."),
    ).toBeVisible();
    expect(screen.queryByRole("textbox", { name: "Nachricht an Nib" })).not.toBeInTheDocument();
    expect(nibMock.turns).toHaveLength(0);
  });

  it("shows a refused welcome (no credits) as an alert", async () => {
    mockServer.use(
      http.post(`${base}/api/v1/assistants/nib/turns/`, () =>
        HttpResponse.json(
          {
            success: false,
            error: "insufficient_credits",
            detail: "Dein Guthaben reicht für Nib gerade nicht aus.",
          },
          { status: 402 },
        ),
      ),
    );
    await renderApp({ path: "/nib" });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Dein Guthaben reicht für Nib gerade nicht aus.",
    );
  });

  it("offers to switch Nib on when the person switched it off", async () => {
    const user = userEvent.setup();
    nibMock.profile = { ...nibMock.profile, enabled: false, active: false };
    await renderApp({ path: "/nib" });

    expect(await screen.findByText(/Nib ist für dich ausgeschaltet/)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Nib einschalten" }));
    await waitFor(() => expect(answers()[0]).toHaveTextContent(/Schön, dass du da bist/));
    expect(nibMock.profile.enabled).toBe(true);
  });
});

describe("Nib settings", () => {
  it("is linked from Einstellungen", async () => {
    const user = userEvent.setup();
    const { router } = await renderApp({ path: "/settings" });
    await user.click(await screen.findByRole("button", { name: "Nib-Einstellungen" }));
    await waitFor(() => expect(router.state.location.search).toEqual({ pane: "settings" }));
    expect(
      await screen.findByRole("heading", { level: 1, name: "Nib-Einstellungen" }),
    ).toBeVisible();
  });

  it("changes switches and tone, with the server's consent text", async () => {
    const user = userEvent.setup();
    await renderApp({ path: "/nib?pane=settings" });

    const nibSwitch = await screen.findByRole("switch", { name: "Nib insgesamt" });
    expect(nibSwitch).toBeChecked();
    const memory = screen.getByRole("switch", { name: "Erinnerungen" });
    expect(memory).toHaveAccessibleDescription(/Nib leitet aus deinen Nachrichten Erinnerungen ab/);

    await user.click(memory);
    await waitFor(() => expect(nibMock.profile.memory_enabled).toBe(false));
    expect(
      await screen.findByText(/Wenn du Erinnerungen einschaltest, stimmst du zu/),
    ).toBeVisible();

    await user.click(screen.getByRole("switch", { name: "Automatisches Archivieren" }));
    await waitFor(() => expect(nibMock.profile.memory_auto_archive_enabled).toBe(true));

    const playful = screen.getByRole("slider", { name: /Spielerisch/ });
    fireEvent.change(playful, { target: { value: "4" } });
    await user.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(nibMock.profile.tone.playful).toBe(4));
    expect(await screen.findByText("Gespeichert.")).toBeVisible();

    // Outfit and ghost.md stay on the web.
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    await user.click(screen.getByRole("button", { name: "Im Browser öffnen" }));
    expect(open).toHaveBeenCalledWith(
      "https://platform.mock/nib/einstellungen/",
      "_blank",
      "noopener,noreferrer",
    );
    open.mockRestore();
  });

  it("shows the server's reason when a setting is refused", async () => {
    const user = userEvent.setup();
    mockServer.use(
      http.patch(`${base}/api/v1/assistants/nib/settings/`, () =>
        HttpResponse.json(
          { success: false, error: "nib_switched_off", detail: "Schalte Nib zuerst ein." },
          { status: 409 },
        ),
      ),
    );
    await renderApp({ path: "/nib?pane=settings" });
    await user.click(await screen.findByRole("switch", { name: "Automatisches Archivieren" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Schalte Nib zuerst ein.");
  });

  it("confirms memories, and deletes after asking", async () => {
    const user = userEvent.setup();
    await renderApp({ path: "/nib?pane=settings" });

    expect(await screen.findByRole("heading", { name: "Erinnerungen (2)" })).toBeVisible();
    await user.click(
      screen.getByRole("button", { name: "Bestätigen, noch aktuell: Projekt Klimawoche" }),
    );
    expect(await screen.findByText("„Projekt Klimawoche“ ist bestätigt.")).toBeVisible();
    expect(screen.getByText(/läuft ab: 2027-02-01/)).toBeVisible();

    // Each dialog is opened once: Fluent's dialog does not finish closing under jsdom.
    await user.click(screen.getByRole("button", { name: "Löschen: Unterrichtet Mathematik" }));
    const dialog = await findDialog("Erinnerung löschen?");
    expect(dialog).toHaveTextContent("„Unterrichtet Mathematik“ wirklich löschen?");
    await user.click(dialogButton(dialog, "Abbrechen"));
    expect(nibMock.memories).toHaveLength(2);

    await user.click(
      screen.getByRole("button", { name: "Alle Erinnerungen löschen", hidden: true }),
    );
    const all = await findDialog("Alle Erinnerungen löschen?");
    expect(all).toHaveTextContent("unwiderruflich entfernt");
    await user.click(dialogButton(all, "Alle Erinnerungen löschen"));
    expect(await screen.findByText("2 Erinnerungen gelöscht.")).toBeVisible();
    expect(screen.getByRole("heading", { name: "Erinnerungen (0)", hidden: true })).toBeVisible();
    expect(nibMock.memories).toHaveLength(0);
  });

  it("deletes one memory after asking", async () => {
    const user = userEvent.setup();
    await renderApp({ path: "/nib?pane=settings" });
    await user.click(
      await screen.findByRole("button", { name: "Löschen: Unterrichtet Mathematik" }),
    );
    await user.click(dialogButton(await findDialog("Erinnerung löschen?"), "Löschen"));
    expect(await screen.findByText("„Unterrichtet Mathematik“ ist gelöscht.")).toBeVisible();
    expect(nibMock.memories.map((memory) => memory.id)).toEqual(["mem-2"]);
  });

  it("turns Nib on the desktop on and off for this PC", async () => {
    const user = userEvent.setup();
    const { services } = await renderApp({ path: "/nib?pane=settings" });

    const pet = await screen.findByRole("switch", { name: "Nib auf dem Desktop" });
    await waitFor(() => expect(pet).toBeEnabled());
    expect(pet).not.toBeChecked();
    expect(pet).toHaveAccessibleDescription(/Gilt nur für diesen PC/);

    expect(screen.queryByRole("switch", { name: "Nib läuft herum" })).toBeNull();

    await user.click(pet);
    await waitFor(() => expect(pet).toBeChecked());
    expect(await services.bridge.store.get(NIB_PET_KEY)).toBe(true);

    // Walking is on until turned off.
    const wander = await screen.findByRole("switch", { name: "Nib läuft herum" });
    await waitFor(() => expect(wander).toBeChecked());
    await user.click(wander);
    await waitFor(() => expect(wander).not.toBeChecked());
    expect(await services.bridge.store.get(NIB_PET_WANDER_KEY)).toBe(false);

    await user.click(pet);
    await waitFor(() => expect(pet).not.toBeChecked());
    expect(await services.bridge.store.get(NIB_PET_KEY)).toBe(false);
  });
  function offer(features: Partial<typeof clientConfig.features>) {
    mockServer.use(
      http.get(`${base}/api/v1/client/config/`, () =>
        HttpResponse.json({ ...clientConfig, features: { ...clientConfig.features, ...features } }),
      ),
    );
  }

  it("offers the reminders without calendar reminders, and no lead time", async () => {
    offer({ calendar_reminders: false });
    const user = userEvent.setup();
    const { services } = await renderApp({ path: "/nib?pane=settings" });

    const reminders = await screen.findByRole("switch", { name: "Anstehendes ankündigen" });
    await waitFor(() => expect(reminders).toBeEnabled());
    expect(reminders).toHaveAccessibleDescription(
      "Sind Lernkarten fällig, bekommst du einmal am Tag eine Benachrichtigung. " +
        "Ist eine Kursfrist heute oder morgen, bekommst du eine Benachrichtigung. " +
        "Gilt nur für diesen PC.",
    );
    await user.click(reminders);
    await waitFor(() => expect(reminders).toBeChecked());
    expect(await services.bridge.store.get(NIB_PET_REMINDERS_KEY)).toBe(true);
    expect(screen.queryByRole("radiogroup", { name: "Wie lange vorher" })).toBeNull();
  });

  it("offers no reminders while the platform offers nothing to remind of", async () => {
    offer({ calendar_reminders: false, flashcards: false, courses: false });
    await renderApp({ path: "/nib?pane=settings" });
    await screen.findByRole("switch", { name: "Nib auf dem Desktop" });
    expect(screen.queryByRole("switch", { name: "Anstehendes ankündigen" })).toBeNull();
  });

  it("turns calendar reminders on with a lead time, kept on this PC", async () => {
    offer({ calendar_reminders: true });
    const user = userEvent.setup();
    const { services } = await renderApp({ path: "/nib?pane=settings" });

    const reminders = await screen.findByRole("switch", { name: "Anstehendes ankündigen" });
    await waitFor(() => expect(reminders).toBeEnabled());
    expect(reminders).not.toBeChecked();
    expect(reminders).toHaveAccessibleDescription(/bevor ein Termin aus deinem Kalender beginnt/);
    expect(screen.queryByRole("radiogroup", { name: "Wie lange vorher" })).toBeNull();

    await user.click(reminders);
    await waitFor(() => expect(reminders).toBeChecked());
    expect(await services.bridge.store.get(NIB_PET_REMINDERS_KEY)).toBe(true);

    const lead = await screen.findByRole("radiogroup", { name: "Wie lange vorher" });
    const options = within(lead).getAllByRole("radio");
    expect(options.map((option) => option.getAttribute("value"))).toEqual(["5", "10", "15", "30"]);
    await waitFor(() =>
      expect(within(lead).getByRole("radio", { name: "10 Minuten vorher" })).toBeChecked(),
    );
    await user.click(within(lead).getByRole("radio", { name: "15 Minuten vorher" }));
    await waitFor(() =>
      expect(within(lead).getByRole("radio", { name: "15 Minuten vorher" })).toBeChecked(),
    );
    expect(await services.bridge.store.get(NIB_PET_REMINDER_MINUTES_KEY)).toBe(15);
  });
});
