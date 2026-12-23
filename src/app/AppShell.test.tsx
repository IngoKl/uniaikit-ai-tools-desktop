import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { clientConfig } from "@/mocks/fixtures";
import { MOCK_PLATFORM_URL } from "@/platform/browser";
import { mockServer, renderApp } from "@/test/renderApp";

beforeAll(() => mockServer.listen({ onUnhandledFrame: "error" }));
afterEach(() => mockServer.resetHandlers());
afterAll(() => mockServer.close());

/** The client configuration with extra switches (the contract adds them to the open set). */
function withFeatures(features: Record<string, boolean>) {
  mockServer.use(
    http.get(`${MOCK_PLATFORM_URL}/api/v1/client/config/`, () =>
      HttpResponse.json({ ...clientConfig, features: { ...clientConfig.features, ...features } }),
    ),
  );
}

async function rail() {
  const nav = await screen.findByRole("navigation", { name: "Hauptnavigation" });
  await within(nav).findByRole("tab", { name: "Start" });
  return nav;
}

/** The nearest box around `element` that scrolls its content. */
function scroller(element: HTMLElement): HTMLElement | null {
  for (let box = element.parentElement; box !== null; box = box.parentElement) {
    if (getComputedStyle(box).overflowY === "auto") return box;
  }
  return null;
}

/** A window below 900 px, where the rail shows icons only; `resize` changes that. */
function narrowWindow() {
  const listeners = new Set<() => void>();
  let narrow = true;
  const { matchMedia } = window;
  vi.spyOn(window, "matchMedia").mockImplementation((query) => {
    const list = matchMedia(query);
    if (query !== "(max-width: 900px)") return list;
    return {
      ...list,
      matches: narrow,
      addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
      removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
    } as unknown as MediaQueryList;
  });
  return {
    resize(toNarrow: boolean) {
      narrow = toNarrow;
      act(() => {
        for (const listener of listeners) listener();
      });
    },
  };
}

describe("the rail", () => {
  it("hides the new entries and the Assistenten group while their switches are off", async () => {
    withFeatures({ inbox: false, apps: false, nib: false, learning_assistant: false });
    await renderApp();
    const nav = await rail();

    // Wait until the configuration has arrived (it shows the Chats entry).
    await within(nav).findByRole("tab", { name: "Chats" });
    expect(within(nav).queryByRole("tab", { name: /Posteingang/ })).not.toBeInTheDocument();
    expect(within(nav).queryByRole("tab", { name: "Apps" })).not.toBeInTheDocument();
    expect(within(nav).queryByRole("tab", { name: "Nib" })).not.toBeInTheDocument();
    expect(within(nav).queryByRole("tablist", { name: "Assistenten" })).not.toBeInTheDocument();
  });

  it("groups Lernkarten and Kurse under „Lernen“, hidden while both switches are off", async () => {
    withFeatures({ flashcards: true, courses: true });
    const { unmount } = await renderApp();
    const nav = await rail();
    const learn = await within(nav).findByRole("tablist", { name: "Lernen" });
    expect(within(learn).getByRole("tab", { name: "Lernkarten" })).toBeVisible();
    expect(within(learn).getByRole("tab", { name: "Kurse" })).toBeVisible();
    unmount();

    withFeatures({ flashcards: false, courses: false });
    await renderApp();
    const bare = await rail();
    await within(bare).findByRole("tab", { name: "Chats" });
    expect(within(bare).queryByRole("tablist", { name: "Lernen" })).not.toBeInTheDocument();
  });

  it("shows each entry when its switch is on", async () => {
    withFeatures({ inbox: true, apps: true, nib: true, learning_assistant: false });
    await renderApp();
    const nav = await rail();

    expect(await within(nav).findByRole("tab", { name: "Posteingang" })).toBeVisible();
    expect(within(nav).getByRole("tab", { name: "Apps" })).toBeVisible();
    const assistants = within(nav).getByRole("tablist", { name: "Assistenten" });
    expect(within(assistants).getByRole("tab", { name: "Nib" })).toBeVisible();
    expect(within(assistants).queryByRole("tab", { name: "Lernbegleitung" })).toBeNull();
  });

  it("shows the Assistenten group for the Lernbegleitung alone and opens its view", async () => {
    withFeatures({ learning_assistant: true, nib: false });
    const user = userEvent.setup();
    const { router } = await renderApp();
    const nav = await rail();

    const assistants = await within(nav).findByRole("tablist", { name: "Assistenten" });
    expect(within(assistants).queryByRole("tab", { name: "Nib" })).toBeNull();
    // The entry carries the learner's own name for their Lernbegleitung (the mock's „Lumi“).
    await user.click(await within(assistants).findByRole("tab", { name: "Lumi" }));

    expect(await screen.findByRole("heading", { level: 1, name: "Lumi" })).toBeVisible();
    expect(router.state.location.pathname).toBe("/lernen");
  });

  it("names the Lernbegleitung's entry „Lernbegleitung“ until the learner named it", async () => {
    withFeatures({ learning_assistant: true });
    mockServer.use(
      http.get(`${MOCK_PLATFORM_URL}/api/v1/assistants/learning_assistant/`, () =>
        HttpResponse.json(
          { success: false, error: "learning_assistant_disabled", detail: "" },
          { status: 403 },
        ),
      ),
    );
    await renderApp();
    const nav = await rail();
    const assistants = await within(nav).findByRole("tablist", { name: "Assistenten" });
    expect(within(assistants).getByRole("tab", { name: "Lernbegleitung" })).toBeVisible();
  });

  it("counts unread messages on the Posteingang entry", async () => {
    withFeatures({ inbox: true });
    const { events } = await renderApp();
    const nav = await rail();
    await within(nav).findByRole("tab", { name: "Posteingang" });

    act(() => events.emitUnreadCount(3));

    const inbox = await within(nav).findByRole("tab", { name: "Posteingang, 3 ungelesen" });
    // Fluent renders tab content twice (one copy reserves the bold width).
    expect(within(inbox).getAllByText("3")[0]).toBeVisible();

    act(() => events.emitUnreadCount(0));
    expect(await within(nav).findByRole("tab", { name: "Posteingang" })).toBeVisible();
    expect(within(nav).queryByText("3")).toBeNull();
  });

  it("scrolls its groups in a short window, never the Einstellungen below them", async () => {
    await renderApp();
    const nav = await rail();

    const groups = scroller(within(nav).getByRole("tab", { name: "Start" }));

    expect(nav).toContainElement(groups);
    expect(groups).not.toContainElement(within(nav).getByRole("tab", { name: "Einstellungen" }));
  });

  it("names its icons in a narrow window, for the mouse and the keyboard", async () => {
    narrowWindow();
    withFeatures({ inbox: true });
    const user = userEvent.setup();
    const { events } = await renderApp();
    const nav = await rail();
    const inbox = await within(nav).findByRole("tab", { name: "Posteingang" });
    act(() => events.emitUnreadCount(3));

    await user.hover(inbox);
    expect(await screen.findByRole("tooltip")).toHaveTextContent("Posteingang, 3 ungelesen");
    await user.unhover(inbox);
    await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());

    // Fluent shows a tooltip on focus only to someone who moves with the keyboard.
    await user.tab();
    act(() => within(nav).getByRole("tab", { name: "Start" }).focus());
    expect(await screen.findByRole("tooltip")).toHaveTextContent("Start");
  });

  it("leaves the names to its labels once the window is wide", async () => {
    const { resize } = narrowWindow();
    const user = userEvent.setup();
    await renderApp();
    const nav = await rail();
    const tools = within(nav).getByRole("tab", { name: "Werkzeuge" });
    act(() => tools.focus());
    await user.hover(tools);
    expect(await screen.findByRole("tooltip")).toBeVisible();

    resize(false);
    expect(screen.queryByRole("tooltip")).toBeNull();
    expect(tools).toHaveFocus();

    // Narrow again: the name comes back with the pointer, not by itself.
    resize(true);
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("opens the route a clicked toast asks for", async () => {
    withFeatures({ inbox: true });
    const { events, router } = await renderApp();
    await rail();

    act(() => events.emitNavigate("/inbox"));

    expect(await screen.findByRole("heading", { name: "Posteingang" })).toBeVisible();
    expect(router.state.location.pathname).toBe("/inbox");
  });
});

describe("the focus after a navigation", () => {
  /** Focuses a link or button and presses Enter. */
  async function press(target: HTMLElement) {
    act(() => target.focus());
    await userEvent.keyboard("{Enter}");
  }

  it("goes to the title of the view that opened, there and back", async () => {
    await renderApp({ path: "/tools" });
    const main = await screen.findByRole("main");
    main.scrollTop = 500;

    await press(await screen.findByRole("link", { name: "Korrekturlesen" }));
    await waitFor(() =>
      expect(screen.getByRole("heading", { level: 1, name: "Korrekturlesen" })).toHaveFocus(),
    );
    expect(main.scrollTop, "the view starts at its top").toBe(0);

    await press(screen.getByRole("button", { name: "Zurück zu den Werkzeugen" }));
    await waitFor(() =>
      expect(screen.getByRole("heading", { level: 1, name: "Werkzeuge" })).toHaveFocus(),
    );
  });

  it("waits in the view for a title that comes with its data", async () => {
    let answer = () => {};
    const loaded = new Promise<void>((resolve) => {
      answer = resolve;
    });
    mockServer.use(
      http.get(`${MOCK_PLATFORM_URL}/api/v1/runs/hist-3/`, async () => {
        await loaded;
      }),
    );
    await renderApp({ path: "/history" });

    await press(await screen.findByRole("link", { name: "Zusammenfassung" }));
    await waitFor(() => expect(screen.getByRole("main")).toHaveFocus());

    answer();
    await waitFor(() =>
      expect(screen.getByRole("heading", { level: 1, name: "Zusammenfassung" })).toHaveFocus(),
    );
  });

  it("goes to the view itself when its title is further down", async () => {
    await renderApp({ path: "/tools" });
    const tool = await screen.findByRole("link", { name: "Korrekturlesen" });
    vi.spyOn(HTMLHeadingElement.prototype, "getBoundingClientRect").mockReturnValue({
      top: 900,
    } as DOMRect);

    await press(tool);

    await screen.findByRole("heading", { level: 1, name: "Korrekturlesen" });
    await waitFor(() => expect(screen.getByRole("main")).toHaveFocus());
  });

  it("stays where it is when its element is still there", async () => {
    const user = userEvent.setup();
    await renderApp();
    const tools = within(await rail()).getByRole("tab", { name: "Werkzeuge" });
    const main = screen.getByRole("main");
    main.scrollTop = 500;

    await user.click(tools);

    expect(await screen.findByRole("heading", { level: 1, name: "Werkzeuge" })).toBeVisible();
    expect(tools).toHaveFocus();
    expect(main.scrollTop, "the view starts at its top").toBe(0);
  });

  it("stays in a view the person moves around in, which stays where it is", async () => {
    const user = userEvent.setup();
    await renderApp({ path: "/lernen" });
    const sessions = await screen.findByRole("tab", { name: "Lerneinheiten" });
    const main = screen.getByRole("main");
    main.scrollTop = 200;

    await user.click(sessions);

    await waitFor(() => expect(sessions).toHaveAttribute("aria-selected", "true"));
    expect(sessions).toHaveFocus();
    expect(main.scrollTop).toBe(200);
  });

  it("is left alone in the view the app starts with", async () => {
    await renderApp({ path: "/tools" });
    expect(await screen.findByRole("heading", { level: 1, name: "Werkzeuge" })).toBeVisible();
    expect(document.body).toHaveFocus();
  });
});

describe("Benachrichtigungen", () => {
  it("is on by default and can be turned off for the core's toasts", async () => {
    const user = userEvent.setup();
    const { services } = await renderApp({ path: "/settings" });

    const toggle = await screen.findByRole("switch", { name: "Benachrichtigungen" });
    await waitFor(() => expect(toggle).toBeEnabled());
    expect(toggle).toBeChecked();
    expect(services.bridge).not.toHaveProperty("notify");

    await user.click(toggle);

    await waitFor(() => expect(toggle).not.toBeChecked());
    // `notify::notify` in the core reads this switch before every toast.
    expect(await services.bridge.store.get("settings.notifications")).toBe(false);
  });
});
