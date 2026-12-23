/**
 * What a tool page keeps: the filled-in form, the upload, the run and its
 * result belong to the person, whatever view is open and whatever the
 * platform answers in the background.
 */
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { delay, HttpResponse, http } from "msw";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { queryKeys } from "@/app/queryClient";
import { MOCK_PLATFORM_URL } from "@/platform/browser";
import { mockServer, renderApp } from "@/test/renderApp";

beforeAll(() => mockServer.listen({ onUnhandledFrame: "error" }));
afterEach(() => mockServer.resetHandlers());
afterAll(() => mockServer.close());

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
