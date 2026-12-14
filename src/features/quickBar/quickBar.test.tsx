import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { clientConfig } from "@/mocks/fixtures";
import { MOCK_PLATFORM_URL } from "@/platform/browser";
import { mockServer, renderApp, renderQuickBar } from "@/test/renderApp";

beforeAll(() => mockServer.listen({ onUnhandledFrame: "error" }));
afterEach(() => mockServer.resetHandlers());
afterAll(() => mockServer.close());

describe("Schnellleiste", () => {
  it("finds a tool by typing and opens it with the keyboard", async () => {
    const user = userEvent.setup();
    await renderQuickBar();

    const search = await screen.findByRole("combobox", { name: "Werkzeug suchen" });
    await waitFor(() => expect(search).toHaveFocus());
    await user.type(search, "korrektur");
    const list = screen.getByRole("listbox", { name: "Werkzeuge" });
    expect(within(list).getAllByRole("option")).toHaveLength(1);
    expect(within(list).getByRole("option", { name: /Korrekturlesen/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    await user.keyboard("{Enter}");

    expect(await screen.findByText("Korrekturlesen")).toBeVisible();
    expect(screen.getByRole("button", { name: "Ausführen" })).toBeVisible();
  });

  it("runs a tool as a quick bar run and shows the result", async () => {
    let source: FormDataEntryValue | null = null;
    mockServer.events.on("request:start", async ({ request }) => {
      if (request.method === "POST" && request.url.endsWith("/api/v1/runs/")) {
        source = (await request.clone().formData()).get("source");
      }
    });
    const user = userEvent.setup();
    await renderQuickBar();

    await user.click(await screen.findByRole("option", { name: /Zusammenfassung/ }));
    await user.type(await screen.findByRole("textbox", { name: "Text" }), "Ein langer Bericht …");
    await user.click(screen.getByRole("button", { name: "Ausführen" }));

    const result = await screen.findByRole("region", { name: "Ergebnis" });
    await waitFor(() =>
      expect(within(result).getByRole("button", { name: "Kopieren" })).toBeVisible(),
    );
    expect(source).toBe("quick_bar");
    mockServer.events.removeAllListeners();
  });

  it("goes back to the search and hides on Esc or the close button", async () => {
    const user = userEvent.setup();
    const { hide, show } = await renderQuickBar();

    await user.click(await screen.findByRole("option", { name: /Zusammenfassung/ }));
    await user.click(screen.getByRole("button", { name: "Zurück zur Suche" }));
    const search = screen.getByRole("combobox", { name: "Werkzeug suchen" });
    search.blur();
    show();
    expect(search).toHaveFocus();

    await user.keyboard("{Escape}");
    expect(hide).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "Schnellleiste schließen" }));
    expect(hide).toHaveBeenCalledTimes(2);
  });

  it("points to the main window when nobody is signed in", async () => {
    await renderQuickBar({ signedIn: false });

    expect(
      await screen.findByText(
        "Melde Dich im Hauptfenster von UniAiKit an, um die Schnellleiste zu nutzen.",
      ),
    ).toBeVisible();
  });

  it("says so when the platform does not offer it", async () => {
    mockServer.use(
      http.get(`${MOCK_PLATFORM_URL}/api/v1/client/config/`, () =>
        HttpResponse.json({
          ...clientConfig,
          features: { ...clientConfig.features, quick_bar: false },
        }),
      ),
    );
    await renderQuickBar();

    expect(
      await screen.findByText(
        "Die Schnellleiste steht Dir auf dieser Plattform nicht zur Verfügung.",
      ),
    ).toBeVisible();
  });
});

describe("Einstellungen → Schnellleiste", () => {
  it("turns the shortcut off and picks another combo", async () => {
    const user = userEvent.setup();
    const { storage } = await renderApp({ path: "/settings" });

    const section = await screen.findByRole("region", { name: "Schnellleiste" });
    const combo = within(section).getByRole("combobox", { name: "Tastenkombination" });
    expect(combo).toHaveValue("Ctrl+Alt+Space");
    expect(within(section).getByRole("option", { name: "Strg+Alt+Leertaste" })).toBeVisible();

    await user.selectOptions(combo, "Ctrl+Shift+U");
    await waitFor(() =>
      expect(storage.getItem("uniaikit.mock.store.settings.quick_bar_shortcut")).toBe(
        '"Ctrl+Shift+U"',
      ),
    );

    await user.click(
      within(section).getByRole("switch", { name: "Schnellleiste mit Tastenkombination öffnen" }),
    );
    await waitFor(() => expect(combo).toBeDisabled());
  });

  it("is not shown when the platform does not offer the quick bar", async () => {
    mockServer.use(
      http.get(`${MOCK_PLATFORM_URL}/api/v1/client/config/`, () =>
        HttpResponse.json({
          ...clientConfig,
          features: { ...clientConfig.features, quick_bar: false },
        }),
      ),
    );
    await renderApp({ path: "/settings" });

    expect(await screen.findByRole("region", { name: "Benachrichtigungen" })).toBeVisible();
    expect(screen.queryByRole("region", { name: "Schnellleiste" })).not.toBeInTheDocument();
  });
});
