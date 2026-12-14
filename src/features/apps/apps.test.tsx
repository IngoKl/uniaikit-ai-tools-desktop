import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { BuilderApp } from "@/api/types";
import { builderApps } from "@/mocks/apps";
import { clientConfig } from "@/mocks/fixtures";
import { MOCK_PLATFORM_URL } from "@/platform/browser";
import { mockServer, renderApp } from "@/test/renderApp";
import { APPS_PAGE_SIZE } from "./apps";

beforeAll(() => mockServer.listen({ onUnhandledFrame: "error" }));
afterEach(() => mockServer.resetHandlers());
afterAll(() => mockServer.close());

/** `total` numbered apps, paged as the server pages them; `failOffsets` answer 500. */
function pagedApps(total: number, failOffsets: Set<number> = new Set()) {
  const all: BuilderApp[] = Array.from({ length: total }, (_, index) => ({
    ...builderApps[0],
    id: `app-${index + 1}`,
    name: `App ${index + 1}`,
  })) as BuilderApp[];
  return http.get(`${MOCK_PLATFORM_URL}/api/v1/apps/`, ({ request }) => {
    const offset = Number(new URL(request.url).searchParams.get("offset") ?? 0);
    if (failOffsets.has(offset)) {
      failOffsets.delete(offset);
      return HttpResponse.json(
        { success: false, error: "server_error", detail: "Gerade klappt das nicht." },
        { status: 500 },
      );
    }
    const apps = all.slice(offset, offset + APPS_PAGE_SIZE);
    return HttpResponse.json({
      success: true,
      total,
      count: apps.length,
      limit: APPS_PAGE_SIZE,
      offset,
      apps,
    });
  });
}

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

    // The name names the card, the rest describes it: each is read once.
    const shared = within(list).getByRole("button", { name: "Periodensystem entdecken" });
    expect(shared).toHaveAccessibleDescription(
      "Ein interaktives Periodensystem mit Steckbriefen zu jedem Element. Von Sam Muster Geteilt",
    );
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

  it("links to the App Builder the server names while there are no apps", async () => {
    const user = userEvent.setup();
    mockServer.use(
      http.get(`${MOCK_PLATFORM_URL}/api/v1/apps/`, () =>
        HttpResponse.json({
          success: true,
          total: 0,
          count: 0,
          limit: 30,
          offset: 0,
          apps: [],
          builder_url: "https://uni.example.org/kit/werkstatt/apps/",
        }),
      ),
    );
    const { openExternal } = await renderApps();
    expect(await screen.findByText("Noch keine Apps")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "App-Builder im Browser öffnen" }));
    expect(openExternal).toHaveBeenCalledWith("https://uni.example.org/kit/werkstatt/apps/");
  });

  it("offers no App Builder button when the server names none", async () => {
    mockServer.use(
      http.get(`${MOCK_PLATFORM_URL}/api/v1/apps/`, () =>
        HttpResponse.json({ success: true, total: 0, count: 0, limit: 30, offset: 0, apps: [] }),
      ),
    );
    await renderApps();
    expect(await screen.findByText("Noch keine Apps")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "App-Builder im Browser öffnen" }),
    ).not.toBeInTheDocument();
  });

  it("loads more apps and moves focus to the first new card", async () => {
    const user = userEvent.setup();
    mockServer.use(pagedApps(APPS_PAGE_SIZE + 2));
    await renderApps();
    const list = await screen.findByRole("list", { name: "Deine Apps" });
    expect(within(list).getAllByRole("button")).toHaveLength(APPS_PAGE_SIZE);

    await user.click(screen.getByRole("button", { name: "Weitere Apps laden" }));

    await waitFor(() =>
      expect(screen.getByRole("button", { name: `App ${APPS_PAGE_SIZE + 1}` })).toHaveFocus(),
    );
    expect(within(list).getAllByRole("button")).toHaveLength(APPS_PAGE_SIZE + 2);
    expect(screen.queryByRole("button", { name: "Weitere Apps laden" })).not.toBeInTheDocument();
  });

  it("says so when more apps cannot be loaded, with a retry", async () => {
    const user = userEvent.setup();
    mockServer.use(pagedApps(APPS_PAGE_SIZE + 2, new Set([APPS_PAGE_SIZE])));
    await renderApps();
    await screen.findByRole("list", { name: "Deine Apps" });
    const more = screen.getByRole("button", { name: "Weitere Apps laden" });

    await user.click(more);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Gerade klappt das nicht.");
    // The apps already loaded stay, and focus stays on the button.
    expect(
      within(screen.getByRole("list", { name: "Deine Apps" })).getAllByRole("button"),
    ).toHaveLength(APPS_PAGE_SIZE);
    expect(screen.getByRole("button", { name: "Weitere Apps laden" })).toHaveFocus();

    await user.click(within(alert).getByRole("button", { name: "Erneut versuchen" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: `App ${APPS_PAGE_SIZE + 1}` })).toHaveFocus(),
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("says so when apps are switched off", async () => {
    mockServer.use(
      http.get(`${MOCK_PLATFORM_URL}/api/v1/client/config/`, () =>
        HttpResponse.json({ ...clientConfig, features: { ...clientConfig.features, apps: false } }),
      ),
    );
    await renderApps();
    expect(await screen.findByText("Apps sind auf UniAiKit (Mock) ausgeschaltet.")).toBeVisible();
    expect(screen.queryByRole("list", { name: "Deine Apps" })).not.toBeInTheDocument();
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
});
