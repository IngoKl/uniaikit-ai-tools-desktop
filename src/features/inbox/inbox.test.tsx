import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clientConfig } from "@/mocks/fixtures";
import { createInboxHandlers, inboxMessages } from "@/mocks/inbox";
import { STORE_KEYS } from "@/platform/bridge";
import { MOCK_PLATFORM_URL } from "@/platform/browser";
import { mockServer, renderApp } from "@/test/renderApp";
import { webEmailSettingsUrl } from "./InboxNotificationSettings";
import { targetRoute } from "./inbox";

beforeAll(() => mockServer.listen({ onUnhandledFrame: "error" }));
// A fresh inbox for every test: the default handlers keep theirs per file.
beforeEach(() => mockServer.use(...createInboxHandlers()));
afterEach(() => mockServer.resetHandlers());
afterAll(() => mockServer.close());

const list = () => screen.findByRole("list", { name: "Deine Nachrichten" });
const rows = async () => within(await list()).getAllByRole("listitem");

describe("Nachrichten", () => {
  it("lists the messages newest first with the unread count and kind chips", async () => {
    const { events } = await renderApp({ path: "/inbox" });

    const items = await rows();
    expect(items).toHaveLength(6);
    expect(
      within(items[0] as HTMLElement).getByRole("button", {
        name: /^Deine Zusammenfassung ist fertig, von System, .+, ungelesen$/,
      }),
    ).toBeVisible();
    expect(screen.getByRole("status")).toHaveTextContent("3 ungelesene Nachrichten");
    const filters = screen.getByRole("group", { name: "Nachrichten filtern" });
    expect(within(filters).getByRole("button", { name: "Alle" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(within(filters).getByRole("button", { name: "Assistenten (2)" })).toBeVisible();
    // The count the platform answered reaches the badge and the tray.
    await waitFor(async () => expect(await events.unreadCount()).toBe(3));
  });

  it("filters by kind and by unread", async () => {
    const user = userEvent.setup();
    await renderApp({ path: "/inbox" });
    await list();

    await user.click(screen.getByRole("button", { name: "Assistenten (2)" }));
    await waitFor(async () => expect(await rows()).toHaveLength(2));
    expect(screen.getByRole("button", { name: /^Nib hat sich etwas gemerkt/ })).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Nur ungelesene" }));
    await waitFor(async () => expect(await rows()).toHaveLength(1));
    expect(
      screen.getByRole("button", { name: /^Zeit für deine Lerneinheit, .+, ungelesen$/ }),
    ).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Alle" }));
    await waitFor(async () => expect(await rows()).toHaveLength(3));
  });

  it("opens a message, renders its body and marks it read", async () => {
    const user = userEvent.setup();
    const patches: unknown[] = [];
    mockServer.events.on("request:start", ({ request }) => {
      if (request.method === "PATCH") patches.push(request.url);
    });
    const { events } = await renderApp({ path: "/inbox" });

    await user.click(
      await screen.findByRole("button", { name: /^Wartung am Samstag, .+, ungelesen$/ }),
    );

    // The subject is the page's heading, and focus starts there.
    const heading = await screen.findByRole("heading", { level: 1, name: "Wartung am Samstag" });
    await waitFor(() => expect(heading).toHaveFocus());
    // The body is Markdown, rendered as untrusted text: its link goes through the bridge.
    expect(screen.getByRole("link", { name: "Mehr dazu (status.example.org)" })).toBeVisible();
    await waitFor(async () => expect(await events.unreadCount()).toBe(2));
    expect(patches).toHaveLength(1);
    mockServer.events.removeAllListeners();

    await user.click(screen.getByRole("button", { name: "Zurück zu den Nachrichten" }));
    // Back in the list, focus is on the row of the message just left.
    const row = await screen.findByRole("button", {
      name: /^Wartung am Samstag, von [^,]+, [^,]+$/,
    });
    await waitFor(() => expect(row).toHaveFocus());
    expect(screen.getByRole("status")).toHaveTextContent("2 ungelesene Nachrichten");
  });

  it("marks a message unread and focuses its row in the list", async () => {
    const user = userEvent.setup();
    const { events } = await renderApp({ path: "/inbox?m=m-4" });

    await screen.findByRole("heading", { level: 1, name: "Rückfrage zu Sitzung 4" });
    await user.click(screen.getByRole("button", { name: "Als ungelesen markieren" }));

    const row = await screen.findByRole("button", {
      name: /^Rückfrage zu Sitzung 4, .+, ungelesen$/,
    });
    await waitFor(() => expect(row).toHaveFocus());
    await waitFor(async () => expect(await events.unreadCount()).toBe(4));
  });

  it("keeps a newer count when an older list answer arrives late", async () => {
    const user = userEvent.setup();
    const { events } = await renderApp({ path: "/inbox" });
    await list();
    await waitFor(async () => expect(await events.unreadCount()).toBe(3));

    // The next list request is held and then answers what the server read
    // before the mark-read below: three unread.
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let answered = false;
    mockServer.use(
      http.get(
        `${MOCK_PLATFORM_URL}/api/v1/inbox/`,
        async () => {
          await held;
          answered = true;
          return HttpResponse.json({
            success: true,
            total: 0,
            count: 0,
            limit: 20,
            offset: 0,
            messages: [],
            unread_count: 3,
            kinds: [],
          });
        },
        { once: true },
      ),
    );
    await user.click(screen.getByRole("button", { name: "Nur ungelesene" }));
    // The previous list stays while the filter loads; opening marks read.
    await user.click(screen.getByRole("button", { name: /^Wartung am Samstag, .+, ungelesen$/ }));
    await waitFor(async () => expect(await events.unreadCount()).toBe(2));

    release();
    await waitFor(() => expect(answered).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await events.unreadCount()).toBe(2);
  });

  it("marks everything read", async () => {
    const user = userEvent.setup();
    const { events } = await renderApp({ path: "/inbox" });
    await list();

    await user.click(screen.getByRole("button", { name: "Alle gelesen" }));

    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent("Keine ungelesenen Nachrichten"),
    );
    expect(screen.getByRole("button", { name: "Alle gelesen" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: /, ungelesen$/ })).not.toBeInTheDocument();
    expect(await events.unreadCount()).toBe(0);
  });

  // Each test opens the dialog once: under jsdom, Fluent's focus trap can leave
  // the page marked aria-hidden for a moment after a dialog closes.
  it("keeps a message when the delete is canceled", async () => {
    const user = userEvent.setup();
    await renderApp({ path: "/inbox" });
    await list();

    const opener = screen.getByRole("button", { name: "„Willkommen bei UniAiKit“ löschen" });
    await user.click(opener);
    const dialog = await screen.findByRole("alertdialog", {
      name: "Nachricht löschen?",
      hidden: true,
    });
    await user.click(within(dialog).getByRole("button", { name: "Abbrechen", hidden: true }));

    await waitFor(() =>
      expect(screen.queryByRole("alertdialog", { hidden: true })).not.toBeInTheDocument(),
    );
    expect(await rows()).toHaveLength(6);
    await waitFor(() => expect(opener).toHaveFocus());
  });

  it("deletes a message after confirming", async () => {
    const user = userEvent.setup();
    await renderApp({ path: "/inbox" });
    await list();

    await user.click(screen.getByRole("button", { name: "„Rückfrage zu Sitzung 4“ löschen" }));
    const dialog = await screen.findByRole("alertdialog", {
      name: "Nachricht löschen?",
      hidden: true,
    });
    await user.click(within(dialog).getByRole("button", { name: "Löschen", hidden: true }));

    await waitFor(async () => expect(await rows()).toHaveLength(5));
    expect(
      screen.queryByRole("button", { name: /Rückfrage zu Sitzung 4/ }),
    ).not.toBeInTheDocument();
    // The row is gone; focus moves on to the next row.
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: /^Wartung am Samstag, .+, ungelesen$/, hidden: true }),
      ).toHaveFocus(),
    );
  });

  it("deletes from the message and goes back to the list", async () => {
    const user = userEvent.setup();
    await renderApp({ path: "/inbox?m=m-4" });

    await screen.findByRole("heading", { name: "Rückfrage zu Sitzung 4" });
    await user.click(screen.getByRole("button", { name: "Löschen" }));
    const dialog = await screen.findByRole("alertdialog", { hidden: true });
    await user.click(within(dialog).getByRole("button", { name: "Löschen", hidden: true }));

    await waitFor(async () => expect(await rows()).toHaveLength(5));
    // Its row is gone, so focus lands on the status line.
    await waitFor(() => expect(screen.getByRole("status", { hidden: true })).toHaveFocus());
  });

  it("opens a tool target inside the app", async () => {
    const user = userEvent.setup();
    const { router } = await renderApp({ path: "/inbox?m=m-6" });

    await screen.findByRole("heading", { name: "Deine Zusammenfassung ist fertig" });
    const open = screen.getByRole("button", { name: "Öffnen" });
    await waitFor(() => expect(open).toBeEnabled());
    await user.click(open);

    await waitFor(() => expect(router.state.location.pathname).toBe("/tools/summary-v1"));
  });

  it("opens a link without a target in the browser", async () => {
    const user = userEvent.setup();
    const { services } = await renderApp({ path: "/inbox?m=m-3" });
    const openExternal = vi.spyOn(services.bridge, "openExternal").mockResolvedValue();

    await screen.findByRole("heading", { name: "Wartung am Samstag" });
    await user.click(screen.getByRole("button", { name: "Öffnen" }));

    expect(openExternal).toHaveBeenCalledWith("https://status.example.org/");
  });

  it("offers no „Öffnen“ for a message without a link", async () => {
    await renderApp({ path: "/inbox?m=m-1" });
    await screen.findByRole("heading", { name: "Willkommen bei UniAiKit" });
    expect(screen.queryByRole("button", { name: "Öffnen" })).not.toBeInTheDocument();
  });

  it("shows an empty inbox", async () => {
    mockServer.use(...createInboxHandlers({ messages: [] }));
    await renderApp({ path: "/inbox" });

    expect(await screen.findByText("Noch keine Nachrichten")).toBeVisible();
    expect(screen.getByRole("button", { name: "Alle gelesen" })).toBeDisabled();
  });

  it("shows the server's words when loading fails", async () => {
    mockServer.use(
      http.get(`${MOCK_PLATFORM_URL}/api/v1/inbox/`, () =>
        HttpResponse.json(
          { success: false, error: "inbox_disabled", detail: "Nachrichten sind ausgeschaltet." },
          { status: 403 },
        ),
      ),
    );
    await renderApp({ path: "/inbox" });

    expect(await screen.findByRole("alert")).toHaveTextContent("Nachrichten sind ausgeschaltet.");
  });

  it("says so when the inbox is switched off", async () => {
    mockServer.use(
      http.get(`${MOCK_PLATFORM_URL}/api/v1/client/config/`, () =>
        HttpResponse.json({
          ...clientConfig,
          features: { ...clientConfig.features, inbox: false },
        }),
      ),
    );
    await renderApp({ path: "/inbox" });

    expect(
      await screen.findByText("Nachrichten sind auf UniAiKit (Mock) ausgeschaltet."),
    ).toBeVisible();
  });
});

describe("Benachrichtigungen für Nachrichten", () => {
  it("keeps the toast switch and muted kinds in the local store", async () => {
    const user = userEvent.setup();
    const { services } = await renderApp({ path: "/settings" });

    const mitteilungen = await screen.findByRole("checkbox", { name: "Mitteilungen" });
    expect(mitteilungen).toBeChecked();
    await user.click(mitteilungen);
    await waitFor(async () =>
      expect(await services.bridge.store.get(STORE_KEYS.inboxMutedKinds)).toEqual(["announcement"]),
    );
    expect(mitteilungen).not.toBeChecked();

    await user.click(screen.getByRole("switch", { name: "Bei neuen Nachrichten benachrichtigen" }));
    await waitFor(async () =>
      expect(await services.bridge.store.get(STORE_KEYS.inboxToasts)).toBe(false),
    );
    expect(screen.getByRole("checkbox", { name: "Aufgaben" })).toBeDisabled();
  });

  it("keeps the switch focusable while it saves and ignores input meanwhile", async () => {
    const user = userEvent.setup();
    const { services } = await renderApp({ path: "/settings" });
    const toasts = await screen.findByRole("switch", {
      name: "Bei neuen Nachrichten benachrichtigen",
    });
    await waitFor(() => expect(toasts).toBeChecked());
    let finish = () => {};
    const set = vi.spyOn(services.bridge.store, "set").mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );

    await user.click(toasts);
    expect(toasts).toBeEnabled();
    expect(toasts).toHaveFocus();
    await user.click(toasts);
    expect(set).toHaveBeenCalledTimes(1);

    finish();
    await waitFor(() => expect(toasts).not.toBeChecked());
  });

  it("links to the web's e-mail settings", async () => {
    const user = userEvent.setup();
    const { services } = await renderApp({ path: "/settings" });
    const openExternal = vi.spyOn(services.bridge, "openExternal").mockResolvedValue();

    await user.click(
      await screen.findByRole("button", { name: "E-Mail-Benachrichtigungen im Web" }),
    );

    expect(openExternal).toHaveBeenCalledWith(
      "https://platform.mock/user/settings/#benachrichtigungen",
    );
    expect(webEmailSettingsUrl("https://x.example/kit/")).toBe(
      "https://x.example/kit/user/settings/#benachrichtigungen",
    );
  });
});

describe("targetRoute", () => {
  const features = clientConfig.features;
  const context = { features, toolIds: new Set(["summary-v1"]) };

  it("maps each target type to its view", () => {
    expect(targetRoute({ type: "tool", id: "summary-v1" }, context)).toBe("/tools/summary-v1");
    expect(targetRoute({ type: "conversation", id: "conv 1" }, context)).toBe("/chats?c=conv%201");
    expect(targetRoute({ type: "nib", id: null }, context)).toBe("/nib");
    expect(targetRoute({ type: "learning_assistant", id: null }, context)).toBe("/lernen");
    expect(targetRoute({ type: "app", id: "a-1" }, context)).toBe("/apps");
    expect(targetRoute({ type: "run", id: "r-1" }, context)).toBe("/history/r-1");
    expect(targetRoute({ type: "inbox", id: "m-2" }, context)).toBe("/inbox?m=m-2");
    expect(targetRoute({ type: "inbox", id: null }, context)).toBe("/inbox");
  });

  it("falls back to the link for what the app cannot open", () => {
    expect(targetRoute(null, context)).toBeNull();
    expect(targetRoute({ type: "something-new", id: "x" }, context)).toBeNull();
    expect(targetRoute({ type: "tool", id: "not-offered" }, context)).toBeNull();
    expect(targetRoute({ type: "tool", id: "summary-v1" }, { features, toolIds: null })).toBeNull();
    const off = { features: { ...features, nib: false, chats: false }, toolIds: null };
    expect(targetRoute({ type: "nib", id: null }, off)).toBeNull();
    expect(targetRoute({ type: "conversation", id: "c" }, off)).toBeNull();
  });

  it("keeps the fixtures' targets resolvable", () => {
    const routes = inboxMessages().map((message) => targetRoute(message.target, context));
    expect(routes).toEqual(["/tools/summary-v1", "/lernen", "/chats?c=conv-1", null, "/nib", null]);
  });
});
