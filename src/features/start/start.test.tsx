import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Run } from "@/api/types";
import { clientConfig, sampleRun, tools } from "@/mocks/fixtures";
import { MOCK_PLATFORM_URL } from "@/platform/browser";
import { mockServer, renderApp } from "@/test/renderApp";
import { mostUsedTools } from "./start";

beforeAll(() => mockServer.listen({ onUnhandledFrame: "error" }));
afterEach(() => mockServer.resetHandlers());
afterAll(() => mockServer.close());

const section = (name: string) => screen.findByRole("region", { name });

describe("Start", () => {
  it("opens the full list from the show-all button", async () => {
    const { router } = await renderApp({ path: "/" });
    const results = await section("Letzte Ergebnisse");
    await userEvent.click(await within(results).findByRole("button", { name: "Ganzer Verlauf" }));
    await screen.findByRole("heading", { level: 1 });
    expect(router.state.location.pathname).toBe("/history");
  });

  it("greets the person and continues tools, results and chats", async () => {
    await renderApp({ path: "/" });

    expect(await screen.findByRole("heading", { level: 1, name: "Hallo Ingo" })).toBeVisible();

    const used = await section("Häufig genutzt");
    expect(await within(used).findByRole("link", { name: "Zusammenfassung" })).toHaveAttribute(
      "href",
      "/tools/summary-v1",
    );

    const results = await section("Letzte Ergebnisse");
    const first = (await within(results).findAllByRole("link", { name: /Zusammenfassung/ }))[0];
    expect(first).toHaveTextContent("Projektbericht.pdf");
    // A run that went fine wears no badge; one that did not says so.
    expect(first).not.toHaveTextContent("Abgeschlossen");
    expect(first).toHaveAttribute("href", "/history/hist-3");
    expect(within(results).getByText("Fehlgeschlagen")).toBeVisible();
    expect(within(results).getByRole("button", { name: "Ganzer Verlauf" })).toBeVisible();

    const chats = await section("Letzte Chats");
    expect(
      await within(chats).findByRole("link", { name: /Methoden für die erste Sitzung/ }),
    ).toHaveAttribute("href", "/chats?c=conv-3");
  });

  it("opens a result with one click", async () => {
    const user = userEvent.setup();
    await renderApp({ path: "/" });

    const results = await section("Letzte Ergebnisse");
    await user.click(
      (await within(results).findAllByRole("link", { name: /Korrekturlesen/ }))[0] as HTMLElement,
    );

    expect(await screen.findByRole("heading", { level: 1, name: "Korrekturlesen" })).toBeVisible();
    expect(screen.getByText("Fehlgeschlagen")).toBeVisible();
  });

  it("explains empty sections", async () => {
    mockServer.use(
      http.get(`${MOCK_PLATFORM_URL}/api/v1/runs/`, () =>
        HttpResponse.json({ success: true, total: 0, count: 0, limit: 50, offset: 0, runs: [] }),
      ),
    );
    await renderApp({ path: "/" });

    expect(
      await screen.findByText("Die Werkzeuge, die du oft nutzt, erscheinen hier."),
    ).toBeVisible();
    expect(
      screen.getByText("Noch keine Ergebnisse. Starte ein Werkzeug, um loszulegen."),
    ).toBeVisible();
  });

  it("leaves out chats when the platform switched them off", async () => {
    mockServer.use(
      http.get(`${MOCK_PLATFORM_URL}/api/v1/client/config/`, () =>
        HttpResponse.json({
          ...clientConfig,
          features: { ...clientConfig.features, chats: false },
        }),
      ),
    );
    await renderApp({ path: "/" });

    await section("Letzte Ergebnisse");
    expect(screen.queryByRole("region", { name: "Letzte Chats" })).not.toBeInTheDocument();
  });
});

describe("mostUsedTools", () => {
  const run = (toolId: string): Run => sampleRun(`r-${toolId}`, toolId);

  it("orders by use, then by the most recent use", () => {
    const runs = [run("quiz-v1"), run("summary-v1"), run("proofread-v1"), run("summary-v1")];
    expect(mostUsedTools(runs, tools, 4).map((tool) => tool.id)).toEqual([
      "summary-v1",
      "quiz-v1",
      "proofread-v1",
    ]);
    expect(mostUsedTools(runs, tools, 1).map((tool) => tool.id)).toEqual(["summary-v1"]);
  });

  it("skips tools no longer offered and runs without a tool", () => {
    const runs = [run("gone-v1"), run("gone-v1"), { ...run("x"), tool: null }, run("quiz-v1")];
    expect(mostUsedTools(runs, tools, 4).map((tool) => tool.id)).toEqual(["quiz-v1"]);
  });
});
