/**
 * The fields and the buttons of the tool form, on the tool page against the
 * mock platform with a catalog of its own.
 */
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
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

/** Keeps every run going until `end`; `stops` counts the requests to stop one. */
function holdRuns() {
  let end = () => {};
  const gate = new Promise<void>((resolve) => {
    end = resolve;
  });
  const held = { end: () => end(), stops: 0 };
  mockServer.use(
    http.get(`${MOCK_PLATFORM_URL}/api/v1/runs/:runId/events/`, async () => {
      await gate;
    }),
    http.post(`${MOCK_PLATFORM_URL}/api/v1/runs/:runId/cancel/`, () => {
      held.stops += 1;
    }),
  );
  return held;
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

describe("running a tool", () => {
  it("runs once on a double-click, and is not stopped by its second click", async () => {
    const { user, sent } = await openTool([]);
    const runs = holdRuns();
    await user.dblClick(screen.getByRole("button", { name: "Ausführen" }));
    const stop = await screen.findByRole("button", { name: "Stopp" });
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(runs.stops).toBe(0);

    // A click of its own stops the run.
    await user.click(stop);
    await waitFor(() => expect(runs.stops).toBe(1));
  });

  it("runs once per Strg+Eingabe, from the text as from a field, and never beside a run", async () => {
    const { user, text, sent } = await openTool(EVENT_FIELDS);
    const runs = holdRuns();
    await user.type(text, "{Control>}{Enter}{/Control}");
    await screen.findByRole("button", { name: "Stopp" });
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(text).toHaveValue("Treffen mit der Fachschaft");

    await user.type(text, "{Control>}{Enter}{/Control}");
    runs.end();
    await expectResult();
    expect(sent).toHaveLength(1);

    await user.type(
      screen.getByRole("textbox", { name: "Titel des Termins" }),
      "Projekttreffen{Control>}{Enter}{/Control}",
    );
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toMatchObject({ event_title: "Projekttreffen" });
  });

  it("does not start a second run on Enter in the form's only line while one is going", async () => {
    const { user, sent } = await openTool(EVENT_FIELDS.slice(0, 1));
    const runs = holdRuns();
    await user.click(screen.getByRole("button", { name: "Ausführen" }));
    await screen.findByRole("button", { name: "Stopp" });

    await user.type(screen.getByRole("textbox", { name: "Titel des Termins" }), "Treffen{Enter}");
    runs.end();
    await expectResult();
    expect(sent).toHaveLength(1);
  });

  it("does not run on Strg+Eingabe while a word is being composed", async () => {
    const { text, sent } = await openTool([]);
    fireEvent.keyDown(text, { key: "Enter", ctrlKey: true, isComposing: true });
    expect(screen.queryByRole("button", { name: "Stopp" })).not.toBeInTheDocument();
    expect(sent).toEqual([]);
  });

  it("does not start again when a double-click on Stopp meets the end of the run", async () => {
    const { user, sent } = await openTool([]);
    await user.click(screen.getByRole("button", { name: "Ausführen" }));
    await expectResult();
    const run = await screen.findByRole("button", { name: "Ausführen" });

    fireEvent.click(run, { detail: 2 });
    expect(screen.queryByRole("button", { name: "Stopp" })).not.toBeInTheDocument();
    expect(sent).toHaveLength(1);
  });
});
