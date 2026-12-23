import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { NIB_PET_REMINDER_MINUTES_KEY, NIB_PET_REMINDERS_KEY } from "@/features/nib/nib";
import { clientConfig } from "@/mocks/fixtures";
import { MOCK_PLATFORM_URL } from "@/platform/browser";
import { mockServer, renderApp } from "@/test/renderApp";

beforeAll(() => mockServer.listen({ onUnhandledFrame: "error" }));
afterEach(() => mockServer.resetHandlers());
afterAll(() => mockServer.close());

const base = MOCK_PLATFORM_URL;

describe("Einstellungen → Erinnerungen", () => {
  function offer(features: Partial<typeof clientConfig.features>) {
    mockServer.use(
      http.get(`${base}/api/v1/client/config/`, () =>
        HttpResponse.json({ ...clientConfig, features: { ...clientConfig.features, ...features } }),
      ),
    );
  }

  it("offers the reminders without calendar reminders, and no lead time", async () => {
    offer({ calendar_reminders: false });
    const user = userEvent.setup();
    const { services } = await renderApp({ path: "/settings" });

    const reminders = await screen.findByRole("switch", { name: "Anstehendes ankündigen" });
    expect(reminders).toHaveAccessibleDescription(
      "Sind Lernkarten fällig, bekommst du einmal am Tag eine Benachrichtigung. " +
        "Ist eine Kursfrist heute oder morgen, bekommst du eine Benachrichtigung. " +
        "Gilt nur für diesen PC.",
    );
    await user.click(reminders);
    await waitFor(() => expect(reminders).toBeChecked());
    expect(await services.bridge.store.get(NIB_PET_REMINDERS_KEY)).toBe(true);
    expect(screen.queryByRole("radiogroup", { name: "Wie lange vorher" })).toBeNull();
  });

  it("offers no reminders while the platform offers nothing to remind of", async () => {
    offer({ calendar_reminders: false, flashcards: false, courses: false });
    await renderApp({ path: "/settings" });
    await screen.findByRole("region", { name: "Autostart" });
    expect(screen.queryByRole("switch", { name: "Anstehendes ankündigen" })).toBeNull();
  });

  it("turns calendar reminders on with a lead time, kept on this PC", async () => {
    offer({ calendar_reminders: true });
    const user = userEvent.setup();
    const { services } = await renderApp({ path: "/settings" });

    const reminders = await screen.findByRole("switch", { name: "Anstehendes ankündigen" });
    expect(reminders).not.toBeChecked();
    expect(reminders).toHaveAccessibleDescription(/Vor einem Termin aus deinem Kalender/);
    expect(screen.queryByRole("radiogroup", { name: "Wie lange vorher" })).toBeNull();

    await user.click(reminders);
    await waitFor(() => expect(reminders).toBeChecked());
    expect(await services.bridge.store.get(NIB_PET_REMINDERS_KEY)).toBe(true);

    const lead = await screen.findByRole("radiogroup", { name: "Wie lange vorher" });
    const options = within(lead).getAllByRole("radio");
    expect(options.map((option) => option.getAttribute("value"))).toEqual(["5", "10", "15", "30"]);
    await waitFor(() =>
      expect(within(lead).getByRole("radio", { name: "10 Minuten vorher" })).toBeChecked(),
    );
    await user.click(within(lead).getByRole("radio", { name: "15 Minuten vorher" }));
    await waitFor(() =>
      expect(within(lead).getByRole("radio", { name: "15 Minuten vorher" })).toBeChecked(),
    );
    expect(await services.bridge.store.get(NIB_PET_REMINDER_MINUTES_KEY)).toBe(15);
  });

  it("offers them without Nib, and not in Nib's settings", async () => {
    offer({ calendar_reminders: true, nib: false });
    mockServer.use(
      http.get(`${base}/api/v1/assistants/nib/`, () => HttpResponse.json({}, { status: 403 })),
    );
    await renderApp({ path: "/settings" });
    const section = await screen.findByRole("region", { name: "Erinnerungen" });
    expect(
      within(section).getByRole("switch", { name: "Anstehendes ankündigen" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Nib" })).toBeNull();
  });
});
