/** The risk classifications a tool page shows before a run. */
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Risk } from "@/api/types";
import { activities, categories, tools } from "@/mocks/fixtures";
import { MOCK_PLATFORM_URL } from "@/platform/browser";
import { mockServer, renderApp } from "@/test/renderApp";

beforeAll(() => mockServer.listen({ onUnhandledFrame: "error" }));
afterEach(() => mockServer.resetHandlers());
afterAll(() => mockServer.close());

const summary = tools.find((tool) => tool.id === "summary-v1");

/** The platform offers the Zusammenfassung alone, with these entries (or none sent). */
function offerSummary(risk: Risk[] | undefined) {
  if (summary === undefined) throw new Error("no summary fixture");
  const { risk: _, ...rest } = summary;
  const offered = risk === undefined ? rest : { ...rest, risk };
  mockServer.use(
    http.get(`${MOCK_PLATFORM_URL}/api/v1/tools/`, () =>
      HttpResponse.json({
        success: true,
        total: 1,
        count: 1,
        limit: 200,
        offset: 0,
        tools: [offered],
        categories,
        activities,
      }),
    ),
  );
}

const openSummary = async () => {
  await renderApp({ path: "/tools/summary-v1" });
  await screen.findByRole("button", { name: "Ausführen" });
};

const notice = () => screen.queryByRole("region", { name: "Risikoklassifizierung" });

describe("the risk classifications of a tool", () => {
  it("are shown in words, with their meaning behind a button the keyboard reaches", async () => {
    const user = userEvent.setup();
    await openSummary();

    const region = notice();
    if (region === null) throw new Error("no risk notice");
    const items = within(region).getAllByRole("listitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "KI-Verordnung: Begrenzt",
      "Datenschutz: Mittel",
      "KI-Anbieter*in: Niedrig (KI:connect.nrw)",
    ]);
    expect(within(region).getByText(/keine Rechtsberatung/)).toBeInTheDocument();

    const explain = within(region).getByRole("button", { name: "Was die Einstufungen bedeuten" });
    expect(explain).toHaveAttribute("aria-expanded", "false");
    expect(within(region).queryByText(/Transparenzpflichten/)).not.toBeInTheDocument();
    explain.focus();
    await user.keyboard("{Enter}");
    expect(explain).toHaveAttribute("aria-expanded", "true");
    expect(within(region).getByText(/Transparenzpflichten/)).toBeVisible();
  });

  it.each([
    ["an older platform sends none", undefined],
    ["the list is empty", []],
  ])("take no room when %s", async (_case, risk) => {
    offerSummary(risk);
    await openSummary();

    expect(notice()).not.toBeInTheDocument();
  });

  it("show an entry of an unknown kind and level with the server's words", async () => {
    offerSummary([
      { kind: "accessibility", label: "Neu: Ungeprüft", level: "pending", text: "Noch offen." },
    ]);
    await openSummary();

    expect(screen.getByText("Neu: Ungeprüft")).toBeInTheDocument();
  });
});
