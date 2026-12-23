import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { queryKeys } from "@/app/queryClient";
import { clientConfig } from "@/mocks/fixtures";
import { MOCK_PLATFORM_URL } from "@/platform/browser";
import { mockServer, renderApp, renderQuickBar } from "@/test/renderApp";
import { clipboardPreview } from "./QuickBar";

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

  it("starts typing in the picked tool's form, and Esc still hides the window", async () => {
    const user = userEvent.setup();
    const { hide, show } = await renderQuickBar();

    await user.type(await screen.findByRole("combobox", { name: "Werkzeug suchen" }), "korrektur");
    await user.keyboard("{Enter}");
    const text = await screen.findByRole("textbox", { name: "Text" });
    expect(text).toHaveFocus();

    // Brought back up, it goes on where the person was, or in the form.
    const run = screen.getByRole("button", { name: "Ausführen" });
    act(() => run.focus());
    show();
    expect(run).toHaveFocus();
    act(() => run.blur());
    show();
    expect(text).toHaveFocus();

    act(() => text.blur());
    await user.keyboard("{Escape}");
    expect(hide).toHaveBeenCalledTimes(1);
  });

  it("starts at the file button of a tool that takes no text", async () => {
    const user = userEvent.setup();
    await renderQuickBar();

    await user.click(await screen.findByRole("option", { name: /Alt-Text schreiben/ }));

    expect(await screen.findByRole("button", { name: "Dateien auswählen" })).toHaveFocus();
  });

  it("stays open when an open list takes the Esc", async () => {
    const { hide } = await renderQuickBar();
    const search = await screen.findByRole("combobox", { name: "Werkzeug suchen" });
    search.addEventListener("keydown", (event) => event.preventDefault());

    await userEvent.type(search, "{Escape}");

    expect(hide).not.toHaveBeenCalled();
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

  it("offers the clipboard's text to tools that take text and fills it in", async () => {
    const user = userEvent.setup();
    await renderQuickBar({ clipboard: "Der Bericht über die Projektwoche …" });

    const offer = await screen.findByRole("region", { name: "Aus der Zwischenablage" });
    expect(within(offer).getByText("„Der Bericht über die Projektwoche …“")).toBeVisible();
    const list = screen.getByRole("listbox", { name: "Werkzeuge" });
    await waitFor(() => expect(within(list).getAllByRole("option").length).toBeGreaterThan(0));
    expect(
      within(list).queryByRole("option", { name: /Alt-Text schreiben/ }),
      "an image-only tool is not offered for text",
    ).not.toBeInTheDocument();

    await user.click(within(list).getByRole("option", { name: /Korrekturlesen/ }));

    expect(await screen.findByRole("textbox", { name: "Text" })).toHaveValue(
      "Der Bericht über die Projektwoche …",
    );
  });

  it("leaves the clipboard out when the person says so, until it holds something new", async () => {
    const user = userEvent.setup();
    const { show, setClipboard } = await renderQuickBar({ clipboard: "Alter Text" });

    const offer = await screen.findByRole("region", { name: "Aus der Zwischenablage" });
    await user.click(within(offer).getByRole("button", { name: "Nicht verwenden" }));
    expect(
      screen.queryByRole("region", { name: "Aus der Zwischenablage" }),
    ).not.toBeInTheDocument();
    expect(
      await screen.findByRole("option", { name: /Alt-Text schreiben/ }),
      "every tool again",
    ).toBeVisible();

    show();
    await waitFor(() => expect(screen.getByRole("combobox")).toHaveFocus());
    expect(screen.queryByRole("region", { name: "Aus der Zwischenablage" })).toBeNull();

    setClipboard("Neuer Text");
    show();
    expect(await screen.findByText("„Neuer Text“")).toBeVisible();

    await user.click(screen.getByRole("option", { name: /Korrekturlesen/ }));
    expect(await screen.findByRole("textbox", { name: "Text" })).toHaveValue("Neuer Text");
  });

  it("starts with an empty form when the clipboard holds no text", async () => {
    const user = userEvent.setup();
    await renderQuickBar();

    await user.click(await screen.findByRole("option", { name: /Korrekturlesen/ }));

    expect(await screen.findByRole("textbox", { name: "Text" })).toHaveValue("");
    expect(screen.queryByRole("region", { name: "Aus der Zwischenablage" })).toBeNull();
  });

  it("previews the clipboard on one line, cut off", () => {
    expect(clipboardPreview("  Zeile 1\n\n\tZeile 2 ")).toBe("Zeile 1 Zeile 2");
    const preview = clipboardPreview("a ".repeat(200));
    expect(preview.endsWith("…")).toBe(true);
    expect(preview.length).toBeLessThanOrEqual(161);
  });

  it("points to the main window when nobody is signed in, and Esc hides it", async () => {
    const { hide } = await renderQuickBar({ signedIn: false });

    expect(
      await screen.findByText(
        "Melde dich im Hauptfenster von UniAiKit an, um die Schnellleiste zu nutzen.",
      ),
    ).toBeVisible();

    await userEvent.keyboard("{Escape}");
    expect(hide).toHaveBeenCalledTimes(1);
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
        "Die Schnellleiste steht dir auf dieser Plattform nicht zur Verfügung.",
      ),
    ).toBeVisible();
  });

  it("offers a retry, not „nicht verfügbar“, when the platform's settings did not load", async () => {
    const user = userEvent.setup();
    mockServer.use(
      http.get(
        `${MOCK_PLATFORM_URL}/api/v1/client/config/`,
        () => HttpResponse.json({ success: false, error: "server_error" }, { status: 502 }),
        { once: true },
      ),
    );
    await renderQuickBar();

    await user.click(await screen.findByRole("button", { name: "Erneut versuchen" }));

    expect(await screen.findByRole("combobox", { name: "Werkzeug suchen" })).toBeVisible();
  });

  it("keeps a filled form when a later answer about the account fails", async () => {
    const user = userEvent.setup();
    const { queryClient } = await renderQuickBar();
    await user.click(await screen.findByRole("option", { name: /Zusammenfassung/ }));
    const text = await screen.findByRole("textbox", { name: "Text" });
    await user.type(text, "Ein langer Bericht …");

    mockServer.use(
      http.get(`${MOCK_PLATFORM_URL}/api/v1/me/`, () =>
        HttpResponse.json({ success: false, error: "server_error" }, { status: 502 }),
      ),
    );
    await act(() => queryClient.refetchQueries({ queryKey: queryKeys.me }));

    expect(queryClient.getQueryState(queryKeys.me)?.status).toBe("error");
    expect(text).toBeVisible();
    expect(text).toHaveValue("Ein langer Bericht …");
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

  it("turns the clipboard offer off", async () => {
    const user = userEvent.setup();
    const { storage } = await renderApp({ path: "/settings" });

    const section = await screen.findByRole("region", { name: "Schnellleiste" });
    const offer = within(section).getByRole("switch", {
      name: "Text aus der Zwischenablage anbieten",
    });
    expect(offer).toBeChecked();

    await user.click(offer);

    await waitFor(() =>
      expect(storage.getItem("uniaikit.mock.store.settings.quick_bar_clipboard")).toBe("false"),
    );
    expect(offer).not.toBeChecked();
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
