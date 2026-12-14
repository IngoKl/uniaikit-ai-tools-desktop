import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { builderApps } from "@/mocks/apps";
import { MOCK_PLATFORM_URL } from "@/platform/browser";
import { mockServer, renderApp } from "@/test/renderApp";
import { appBuilderUrl } from "./apps";

beforeAll(() => mockServer.listen({ onUnhandledFrame: "error" }));
afterEach(() => mockServer.resetHandlers());
afterAll(() => mockServer.close());

async function renderApps() {
  const result = await renderApp({ path: "/apps" });
  const openExternal = vi.spyOn(result.services.bridge, "openExternal").mockResolvedValue();
  return { ...result, openExternal };
}

describe("Apps", () => {
  it("shows the person's apps as cards with owner and badges", async () => {
    await renderApps();
    const list = await screen.findByRole("list", { name: "Deine Apps" });
    const cards = within(list).getAllByRole("button");
    expect(cards).toHaveLength(3);
    expect(screen.getByText("3 Apps")).toBeInTheDocument();

    const shared = within(list).getByRole("button", { name: /Periodensystem entdecken/ });
    expect(shared).toHaveAccessibleDescription(/Steckbriefen zu jedem Element/);
    expect(within(shared).getByText("Von Sam Muster")).toBeInTheDocument();
    expect(within(shared).getByText("Geteilt")).toBeInTheDocument();

    const draft = within(list).getByRole("button", { name: /Bruchrechnen-Spiel/ });
    expect(within(draft).getByText("Ohne Beschreibung")).toBeInTheDocument();
    expect(within(draft).getByText("Entwurf")).toBeInTheDocument();
    expect(within(draft).queryByText("Geteilt")).not.toBeInTheDocument();
  });

  it("opens an app in the system browser", async () => {
    const user = userEvent.setup();
    const { openExternal } = await renderApps();
    await user.click(await screen.findByRole("button", { name: /Vokabeltrainer Englisch/ }));
    expect(openExternal).toHaveBeenCalledWith(builderApps[0]?.web_url);
  });

  it("searches on the server", async () => {
    const user = userEvent.setup();
    const queries: (string | null)[] = [];
    mockServer.events.on("request:start", ({ request }) => {
      const url = new URL(request.url);
      if (url.pathname === "/api/v1/apps/") queries.push(url.searchParams.get("q"));
    });
    await renderApps();
    await screen.findByRole("list", { name: "Deine Apps" });
    await user.type(
      screen.getByRole("searchbox", { name: "Apps nach Name oder Beschreibung durchsuchen" }),
      "periodensystem",
    );
    await waitFor(() =>
      expect(
        within(screen.getByRole("list", { name: "Deine Apps" })).getAllByRole("button"),
      ).toHaveLength(1),
    );
    expect(screen.getByRole("button", { name: /Periodensystem entdecken/ })).toBeInTheDocument();
    expect(queries).toContain("periodensystem");
    mockServer.events.removeAllListeners();

    await user.clear(screen.getByRole("searchbox", { name: /Apps nach Name/ }));
    await user.type(screen.getByRole("searchbox", { name: /Apps nach Name/ }), "gibt es nicht");
    expect(await screen.findByText("Keine App passt zu „gibt es nicht“.")).toBeInTheDocument();
  });

  it("links to the App Builder on the web while there are no apps", async () => {
    const user = userEvent.setup();
    mockServer.use(
      http.get(`${MOCK_PLATFORM_URL}/api/v1/apps/`, () =>
        HttpResponse.json({ success: true, total: 0, count: 0, limit: 30, offset: 0, apps: [] }),
      ),
    );
    const { openExternal } = await renderApps();
    expect(await screen.findByText("Noch keine Apps")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "App-Builder im Browser öffnen" }));
    expect(openExternal).toHaveBeenCalledWith("https://platform.mock/workshop/apps/");
  });

  it("shows the server's reason when the apps cannot be loaded, with a retry", async () => {
    mockServer.use(
      http.get(`${MOCK_PLATFORM_URL}/api/v1/apps/`, () =>
        HttpResponse.json(
          {
            success: false,
            error: "apps_disabled",
            detail: "Apps sind für Dich nicht freigeschaltet.",
          },
          { status: 403 },
        ),
      ),
    );
    await renderApps();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Apps sind für Dich nicht freigeschaltet.");
    expect(within(alert).getByRole("button", { name: "Erneut versuchen" })).toBeInTheDocument();
  });

  it("builds the App Builder's address under a path prefix", () => {
    expect(appBuilderUrl("https://uni.example.org/kit/")).toBe(
      "https://uni.example.org/kit/workshop/apps/",
    );
  });
});
