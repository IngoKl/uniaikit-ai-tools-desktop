import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { clientConfig } from "@/mocks/fixtures";
import { MOCK_PLATFORM_URL } from "@/platform/browser";
import { mockServer, renderApp } from "@/test/renderApp";

beforeAll(() => mockServer.listen({ onUnhandledFrame: "error" }));
afterEach(() => mockServer.resetHandlers());
afterAll(() => mockServer.close());

describe("Einstellungen → Nibdive", () => {
  it("is off by default and offers the shortcut and the position once it is on", async () => {
    const user = userEvent.setup();
    const { storage } = await renderApp({ path: "/settings" });

    const section = await screen.findByRole("region", { name: "Nibdive" });
    const toggle = within(section).getByRole("switch", {
      name: "Nibdive mit Tastenkombination öffnen",
    });
    expect(toggle).not.toBeChecked();
    const combo = within(section).getByRole("combobox", { name: "Tastenkombination" });
    expect(combo).toBeDisabled();

    await user.click(toggle);
    await waitFor(() => expect(combo).toBeEnabled());
    expect(storage.getItem("uniaikit.mock.store.settings.desktop_agent")).toBe("true");
    expect(combo).toHaveValue("Ctrl+Alt+K");

    await user.selectOptions(combo, "Ctrl+Alt+J");
    await waitFor(() =>
      expect(storage.getItem("uniaikit.mock.store.settings.desktop_agent_shortcut")).toBe(
        '"Ctrl+Alt+J"',
      ),
    );
    await user.selectOptions(
      within(section).getByRole("combobox", { name: "Position" }),
      "top_right",
    );
    await waitFor(() =>
      expect(storage.getItem("uniaikit.mock.store.settings.desktop_agent_position")).toBe(
        '"top_right"',
      ),
    );
  });

  it("never opens the microphone as the pill opens unless the person switches it on", async () => {
    const user = userEvent.setup();
    const { storage } = await renderApp({ path: "/settings" });
    const section = await screen.findByRole("region", { name: "Nibdive" });
    await user.click(
      within(section).getByRole("switch", { name: "Nibdive mit Tastenkombination öffnen" }),
    );

    const listen = within(section).getByRole("switch", { name: "Nach dem Öffnen zuhören" });
    await waitFor(() => expect(listen).toBeEnabled());
    expect(listen).not.toBeChecked();
    expect(listen).toHaveAccessibleDescription(/Mikrofon-Schaltfläche/);

    await user.click(listen);
    await waitFor(() =>
      expect(storage.getItem("uniaikit.mock.store.settings.desktop_agent_voice")).toBe("true"),
    );
  });

  it("is not shown when the platform does not offer the agent", async () => {
    mockServer.use(
      http.get(`${MOCK_PLATFORM_URL}/api/v1/client/config/`, () =>
        HttpResponse.json({
          ...clientConfig,
          features: { ...clientConfig.features, computer_use: false },
        }),
      ),
    );
    await renderApp({ path: "/settings" });

    await screen.findByRole("region", { name: "Schnellleiste" });
    expect(screen.queryByRole("region", { name: "Nibdive" })).not.toBeInTheDocument();
  });
});
