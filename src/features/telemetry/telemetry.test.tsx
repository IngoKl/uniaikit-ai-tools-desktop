import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { clientConfig } from "@/mocks/fixtures";
import { STORE_KEYS } from "@/platform/bridge";
import { MOCK_PLATFORM_URL } from "@/platform/browser";
import { mockServer, renderApp } from "@/test/renderApp";
import { parseConsent, REPORT_INTERVAL_MS, reportDue } from "./telemetry";

beforeAll(() => mockServer.listen({ onUnhandledFrame: "error" }));
afterEach(() => mockServer.resetHandlers());
afterAll(() => mockServer.close());

const REPORT_URL = `${MOCK_PLATFORM_URL}/api/v1/desktop/telemetry/`;

/** Records what reached the two usage-report routes. */
function recordTelemetry() {
  const reports: Record<string, unknown>[] = [];
  const deleted: string[] = [];
  mockServer.use(
    http.post(REPORT_URL, async ({ request }) => {
      reports.push((await request.json()) as Record<string, unknown>);
      return HttpResponse.json({ success: true });
    }),
    http.delete(`${REPORT_URL}:installationId/`, ({ params }) => {
      deleted.push(String(params.installationId));
      return HttpResponse.json({ success: true });
    }),
  );
  return { reports, deleted };
}

function withTelemetrySwitch(on: boolean) {
  mockServer.use(
    http.get(`${MOCK_PLATFORM_URL}/api/v1/client/config/`, () =>
      HttpResponse.json({
        ...clientConfig,
        features: { ...clientConfig.features, telemetry: on },
      }),
    ),
  );
}

describe("usage report timing", () => {
  it("reads only a boolean as an answer", () => {
    expect(parseConsent(true)).toBe(true);
    expect(parseConsent(false)).toBe(false);
    expect(parseConsent("yes")).toBeNull();
    expect(parseConsent(null)).toBeNull();
  });

  it("is due when never sent or a day has passed", () => {
    const now = 10 * REPORT_INTERVAL_MS;
    expect(reportDue(null, now)).toBe(true);
    expect(reportDue(now - REPORT_INTERVAL_MS, now)).toBe(true);
    expect(reportDue(now - REPORT_INTERVAL_MS + 1, now)).toBe(false);
  });
});

describe("the question after sign-in", () => {
  it("sends a report with a random id once the person agrees", async () => {
    const { reports } = recordTelemetry();
    const { storage } = await renderApp({ telemetry: null });

    const dialog = await screen.findByRole("alertdialog", {
      name: "Hilfst du, die App zu verbessern?",
    });
    expect(reports).toHaveLength(0);
    await userEvent.click(within(dialog).getByRole("button", { name: "Ja, senden" }));

    await waitFor(() => expect(reports).toHaveLength(1));
    const [report] = reports;
    expect(report).toEqual({
      installation_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      language: "de",
      locked_build: false,
    });
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect([...Object.values(storage)].join()).toContain(String(report?.installation_id));
  });

  it("calls the data pseudonymous and says what that means", async () => {
    await renderApp({ telemetry: null });

    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText(/pseudonyme Nutzungsdaten/)).toBeVisible();
    expect(within(dialog).getByText(/Pseudonym heißt: Statt deines Namens/)).toBeVisible();
    expect(within(dialog).queryByText(/anonym/i)).not.toBeInTheDocument();
  });

  it("sends nothing when the person declines, and does not ask again", async () => {
    const { reports } = recordTelemetry();
    await renderApp({ telemetry: null });

    const dialog = await screen.findByRole("alertdialog");
    await userEvent.click(within(dialog).getByRole("button", { name: "Nein, danke" }));

    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(reports).toHaveLength(0);
  });

  it("does not ask while the platform collects nothing", async () => {
    withTelemetrySwitch(false);
    await renderApp({ telemetry: null });

    await screen.findByRole("navigation", { name: "Hauptnavigation" });
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });
});

describe("Einstellungen → Nutzungsdaten", () => {
  it("withdraws: deletes the report on the platform and forgets the id", async () => {
    const { reports, deleted } = recordTelemetry();
    const { services } = await renderApp({ path: "/settings", telemetry: true });
    await services.bridge.store.set(STORE_KEYS.telemetryId, "11111111-2222-3333-4444-555555555555");

    const section = within(await screen.findByRole("region", { name: "Nutzungsdaten" }));
    const toggle = section.getByRole("switch", { name: "Pseudonyme Nutzungsdaten senden" });
    await waitFor(() => expect(toggle).toBeChecked());
    await waitFor(() => expect(reports.length).toBeGreaterThan(0));

    await userEvent.click(toggle);

    await waitFor(() => expect(deleted).toEqual(["11111111-2222-3333-4444-555555555555"]));
    expect(toggle).not.toBeChecked();
    expect(await services.bridge.store.get(STORE_KEYS.telemetryId)).toBeNull();
  });

  it("is hidden while the platform collects nothing", async () => {
    withTelemetrySwitch(false);
    await renderApp({ path: "/settings" });

    await screen.findByRole("region", { name: "Updates" });
    expect(screen.queryByRole("region", { name: "Nutzungsdaten" })).not.toBeInTheDocument();
  });
});
