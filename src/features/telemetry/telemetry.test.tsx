import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import de from "@/i18n/locales/de.json";
import en from "@/i18n/locales/en.json";
import { clientConfig } from "@/mocks/fixtures";
import { STORE_KEYS } from "@/platform/bridge";
import { MOCK_PLATFORM_URL } from "@/platform/browser";
import { mockServer, renderApp } from "@/test/renderApp";
import {
  CONSENT_TEXT_VERSION,
  parseConsent,
  parseConsentRecord,
  REPORT_INTERVAL_MS,
  reportDue,
} from "./telemetry";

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

/** FNV-1a over the consent text of both languages. */
function fingerprint(): string {
  const parts = [de.telemetry, en.telemetry].flatMap((texts) => [
    texts.askTitle,
    texts.askText,
    texts.askChange,
    texts.agree,
    texts.decline,
  ]);
  let hash = 0x811c9dc5;
  for (const char of parts.join("\u0000")) {
    hash = Math.imul(hash ^ (char.codePointAt(0) ?? 0), 0x01000193) >>> 0;
  }
  return hash.toString(16);
}

/** The consent text of each version: a changed text needs a new `CONSENT_TEXT_VERSION`. */
const CONSENT_TEXTS: Record<string, string> = { "2026-12-21": "513d1b75" };

describe("the consent record", () => {
  it("names a version for exactly the consent text the dialog shows", () => {
    expect(CONSENT_TEXTS[CONSENT_TEXT_VERSION]).toBe(fingerprint());
  });

  it("reads only a well-formed record", () => {
    const at = "2026-12-21T10:20:30.000Z";
    expect(parseConsentRecord({ answer: "agreed", at, text_version: "v1" })).toEqual({
      answer: "agreed",
      at,
      text_version: "v1",
    });
    expect(parseConsentRecord({ answer: "withdrawn", at })).toEqual({
      answer: "withdrawn",
      at,
      text_version: null,
    });
    for (const bad of [
      null,
      "yes",
      true,
      {},
      { answer: "maybe", at },
      { answer: "agreed", at: "x" },
    ]) {
      expect(parseConsentRecord(bad)).toBeNull();
    }
  });
});

/**
 * The consent dialog. Under jsdom, Fluent's focus trap (tabster) now and then marks the
 * open dialog aria-hidden when the machine is busy (see nib.test.tsx), so its name is not
 * computed and role queries inside it fail. These queries include hidden elements and
 * find the dialog by its title text; its role and buttons are still checked.
 */
const findDialog = async (title = "Hilfst du, die App zu verbessern?") => {
  let found: HTMLElement | undefined;
  await waitFor(() => {
    found = screen
      .getAllByRole("alertdialog", { hidden: true })
      .find((dialog) => dialog.textContent?.startsWith(title));
    expect(found).toBeDefined();
  });
  return found as HTMLElement;
};

describe("the question after sign-in", () => {
  it("sends a report with a random id once the person agrees", async () => {
    const { reports } = recordTelemetry();
    const { services, storage } = await renderApp({ telemetry: null });

    const dialog = await findDialog();
    expect(reports).toHaveLength(0);
    await userEvent.click(within(dialog).getByRole("button", { name: "Ja, senden", hidden: true }));

    await waitFor(() => expect(reports).toHaveLength(1));
    const [report] = reports;
    expect(report).toEqual({
      installation_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      language: "de",
      locked_build: false,
    });
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect([...Object.values(storage)].join()).toContain(String(report?.installation_id));
    expect(await services.bridge.store.get(STORE_KEYS.telemetryConsent)).toEqual({
      answer: "agreed",
      at: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
      text_version: CONSENT_TEXT_VERSION,
    });
  });

  it("calls the data pseudonymous and says what that means", async () => {
    await renderApp({ telemetry: null });

    const dialog = await findDialog();
    expect(within(dialog).getByText(/pseudonyme Nutzungsdaten/)).toBeVisible();
    expect(within(dialog).getByText(/Pseudonym heißt: Statt deines Namens/)).toBeVisible();
    expect(within(dialog).queryByText(/anonym/i)).not.toBeInTheDocument();
  });

  it("sends nothing when the person declines, and does not ask again", async () => {
    const { reports } = recordTelemetry();
    const { services } = await renderApp({ telemetry: null });

    const dialog = await findDialog();
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Nein, danke", hidden: true }),
    );

    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(reports).toHaveLength(0);
    expect(await services.bridge.store.get(STORE_KEYS.telemetryConsent)).toEqual({
      answer: "declined",
      at: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
      text_version: CONSENT_TEXT_VERSION,
    });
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
    expect(await services.bridge.store.get(STORE_KEYS.telemetryConsent)).toMatchObject({
      answer: "withdrawn",
    });
    expect(await section.findByText(/^Widerrufen am /)).toBeVisible();
  });

  it("shows when and on which text the person agreed", async () => {
    recordTelemetry();
    const { services } = await renderApp({ path: "/settings", telemetry: true });
    await services.bridge.store.set(STORE_KEYS.telemetryConsent, {
      answer: "agreed",
      at: "2026-12-21T10:20:00.000Z",
      text_version: "2026-12-21",
    });

    const section = within(await screen.findByRole("region", { name: "Nutzungsdaten" }));
    expect(await section.findByText(/^Zugestimmt am .*2026/)).toBeVisible();
    expect(section.getByText(/Fassung 2026-12-21 des Einwilligungstextes/)).toBeVisible();
  });

  it("is hidden while the platform collects nothing", async () => {
    withTelemetrySwitch(false);
    await renderApp({ path: "/settings" });

    await screen.findByRole("region", { name: "Updates" });
    expect(screen.queryByRole("region", { name: "Nutzungsdaten" })).not.toBeInTheDocument();
  });
});
