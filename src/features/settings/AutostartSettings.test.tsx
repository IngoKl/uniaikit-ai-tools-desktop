import { onlineManager } from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { mockServer, renderApp } from "@/test/renderApp";

beforeAll(() => mockServer.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  mockServer.resetHandlers();
  onlineManager.setOnline(true);
});
afterAll(() => mockServer.close());

async function autostartSwitch() {
  const section = await screen.findByRole("region", { name: "Autostart" });
  return within(section).getByRole("switch", { name: "Mit Windows starten" });
}

describe("Einstellungen → Autostart", () => {
  it("is off until the person turns it on, and can be turned off again", async () => {
    const user = userEvent.setup();
    const { services } = await renderApp({ path: "/settings" });
    const { autostart } = services.bridge;

    const toggle = await autostartSwitch();
    expect(toggle).not.toBeChecked();

    await user.click(toggle);
    await waitFor(() => expect(toggle).toBeChecked());
    expect(await autostart.isOn()).toBe(true);

    await user.click(toggle);
    await waitFor(() => expect(toggle).not.toBeChecked());
    expect(await autostart.isOn()).toBe(false);
  });

  it("shows on the next visit what was changed in Windows", async () => {
    const { router, services } = await renderApp({ path: "/settings" });
    expect(await autostartSwitch()).not.toBeChecked();

    await act(() => router.navigate({ to: "/tools" }));
    await services.bridge.autostart.set(true);
    await act(() => router.navigate({ to: "/settings" }));

    const toggle = await autostartSwitch();
    await waitFor(() => expect(toggle).toBeChecked());
  });

  it("works while the computer is offline", async () => {
    const user = userEvent.setup();
    const { router, services } = await renderApp({ path: "/tools" });
    await screen.findByRole("heading", { level: 1, name: "Werkzeuge" });
    await services.bridge.autostart.set(true);
    act(() => onlineManager.setOnline(false));
    await act(() => router.navigate({ to: "/settings" }));

    const toggle = await autostartSwitch();
    await waitFor(() => expect(toggle).toBeChecked());
    await user.click(toggle);
    await waitFor(() => expect(toggle).not.toBeChecked());
    expect(await services.bridge.autostart.isOn()).toBe(false);
  });

  it("stays off and says so when Windows refuses", async () => {
    const user = userEvent.setup();
    const { services } = await renderApp({ path: "/settings" });
    vi.spyOn(services.bridge.autostart, "set").mockRejectedValue({
      code: "internal_error",
      message: "",
    });

    const toggle = await autostartSwitch();
    await user.click(toggle);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Die Einstellung konnte nicht gespeichert werden.",
    );
    expect(toggle).not.toBeChecked();
  });
});
