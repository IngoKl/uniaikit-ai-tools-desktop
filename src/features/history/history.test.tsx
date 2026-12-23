import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { queryKeys } from "@/app/queryClient";
import { sampleRun, tools } from "@/mocks/fixtures";
import { MOCK_PLATFORM_URL } from "@/platform/browser";
import { mockServer, renderApp } from "@/test/renderApp";
import { rerunValues } from "./history";

beforeAll(() => mockServer.listen({ onUnhandledFrame: "error" }));
afterEach(() => mockServer.resetHandlers());
afterAll(() => mockServer.close());

describe("Verlauf", () => {
  it("lists the person's runs with tool, input, status and credits", async () => {
    await renderApp({ path: "/history" });

    const table = await screen.findByRole("table", { name: "Deine Läufe" });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(3);
    expect(
      within(rows[0] as HTMLElement).getByRole("link", { name: "Zusammenfassung" }),
    ).toBeVisible();
    expect(rows[0]).toHaveTextContent("Projektbericht.pdf");
    expect(rows[0]).toHaveTextContent("Abgeschlossen");
    expect(rows[0]).toHaveTextContent("1,50");
    expect(rows[1]).toHaveTextContent("Fehlgeschlagen");
    expect(rows[2]).toHaveTextContent("Abgebrochen");
    expect(screen.getByText("1–3 von 3")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Ältere" })).not.toBeInTheDocument();
  });

  it("tells a waiting run from a running one by its word and its color", async () => {
    const run = (status: string) => ({
      id: `r-${status}`,
      kind: "tool",
      status,
      tool: { id: "quiz-v1", name: "Quiz" },
      created_at: "2026-12-01T10:00:00Z",
      events_url: `/api/v1/runs/r-${status}/events/`,
    });
    mockServer.use(
      http.get(`${MOCK_PLATFORM_URL}/api/v1/runs/`, () =>
        HttpResponse.json({
          success: true,
          total: 2,
          count: 2,
          limit: 20,
          offset: 0,
          runs: [run("queued"), run("running")],
        }),
      ),
    );
    await renderApp({ path: "/history" });

    const waiting = await screen.findByText("In Warteschlange");
    expect(waiting.className).not.toBe(screen.getByText("Läuft").className);
  });

  it("pages through older runs", async () => {
    const user = userEvent.setup();
    const offsets: string[] = [];
    mockServer.use(
      http.get(`${MOCK_PLATFORM_URL}/api/v1/runs/`, ({ request }) => {
        const offset = new URL(request.url).searchParams.get("offset") ?? "0";
        offsets.push(offset);
        return HttpResponse.json({
          success: true,
          total: 21,
          count: 1,
          limit: 20,
          offset: Number(offset),
          runs: [
            {
              id: `r-${offset}`,
              kind: "tool",
              status: "succeeded",
              tool: { id: "quiz-v1", name: `Quiz ab ${offset}` },
              created_at: "2026-12-01T10:00:00Z",
              events_url: `/api/v1/runs/r-${offset}/events/`,
            },
          ],
        });
      }),
    );
    await renderApp({ path: "/history" });

    const older = await screen.findByRole("button", { name: "Ältere" });
    await user.click(older);
    expect(await screen.findByRole("link", { name: "Quiz ab 20" })).toBeVisible();
    expect(offsets).toEqual(["0", "20"]);
    expect(older, "the last page").toHaveAttribute("aria-disabled", "true");
    expect(older, "not lost with the last page").toHaveFocus();

    await user.selectOptions(screen.getByRole("combobox", { name: "Werkzeug" }), "Quiz erstellen");
    expect(await screen.findByRole("link", { name: "Quiz ab 0" })).toBeVisible();
    expect(offsets, "a tool starts at its first page").toEqual(["0", "20", "0"]);
  });

  it("shows one tool's runs, also after a look at one of them", async () => {
    const user = userEvent.setup();
    const { router } = await renderApp({ path: "/history" });
    const runs = async () => {
      const table = await screen.findByRole("table", { name: "Deine Läufe" });
      return within(table)
        .getAllByRole("link")
        .map((link) => link.textContent);
    };
    const filter = await screen.findByRole("combobox", { name: "Werkzeug" });
    expect(await runs()).toEqual(["Zusammenfassung", "Korrekturlesen", "Quiz erstellen"]);

    await user.selectOptions(filter, "Korrekturlesen");
    await waitFor(async () => expect(await runs()).toEqual(["Korrekturlesen"]));
    expect(screen.getByText("1–1 von 1")).toBeVisible();
    expect(filter).toHaveFocus();

    await user.click(screen.getByRole("link", { name: "Korrekturlesen" }));
    await user.click(await screen.findByRole("button", { name: "Zurück zum Verlauf" }));
    expect(await screen.findByRole("combobox", { name: "Werkzeug" })).toHaveDisplayValue(
      "Korrekturlesen",
    );
    expect(await runs()).toEqual(["Korrekturlesen"]);

    await user.selectOptions(screen.getByRole("combobox", { name: "Werkzeug" }), "Alle Werkzeuge");
    await waitFor(async () => expect(await runs()).toHaveLength(3));
    expect(router.state.location.href).toBe("/history");
  });

  it("says so when a tool has no runs, and keeps the filter", async () => {
    const user = userEvent.setup();
    await renderApp({ path: "/history" });

    const filter = await screen.findByRole("combobox", { name: "Werkzeug" });
    await user.selectOptions(filter, "Alt-Text schreiben");

    expect(await screen.findByText("Keine Läufe mit diesem Werkzeug")).toBeVisible();
    expect(filter).toHaveDisplayValue("Alt-Text schreiben");
  });

  it("says so when there are no runs yet", async () => {
    mockServer.use(
      http.get(`${MOCK_PLATFORM_URL}/api/v1/runs/`, () =>
        HttpResponse.json({ success: true, total: 0, count: 0, limit: 20, offset: 0, runs: [] }),
      ),
    );
    await renderApp({ path: "/history" });
    expect(await screen.findByText(/Noch keine Läufe/)).toBeVisible();
    expect(screen.queryByRole("combobox", { name: "Werkzeug" })).not.toBeInTheDocument();
  });

  it("opens a run's result", async () => {
    const user = userEvent.setup();
    await renderApp({ path: "/history" });

    await user.click(await screen.findByRole("link", { name: "Zusammenfassung" }));

    expect(await screen.findByRole("heading", { level: 1, name: "Zusammenfassung" })).toBeVisible();
    const result = screen.getByRole("region", { name: "Ergebnis" });
    expect(within(result).getByText("wichtigsten Ergebnisse")).toBeVisible();
    expect(within(result).getByText("1,50 Credits verbraucht")).toBeVisible();
    expect(within(result).getByRole("button", { name: "Kopieren" })).toBeVisible();
    // Only a run that ends in front of the person is announced.
    expect(screen.queryByText("Das Ergebnis ist da.")).not.toBeInTheDocument();
    expect(screen.getByText("Eingabe: Projektbericht.pdf")).toBeVisible();
  });

  it("shows the result of a running run once it is there, and says so", async () => {
    let running = true;
    mockServer.use(
      http.get(`${MOCK_PLATFORM_URL}/api/v1/runs/hist-3/`, () =>
        running
          ? HttpResponse.json({ success: true, run: sampleRun("hist-3", "summary-v1") })
          : undefined,
      ),
    );
    const { queryClient } = await renderApp({ path: "/history/hist-3" });
    expect(await screen.findByText(/^Dieser Lauf ist noch nicht fertig/)).toBeVisible();

    running = false;
    await act(() => queryClient.refetchQueries({ queryKey: queryKeys.runs }));
    expect(await screen.findByRole("region", { name: "Ergebnis" })).toBeVisible();
    expect(await screen.findByText("Das Ergebnis ist da.")).toHaveRole("status");
  });

  it("says so when the open run is deleted meanwhile", async () => {
    const { queryClient } = await renderApp({ path: "/history/hist-3" });
    await screen.findByRole("region", { name: "Ergebnis" });
    mockServer.use(
      http.get(`${MOCK_PLATFORM_URL}/api/v1/runs/hist-3/`, () =>
        HttpResponse.json(
          { success: false, error: "not_found", detail: "Diesen Lauf gibt es nicht." },
          { status: 404 },
        ),
      ),
    );
    await act(() => queryClient.refetchQueries({ queryKey: queryKeys.runs }));
    expect(await screen.findByText("Diesen Lauf gibt es nicht mehr.")).toBeVisible();
    expect(screen.queryByRole("region", { name: "Ergebnis" })).not.toBeInTheDocument();
  });

  it("shows why a run failed", async () => {
    await renderApp({ path: "/history/hist-2" });
    expect(await screen.findByRole("alert")).toHaveTextContent("Das Modell hat nicht geantwortet.");
  });

  it("says so when a run no longer exists", async () => {
    await renderApp({ path: "/history/gone" });
    expect(await screen.findByText("Diesen Lauf gibt es nicht mehr.")).toBeVisible();
  });

  it("runs a tool again with the earlier settings", async () => {
    const user = userEvent.setup();
    const { router } = await renderApp({ path: "/history/hist-3" });

    await user.click(await screen.findByRole("button", { name: "Erneut ausführen" }));

    expect(await screen.findByText(/Einstellungen aus dem Lauf vom/)).toBeVisible();
    expect(router.state.location.pathname).toBe("/tools/summary-v1");
    expect(screen.getByRole("combobox", { name: /Länge/ })).toHaveValue("short");
    expect(screen.getByRole("switch", { name: /Als Stichpunkte/ })).toBeChecked();
  });

  it("shows a run started on the tool page", async () => {
    const user = userEvent.setup();
    const { router } = await renderApp({ path: "/tools/proofread-v1" });

    await user.type(await screen.findByRole("textbox", { name: "Text" }), "Ein Text.");
    await user.click(screen.getByRole("button", { name: "Ausführen" }));
    await screen.findByRole("button", { name: "Kopieren" });

    await router.navigate({ to: "/history" });
    const table = await screen.findByRole("table", { name: "Deine Läufe" });
    const first = within(table).getAllByRole("row")[1] as HTMLElement;
    expect(within(first).getByRole("link", { name: "Korrekturlesen" })).toBeVisible();
    expect(first).toHaveTextContent("Abgeschlossen");
  });
});

describe("rerunValues", () => {
  it("keeps only fields the tool still has", () => {
    const summary = tools.find((tool) => tool.id === "summary-v1");
    if (summary === undefined) throw new Error("fixture");
    const values = rerunValues(summary, {
      id: "r",
      kind: "tool",
      status: "succeeded",
      created_at: "2026-12-01T10:00:00Z",
      events_url: "/api/v1/runs/r/events/",
      rerun: { fields: { length: "long", removed_field: 1 } },
    });
    expect(values).toEqual({ length: "long" });
  });
});
