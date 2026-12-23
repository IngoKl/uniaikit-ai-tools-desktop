import { onlineManager } from "@tanstack/react-query";
import { act, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { me } from "@/mocks/fixtures";
import { MOCK_PLATFORM_URL } from "@/platform/browser";
import { createFakeMeetings } from "@/platform/fakeMeetings";
import { mockServer, renderApp } from "@/test/renderApp";

beforeAll(() => mockServer.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  mockServer.resetHandlers();
  onlineManager.setOnline(true);
});
afterAll(() => mockServer.close());

/** What Windows reports; the app was started while it was online. */
function windowsReports(online: boolean) {
  act(() => onlineManager.setOnline(online));
}

describe("While Windows reports no connection", () => {
  it("signs out", async () => {
    const user = userEvent.setup();
    await renderApp({ path: "/settings" });
    const signOut = await screen.findByRole("button", { name: "Abmelden" });
    windowsReports(false);

    await user.click(signOut);

    expect(await screen.findByRole("button", { name: "Im Browser anmelden" })).toBeVisible();
  });

  it("lists the recordings kept on this PC", async () => {
    const meetings = createFakeMeetings({
      recordings: [
        {
          id: "rec-1",
          title: "Jour fixe",
          createdAtMs: Date.UTC(2026, 11, 16, 9, 30),
          durationSeconds: 1500,
          bytes: 48_000_000,
          sources: { microphone: true, system: true },
          state: "saved",
          transcript: { status: "none", partsDone: 0, partsTotal: 0, chars: 0, edited: false },
          analyses: [],
          share: { shared: false, platformId: null, revision: null },
        },
      ],
    });
    const { router } = await renderApp({ meetings });
    expect(await screen.findByText(`Hallo ${me.user.display_name}`)).toBeVisible();
    windowsReports(false);

    await act(() => router.navigate({ to: "/meetings" }));

    expect(await screen.findByText("Jour fixe")).toBeVisible();
  });

  it("says that the platform cannot be reached, and asks again once it can", async () => {
    const { router } = await renderApp();
    expect(await screen.findByText(`Hallo ${me.user.display_name}`)).toBeVisible();
    mockServer.use(
      http.get(`${MOCK_PLATFORM_URL}/api/v1/conversations/`, () => HttpResponse.error()),
    );
    windowsReports(false);

    await act(() => router.navigate({ to: "/chats" }));
    expect(await screen.findByText(/Keine Verbindung zu UniAiKit/)).toBeVisible();

    mockServer.resetHandlers();
    windowsReports(true);
    expect(await screen.findByText("Gliederung Projektbericht")).toBeVisible();
  });
});
