/**
 * What a tool page keeps: the filled-in form, the upload, the run and its
 * result belong to the person, whatever view is open and whatever the
 * platform answers in the background.
 */
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { delay, HttpResponse, http } from "msw";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Tool } from "@/api/types";
import { queryKeys } from "@/app/queryClient";
import { tools } from "@/mocks/fixtures";
import { createHandlers } from "@/mocks/handlers";
import { MOCK_PLATFORM_URL } from "@/platform/browser";
import { mockServer, renderApp } from "@/test/renderApp";

// Whole runs happen here, and the full suite runs many workers at once.
vi.setConfig({ testTimeout: 20_000 });

beforeAll(() => mockServer.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  mockServer.resetHandlers();
  vi.restoreAllMocks();
});
afterAll(() => mockServer.close());

const EVENTS = `${MOCK_PLATFORM_URL}/api/v1/runs/:runId/events/`;

const failCatalog = () =>
  mockServer.use(
    http.get(`${MOCK_PLATFORM_URL}/api/v1/tools/`, () =>
      HttpResponse.json(
        { success: false, error: "unavailable", detail: "Wartungsarbeiten." },
        { status: 503 },
      ),
    ),
  );

/** Holds the request that starts a run until `open`; then the mock platform takes it. */
function holdRunStart() {
  let open = () => {};
  const gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  let started = 0;
  mockServer.use(
    http.post(`${MOCK_PLATFORM_URL}/api/v1/runs/`, async () => {
      started += 1;
      await gate;
    }),
  );
  return { open: () => open(), started: () => started };
}

const textBox = () => screen.findByRole("textbox", { name: "Text" });
const openTool = (toolId: string) => ({ to: "/tools/$toolId", params: { toolId } }) as const;

/** The height the page keeps free for the result, in px; 0 for none. */
const roomOf = (result: HTMLElement) =>
  Number.parseFloat(getComputedStyle(result.parentElement as HTMLElement).minHeight) || 0;

/** Opens the Zusammenfassung and runs it with a text. */
async function runSummary() {
  const user = userEvent.setup();
  const app = await renderApp({ path: "/tools/summary-v1" });
  await user.type(await textBox(), "Mein langer Text");
  await user.selectOptions(screen.getByRole("combobox", { name: /Länge/ }), "short");
  await user.click(screen.getByRole("button", { name: "Ausführen" }));
  return { ...app, user };
}

describe("a catalog that cannot be loaded again", () => {
  it("leaves the open tool page and what is typed in it alone", async () => {
    const user = userEvent.setup();
    const { queryClient } = await renderApp({ path: "/tools/summary-v1" });
    await user.type(await textBox(), "Mein langer Text");

    failCatalog();
    await act(() => queryClient.refetchQueries({ queryKey: queryKeys.tools }));

    expect(queryClient.getQueryState(queryKeys.tools)?.status).toBe("error");
    expect(await textBox()).toHaveValue("Mein langer Text");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("says so where there is no catalog yet", async () => {
    failCatalog();
    await renderApp({ path: "/tools/summary-v1" });
    expect(await screen.findByRole("alert")).toHaveTextContent("Wartungsarbeiten.");
  });
});

describe("a run on the tool page", () => {
  it("goes on after the connection was gone for a while, and says so meanwhile", async () => {
    let tries = 0;
    mockServer.use(
      http.get(EVENTS, () => {
        tries += 1;
        return tries <= 2 ? HttpResponse.error() : undefined;
      }),
    );
    await runSummary();

    const result = await screen.findByRole("region", { name: "Ergebnis" });
    expect(await within(result).findByText("Verbindung wird wiederhergestellt …")).toBeVisible();
    expect(screen.getByRole("button", { name: "Stopp" })).toBeVisible();
    expect(await within(result).findByText("wichtigsten Ergebnisse")).toBeVisible();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("offers Verlauf when it cannot follow the run to its end", async () => {
    mockServer.use(
      http.get(EVENTS, () =>
        HttpResponse.json(
          { success: false, error: "forbidden", detail: "Kein Zugriff." },
          { status: 403 },
        ),
      ),
    );
    const { router, user } = await runSummary();

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Der Lauf geht dort weiter");
    await user.click(within(alert).getByRole("button", { name: "Im Verlauf ansehen" }));
    expect(await screen.findByText(/^Dieser Lauf ist noch nicht fertig/)).toBeVisible();
    expect(router.state.location.pathname).toMatch(/^\/history\/./);
  });

  it("says that Stopp did not reach the platform, and stops when it is pressed again", async () => {
    let end = () => {};
    const gate = new Promise<void>((resolve) => {
      end = resolve;
    });
    let stops = 0;
    mockServer.use(
      http.get(EVENTS, async () => {
        await gate;
        return new HttpResponse(
          [
            'id: 1\nevent: error\ndata: {"type":"error","code":"canceled","message":""}\n\n',
            'id: 2\nevent: done\ndata: {"type":"done","status":"canceled"}\n\n',
          ].join(""),
          { headers: { "Content-Type": "text/event-stream" } },
        );
      }),
      http.post(`${MOCK_PLATFORM_URL}/api/v1/runs/:runId/cancel/`, () => {
        stops += 1;
        if (stops > 1) {
          end();
          return undefined;
        }
        return HttpResponse.json(
          { success: false, error: "server_error", detail: "Kurz nicht erreichbar." },
          { status: 503 },
        );
      }),
    );
    const { user } = await runSummary();

    await user.click(await screen.findByRole("button", { name: "Stopp" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "Der Lauf ließ sich nicht stoppen und geht weiter. Kurz nicht erreichbar.",
    );
    // Changes inside of a busy element may not be read out.
    expect(alert.closest("[aria-busy]")).toBeNull();
    expect(screen.queryByText("Abgebrochen.")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Stopp" }));
    expect(await screen.findByText("Abgebrochen.")).toBeVisible();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Ausführen" })).toBeVisible();
  });

  it("tells a screen reader that the result is there", async () => {
    await runSummary();
    const announced = await screen.findByText("Das Ergebnis ist da.");
    expect(announced).toHaveRole("status");
    expect(announced.closest("[aria-busy]")).toBeNull();
  });

  it.each([
    { motion: "scrolls", reduced: false, behavior: "smooth" },
    { motion: "jumps under reduced motion", reduced: true, behavior: "auto" },
  ])("$motion to the result of a new run", async ({ reduced, behavior }) => {
    const { matchMedia } = window;
    vi.spyOn(window, "matchMedia").mockImplementation((query) =>
      Object.assign(matchMedia(query), {
        matches: reduced && query === "(prefers-reduced-motion: reduce)",
      }),
    );
    const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
    await runSummary();
    const result = await screen.findByRole("region", { name: "Ergebnis" });
    expect(scroll).toHaveBeenCalledExactlyOnceWith({ behavior, block: "start" });
    // A page that ends with the result can scroll it up only with room below
    // its top, and at the start the result has no text yet.
    expect(roomOf(result)).toBeGreaterThan(window.innerHeight / 2);
  });
});

describe("leaving a tool page", () => {
  it("lets the upload through and keeps the form and the result", async () => {
    const user = userEvent.setup();
    const start = holdRunStart();
    const { router } = await renderApp({ path: "/tools/summary-v1" });
    await user.type(await textBox(), "Mein langer Text");
    await user.selectOptions(screen.getByRole("combobox", { name: /Länge/ }), "short");
    await user.click(screen.getByRole("button", { name: "Ausführen" }));
    await screen.findByRole("button", { name: "Stopp" });

    await router.navigate({ to: "/history" });
    expect(await screen.findByRole("heading", { level: 1, name: "Verlauf" })).toBeVisible();
    expect(screen.queryByRole("textbox", { name: "Text" })).not.toBeInTheDocument();
    start.open();
    // The run is in the list although its page is not on the screen.
    const table = await screen.findByRole("table", { name: "Deine Läufe" });
    expect(within(table).getAllByRole("row").length).toBeGreaterThan(1);

    await router.navigate(openTool("summary-v1"));
    expect(await textBox()).toHaveValue("Mein langer Text");
    expect(screen.getByRole("combobox", { name: /Länge/ })).toHaveValue("short");
    const result = await screen.findByRole("region", { name: "Ergebnis" });
    expect(await within(result).findByText("wichtigsten Ergebnisse")).toBeVisible();
    expect(start.started()).toBe(1);
  });

  it("keeps the pages of two tools apart", async () => {
    const user = userEvent.setup();
    const { router } = await renderApp({ path: "/tools/summary-v1" });
    await user.type(await textBox(), "Für die Zusammenfassung");

    await router.navigate(openTool("proofread-v1"));
    await screen.findByRole("heading", { level: 1, name: "Korrekturlesen" });
    expect(await textBox()).toHaveValue("");
    await user.type(await textBox(), "Zum Korrigieren");

    await router.navigate(openTool("summary-v1"));
    await screen.findByRole("heading", { level: 1, name: "Zusammenfassung" });
    expect(await textBox()).toHaveValue("Für die Zusammenfassung");
  });

  it("opens again while the platform cannot be reached", async () => {
    const user = userEvent.setup();
    const { router, queryClient } = await renderApp({ path: "/tools/summary-v1" });
    await user.type(await textBox(), "Mein langer Text");

    failCatalog();
    await router.navigate({ to: "/history" });
    await screen.findByRole("heading", { level: 1, name: "Verlauf" });
    await act(() => queryClient.refetchQueries({ queryKey: queryKeys.tools, type: "all" }));
    await router.navigate(openTool("summary-v1"));

    expect(await textBox()).toHaveValue("Mein langer Text");
  });

  it("keeps what still fits when the platform changes the tool meanwhile", async () => {
    const user = userEvent.setup();
    const { router, queryClient } = await renderApp({ path: "/tools/summary-v1" });
    await user.type(await textBox(), "Mein langer Text");
    await user.selectOptions(screen.getByRole("combobox", { name: /Länge/ }), "short");
    await user.click(screen.getByRole("switch", { name: /Als Stichpunkte/ }));
    await router.navigate({ to: "/history" });
    await screen.findByRole("heading", { level: 1, name: "Verlauf" });

    // „Kurz“ is gone, and there is a language to choose.
    const changed = tools
      .filter((tool) => tool.id === "summary-v1")
      .map(
        (tool): Tool => ({
          ...tool,
          fields: [
            ...tool.fields.map((field) => ({
              ...field,
              ...(field.options && {
                options: field.options.filter((option) => option.value !== "short"),
              }),
            })),
            {
              name: "language",
              type: "select",
              label: "Sprache",
              required: true,
              default: "de",
              options: [
                { value: "en", label: "Englisch" },
                { value: "de", label: "Deutsch" },
              ],
            },
          ],
        }),
      );
    let sent: unknown = null;
    mockServer.use(
      http.post(`${MOCK_PLATFORM_URL}/api/v1/runs/`, async ({ request }) => {
        const fields = (await request.clone().formData()).get("fields");
        sent = JSON.parse(typeof fields === "string" ? fields : ((await fields?.text()) ?? ""));
      }),
      ...createHandlers({ frameDelayMs: 0, catalog: changed }),
    );
    await act(() => queryClient.refetchQueries({ queryKey: queryKeys.tools, type: "all" }));
    await router.navigate(openTool("summary-v1"));

    expect(await screen.findByRole("combobox", { name: /Sprache/ })).toHaveValue("de");
    expect(screen.getByRole("combobox", { name: /Länge/ })).toHaveValue("medium");
    expect(screen.getByRole("switch", { name: /Als Stichpunkte/ })).toBeChecked();
    expect(await textBox()).toHaveValue("Mein langer Text");

    await user.click(screen.getByRole("button", { name: "Ausführen" }));
    await waitFor(() =>
      expect(sent).toEqual({ length: "medium", bullet_points: true, language: "de" }),
    );
  });

  it("takes the settings of a run to repeat and leaves the typed text", async () => {
    const user = userEvent.setup();
    const { router } = await renderApp({ path: "/tools/summary-v1" });
    await user.type(await textBox(), "Mein langer Text");
    expect(screen.getByRole("switch", { name: /Als Stichpunkte/ })).not.toBeChecked();

    await router.navigate({ to: "/history/$runId", params: { runId: "hist-3" } });
    await user.click(await screen.findByRole("button", { name: "Erneut ausführen" }));

    expect(await screen.findByText(/Einstellungen aus dem Lauf vom/)).toBeVisible();
    expect(screen.getByRole("combobox", { name: /Länge/ })).toHaveValue("short");
    expect(screen.getByRole("switch", { name: /Als Stichpunkte/ })).toBeChecked();
    expect(await textBox()).toHaveValue("Mein langer Text");

    // Taken over once: what the person changes afterwards is theirs, also after a step back.
    await user.selectOptions(screen.getByRole("combobox", { name: /Länge/ }), "long");
    await router.navigate({ to: "/history" });
    await screen.findByRole("heading", { level: 1, name: "Verlauf" });
    act(() => router.history.back());
    expect(await screen.findByRole("combobox", { name: /Länge/ })).toHaveValue("long");

    // Asked for again, the settings of the run are taken over again.
    await router.navigate({ to: "/history/$runId", params: { runId: "hist-3" } });
    await user.click(await screen.findByRole("button", { name: "Erneut ausführen" }));
    await waitFor(() =>
      expect(screen.getByRole("combobox", { name: /Länge/ })).toHaveValue("short"),
    );
    expect(await textBox()).toHaveValue("Mein langer Text");
  });

  it("takes them over too when the tools are loaded after the run", async () => {
    mockServer.use(
      http.get(`${MOCK_PLATFORM_URL}/api/v1/tools/`, async () => {
        await delay(100);
      }),
    );
    await renderApp({ path: "/tools/summary-v1?rerun=hist-3" });
    expect(await screen.findByText(/Einstellungen aus dem Lauf vom/)).toBeVisible();
    expect(screen.getByRole("combobox", { name: /Länge/ })).toHaveValue("short");
  });
});
