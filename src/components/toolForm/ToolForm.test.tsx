/**
 * The fields and the buttons of the tool form, on the tool page against the
 * mock platform with a catalog of its own.
 */
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http } from "msw";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Field, Tool } from "@/api/types";
import { createHandlers } from "@/mocks/handlers";
import { MOCK_PLATFORM_URL } from "@/platform/browser";
import { mockServer, renderApp } from "@/test/renderApp";

// Whole runs happen here, and the full suite runs many workers at once.
vi.setConfig({ testTimeout: 20_000 });

beforeAll(() => mockServer.listen({ onUnhandledFrame: "error" }));
afterEach(() => mockServer.resetHandlers());
afterAll(() => mockServer.close());

/** The fields of „Event-Briefing“ as the platform's catalog sends them. */
const EVENT_FIELDS: Field[] = [
  { name: "event_title", type: "text", label: "Titel des Termins", required: false, default: null },
  {
    name: "event_date",
    type: "date",
    label: "Datum",
    help_text: "Nötig, wenn du den Termin in deinen Kalender einträgst.",
    required: false,
    default: null,
  },
  {
    name: "event_start",
    type: "time",
    label: "Beginn",
    help_text: "Ohne Uhrzeit gilt der Termin für den ganzen Tag.",
    required: false,
    default: null,
  },
  { name: "event_end", type: "time", label: "Ende", required: false, default: null },
];

function textTool(fields: Field[]): Tool {
  return {
    id: "event-briefing-v1",
    name: "Event-Briefing",
    description: "Ich möchte mich auf einen Termin vorbereiten",
    category: "tools",
    tags: [],
    icon: { kind: "emoji", value: "📅" },
    accepts: { text: true, files: { extensions: [], max_count: 0 } },
    fields,
    web_url: null,
  };
}

/** Opens a tool with these fields and types its text; `sent` holds the fields of every run. */
async function openTool(fields: Field[]) {
  const sent: Record<string, unknown>[] = [];
  mockServer.use(
    http.post(`${MOCK_PLATFORM_URL}/api/v1/runs/`, async ({ request }) => {
      const part = (await request.clone().formData()).get("fields");
      sent.push(JSON.parse(typeof part === "string" ? part : ((await part?.text()) ?? "{}")));
      // No answer: the mock platform's own handler takes the run.
    }),
    ...createHandlers({ frameDelayMs: 0, catalog: [textTool(fields)] }),
  );
  const user = userEvent.setup();
  const app = await renderApp({ path: "/tools/event-briefing-v1" });
  const text = await screen.findByRole("textbox", { name: "Text" });
  await user.type(text, "Treffen mit der Fachschaft");
  return { ...app, user, text, sent };
}

async function expectResult() {
  const result = await screen.findByRole("region", { name: "Ergebnis" });
  expect(await within(result).findByText("wichtigsten Ergebnisse")).toBeVisible();
}

describe("the fields of a tool", () => {
  it("takes dates and times in Windows' own fields and sends them as ISO values", async () => {
    const { user, sent } = await openTool(EVENT_FIELDS);
    const date = screen.getByLabelText("Datum");
    const start = screen.getByLabelText("Beginn");
    expect(date).toHaveAttribute("type", "date");
    expect(start).toHaveAttribute("type", "time");
    expect(date).toHaveAccessibleDescription(
      "Nötig, wenn du den Termin in deinen Kalender einträgst.",
    );

    await user.type(date, "2026-12-24");
    await user.type(start, "14:00");
    await user.click(screen.getByRole("button", { name: "Ausführen" }));

    await expectResult();
    // An empty field stays empty.
    expect(sent).toEqual([
      { event_title: "", event_date: "2026-12-24", event_start: "14:00", event_end: "" },
    ]);
  });

  it("shows that a required choice is still open, also with a single option", async () => {
    const { user, sent } = await openTool([
      {
        name: "collection_id",
        type: "select",
        label: "Sammlung",
        required: true,
        default: null,
        options: [{ value: "7", label: "Skripte" }],
      },
    ]);
    const choice = screen.getByRole("combobox", { name: /Sammlung/ });
    expect(choice).toHaveDisplayValue("Bitte wählen");
    await user.click(screen.getByRole("button", { name: "Ausführen" }));
    expect(await screen.findByText("Pflichtfeld")).toBeVisible();
    expect(sent).toEqual([]);

    await user.selectOptions(choice, "Skripte");
    expect(within(choice).getAllByRole("option")).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "Ausführen" }));
    await expectResult();
    expect(sent).toEqual([{ collection_id: "7" }]);
  });
});
