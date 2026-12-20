import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Tool, ToolPage } from "@/api/types";
import { activities, categories, tools } from "@/mocks/fixtures";
import { MOCK_PLATFORM_URL } from "@/platform/browser";
import { mockServer, renderApp } from "@/test/renderApp";

beforeAll(() => mockServer.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  mockServer.resetHandlers();
  vi.restoreAllMocks();
});
afterAll(() => mockServer.close());

const ownTool: Tool = {
  ...(tools[1] as Tool),
  id: "own-17",
  name: "Mein Glossar-Werkzeug",
  owned: true,
};

function toolPage(): ToolPage {
  return {
    success: true,
    total: tools.length,
    count: tools.length,
    limit: 100,
    offset: 0,
    tools,
    categories,
    activities,
  };
}

describe("UniAiKit Desktop", () => {
  it("asks to sign in when the device has no grant", async () => {
    await renderApp({ signedIn: false });

    expect(await screen.findByRole("heading", { name: "Willkommen bei UniAiKit" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Im Browser anmelden" })).toBeEnabled();
  });

  it("signs in and shows the main window with the credit balance", async () => {
    const user = userEvent.setup();
    await renderApp({ signedIn: false });

    await user.click(await screen.findByRole("button", { name: "Im Browser anmelden" }));

    expect(await screen.findByText("120 Credits")).toBeVisible();
    expect(screen.getByRole("navigation", { name: "Hauptnavigation" })).toBeVisible();
  });

  it("signs out from the account menu and can sign in again", async () => {
    const user = userEvent.setup();
    await renderApp();

    await user.click(await screen.findByRole("button", { name: /Ingo/ }));
    await user.click(await screen.findByRole("menuitem", { name: "Abmelden" }));
    await user.click(await screen.findByRole("button", { name: "Im Browser anmelden" }));

    expect(await screen.findByText("120 Credits")).toBeVisible();
  });

  it("lists the desktop tools and filters them", async () => {
    const user = userEvent.setup();
    await renderApp({ path: "/tools" });

    expect(await screen.findByRole("heading", { name: "Werkzeuge" })).toBeVisible();
    expect(screen.getByRole("link", { name: "Zusammenfassung" })).toBeVisible();
    expect(screen.getByRole("link", { name: "Alt-Text schreiben" })).toBeVisible();

    const writing = screen.getByRole("region", { name: "Schreiben" });
    expect(within(writing).getByRole("link", { name: "Alt-Text schreiben" })).toBeVisible();
    expect(within(writing).queryByRole("link", { name: "Zusammenfassung" })).toBeNull();
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual([
      "Lehren",
      "Auswerten",
      "Schreiben",
    ]);

    const filters = screen.getByRole("group", { name: "Nach Kategorie filtern" });
    expect(within(filters).getByRole("button", { name: "Alle" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await user.click(within(filters).getByRole("button", { name: "Lehren" }));
    expect(screen.getByRole("link", { name: "Quiz erstellen" })).toBeVisible();
    expect(screen.queryByRole("link", { name: "Zusammenfassung" })).not.toBeInTheDocument();
    await user.click(within(filters).getByRole("button", { name: "Alle" }));

    await user.type(screen.getByRole("searchbox", { name: "Werkzeuge durchsuchen" }), "korrektur");

    expect(screen.getByRole("link", { name: "Korrekturlesen" })).toBeVisible();
    expect(screen.queryByRole("link", { name: "Zusammenfassung" })).not.toBeInTheDocument();
  });

  it("gathers tools in no activity last", async () => {
    mockServer.use(
      http.get(`${MOCK_PLATFORM_URL}/api/v1/tools/`, () =>
        HttpResponse.json({
          ...toolPage(),
          tools: [...tools, { ...ownTool, activity: null }],
          total: tools.length + 1,
          count: tools.length + 1,
        }),
      ),
    );
    await renderApp({ path: "/tools" });

    const rest = await screen.findByRole("region", { name: "Weitere Werkzeuge" });
    expect(within(rest).getByRole("link", { name: ownTool.name })).toBeVisible();
  });

  it("sorts by technical type on a platform that sends no activities", async () => {
    const user = userEvent.setup();
    mockServer.use(
      http.get(`${MOCK_PLATFORM_URL}/api/v1/tools/`, () => {
        const { activities: _activities, ...older } = toolPage();
        return HttpResponse.json({
          ...older,
          tools: tools.map(({ activity: _activity, ...tool }) => tool),
        });
      }),
    );
    await renderApp({ path: "/tools" });

    const filters = await screen.findByRole("group", { name: "Nach Kategorie filtern" });
    await user.click(within(filters).getByRole("button", { name: "Bildverarbeitung" }));
    expect(screen.getByRole("link", { name: "Alt-Text schreiben" })).toBeVisible();
    expect(screen.queryByRole("link", { name: "Zusammenfassung" })).not.toBeInTheDocument();
  });

  it("runs a tool and streams the result", async () => {
    const user = userEvent.setup();
    await renderApp({ path: "/tools/summary-v1" });

    await user.type(await screen.findByRole("textbox", { name: "Text" }), "Ein langer Bericht …");
    await user.click(screen.getByRole("button", { name: "Ausführen" }));

    const result = await screen.findByRole("region", { name: "Ergebnis" });
    await waitFor(() =>
      expect(within(result).getByRole("button", { name: "Kopieren" })).toBeVisible(),
    );
    expect(within(result).getByRole("heading", { name: "Zusammenfassung" })).toBeVisible();
    expect(within(result).getByText("wichtigsten Ergebnisse")).toBeVisible();
    expect(within(result).getByText("1 Credit verbraucht")).toBeVisible();
    expect(
      within(result).getByText(
        "Dieses Ergebnis wurde von einer KI erzeugt und kann Fehler enthalten.",
      ),
    ).toBeVisible();
  });

  it("says so when copying the result fails", async () => {
    const user = userEvent.setup();
    await renderApp({ path: "/tools/summary-v1" });

    await user.type(await screen.findByRole("textbox", { name: "Text" }), "Ein langer Bericht …");
    await user.click(screen.getByRole("button", { name: "Ausführen" }));
    const result = await screen.findByRole("region", { name: "Ergebnis" });
    const copy = await within(result).findByRole("button", { name: "Kopieren" });

    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValueOnce(new Error("denied"));
    await user.click(copy);

    expect(await within(result).findByRole("alert")).toHaveTextContent(
      "Kopieren hat nicht geklappt.",
    );
    expect(within(result).getByRole("button", { name: "Kopieren" })).toBeVisible();
  });

  it("names the file types and the size a tool takes", async () => {
    await renderApp({ path: "/tools/summary-v1" });

    expect(
      await screen.findByText(/^Erlaubt: \.pdf, \.docx, \.txt, je Datei bis 25/),
    ).toBeVisible();
  });

  it("says where the files go, by the instance's host, where they are chosen", async () => {
    await renderApp({ path: "/tools/summary-v1" });

    expect(
      await screen.findByText(
        "Deine Dateien werden an platform.mock gesendet und dort vom Modell verarbeitet.",
      ),
    ).toBeVisible();
  });

  it("says nothing about files on a tool that takes none", async () => {
    await renderApp({ path: "/tools/proofread-v1" });

    await screen.findByRole("textbox", { name: "Text" });
    expect(screen.queryByText(/Deine Dateien werden an/)).not.toBeInTheDocument();
  });

  it("asks for input instead of running an empty form", async () => {
    const user = userEvent.setup();
    await renderApp({ path: "/tools/summary-v1" });

    await user.click(await screen.findByRole("button", { name: "Ausführen" }));

    expect(await screen.findByText("Gib einen Text ein oder wähle eine Datei aus.")).toBeVisible();
    expect(screen.queryByRole("region", { name: "Ergebnis" })).not.toBeInTheDocument();
  });

  it("shows the server's German message when credits run out", async () => {
    mockServer.use(
      http.post(`${MOCK_PLATFORM_URL}/api/v1/runs/`, () =>
        HttpResponse.json(
          {
            success: false,
            error: "insufficient_credits",
            detail: "Dein Guthaben reicht nicht aus.",
            balance: "0.00",
            credits_exhausted: true,
          },
          { status: 402 },
        ),
      ),
    );
    const user = userEvent.setup();
    await renderApp({ path: "/tools/summary-v1" });

    await user.type(await screen.findByRole("textbox", { name: "Text" }), "Text");
    await user.click(screen.getByRole("button", { name: "Ausführen" }));

    expect(await screen.findByText("Dein Guthaben reicht nicht aus.")).toBeVisible();
  });
});
