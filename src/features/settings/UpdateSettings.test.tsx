import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createBrowserBridge } from "@/platform/browser";
import { createFakeUpdates } from "@/platform/fakeUpdates";
import { mockServer, renderApp } from "@/test/renderApp";
import { progressShare } from "./UpdateSettings";

beforeAll(() => mockServer.listen({ onUnhandledFrame: "error" }));
afterEach(() => mockServer.resetHandlers());
afterAll(() => mockServer.close());

const NEWER = { version: "0.2.0", currentVersion: "0.1.0", notes: "Schnellere Diktate." };

async function updatesSection() {
  return within(await screen.findByRole("region", { name: "Updates" }));
}

describe("Einstellungen → Updates", () => {
  it("says when this is the newest version and checks again on request", async () => {
    const updates = createFakeUpdates();
    const check = vi.spyOn(updates, "check");
    await renderApp({ path: "/settings", updates });
    const section = await updatesSection();
    expect(await section.findByText("Du hast die neueste Version.")).toBeInTheDocument();
    await userEvent.click(section.getByRole("button", { name: "Nach Updates suchen" }));
    await waitFor(() => expect(check).toHaveBeenCalledTimes(2));
  });

  it("shows a newer version with its notes and installs it", async () => {
    const restart = vi.fn();
    const updates = createFakeUpdates({ available: NEWER, restart });
    await renderApp({ path: "/settings", updates });
    const section = await updatesSection();
    expect(await section.findByText("Version 0.2.0 ist verfügbar.")).toBeInTheDocument();
    expect(section.getByRole("note", { name: "Neu in dieser Version" })).toHaveTextContent(
      "Schnellere Diktate.",
    );
    await userEvent.click(section.getByRole("button", { name: "Jetzt aktualisieren" }));
    await waitFor(() => expect(restart).toHaveBeenCalledOnce());
  });

  it("words an installer that would not start and keeps the button focusable", async () => {
    const updates = createFakeUpdates({ available: NEWER });
    vi.spyOn(updates, "install").mockRejectedValue({
      code: "update_install_failed",
      message: "blocked",
    });
    await renderApp({ path: "/settings", updates });
    const section = await updatesSection();
    const button = await section.findByRole("button", { name: "Jetzt aktualisieren" });
    await userEvent.click(button);
    expect(await section.findByRole("alert")).toHaveTextContent("Virenschutz");
    expect(section.getByRole("button", { name: "Jetzt aktualisieren" })).toHaveFocus();
  });

  it("words a failed check", async () => {
    const updates = createFakeUpdates({ failWith: "update_failed" });
    await renderApp({ path: "/settings", updates });
    const section = await updatesSection();
    expect(await section.findByRole("alert")).toHaveTextContent("Das hat nicht geklappt.");
  });

  it("asks again when a background check announces a version", async () => {
    const updates = createFakeUpdates();
    const check = vi.spyOn(updates, "check");
    await renderApp({ path: "/settings", updates });
    await (await updatesSection()).findByText("Du hast die neueste Version.");
    check.mockResolvedValueOnce(NEWER);
    updates.emitAvailable("0.2.0");
    expect(
      await (await updatesSection()).findByText("Version 0.2.0 ist verfügbar."),
    ).toBeInTheDocument();
  });
});

describe("progressShare", () => {
  it("is unknown until the size is known and never above one", () => {
    expect(progressShare(null)).toBeNull();
    expect(progressShare({ downloaded: 10, total: null })).toBeNull();
    expect(progressShare({ downloaded: 10, total: 0 })).toBeNull();
    expect(progressShare({ downloaded: 50, total: 200 })).toBe(0.25);
    expect(progressShare({ downloaded: 300, total: 200 })).toBe(1);
  });
});

describe("a locked build", () => {
  it("does not update itself", async () => {
    const bridge = createBrowserBridge({
      lockedUrl: "https://kit.example.org",
      storage: window.sessionStorage,
    });
    expect((await bridge.appInfo()).updatesEnabled).toBe(false);
    expect(
      (await createBrowserBridge({ storage: window.sessionStorage }).appInfo()).updatesEnabled,
    ).toBe(true);
  });
});
