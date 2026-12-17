import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createI18n } from "@/i18n";
import { transcriptErrorMessage } from "@/lib/errorMessage";
import { clientConfig } from "@/mocks/fixtures";
import { MOCK_PLATFORM_URL } from "@/platform/browser";
import { createFakeMeetings } from "@/platform/fakeMeetings";
import type { MeetingRecording } from "@/platform/meetings";
import { mockServer, renderApp } from "@/test/renderApp";
import { canTranscribe, fileStem, formatDuration, recordingTitle } from "./meetings";

beforeAll(() => mockServer.listen({ onUnhandledFrame: "error" }));
afterEach(() => mockServer.resetHandlers());
afterAll(() => mockServer.close());

const CREATED = Date.UTC(2026, 11, 16, 9, 30);

function recording(overrides: Partial<MeetingRecording> = {}): MeetingRecording {
  return {
    id: "rec-1",
    title: "Jour fixe",
    createdAtMs: CREATED,
    durationSeconds: 1500,
    bytes: 1500 * 32_000,
    sources: { microphone: true, system: true },
    state: "saved",
    transcript: { status: "none", partsDone: 0, partsTotal: 0, chars: 0, edited: false },
    analyses: [],
    ...overrides,
  };
}

/** A clock and a scheduler the test drives instead of timers. */
function manualClock() {
  let time = CREATED;
  const ticks = new Set<() => void>();
  return {
    now: () => time,
    schedule: (tick: () => void) => {
      ticks.add(tick);
      return () => ticks.delete(tick);
    },
    advance(seconds: number) {
      time += seconds * 1000;
      for (const tick of ticks) tick();
    },
  };
}

describe("Meetings view", () => {
  it("is in the rail and opens with the recorder and an empty list", async () => {
    await renderApp({ path: "/meetings" });
    expect(await screen.findByRole("tab", { name: "Meetings" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByRole("heading", { level: 1, name: "Meetings" })).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "Mikrofon" })).toBeChecked();
    expect(screen.getByRole("switch", { name: "PC-Ton (z. B. Videokonferenz)" })).toBeChecked();
    expect(await screen.findByText("Noch keine Aufnahmen.")).toBeInTheDocument();
  });

  it("records, pauses and stops, then opens the new recording", async () => {
    const user = userEvent.setup();
    const clock = manualClock();
    const meetings = createFakeMeetings({ now: clock.now, schedule: clock.schedule });
    await renderApp({ path: "/meetings", meetings });

    await user.type(await screen.findByRole("textbox", { name: /Titel/ }), "Team-Runde");
    await user.click(screen.getByRole("button", { name: "Aufnahme starten" }));
    expect(await screen.findByRole("heading", { name: "Aufnahme läuft" })).toBeInTheDocument();

    clock.advance(65);
    expect(await screen.findByRole("timer")).toHaveTextContent("1:05");

    await user.click(screen.getByRole("button", { name: "Pausieren" }));
    expect(await screen.findByRole("heading", { name: "Aufnahme pausiert" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Aufnahme beenden" }));

    expect(
      await screen.findByRole("heading", { level: 2, name: "Team-Runde" }),
    ).toBeInTheDocument();
    const list = screen.getByRole("list");
    expect(within(list).getByRole("button", { name: /Team-Runde/ })).toHaveAttribute(
      "aria-current",
      "true",
    );
    expect(screen.getByRole("button", { name: "Verschriftlichen" })).toBeEnabled();
  });

  it("words a recorder error by its code", async () => {
    const user = userEvent.setup();
    const result = await renderApp({ path: "/meetings" });
    vi.spyOn(result.services.bridge.meetings, "start").mockRejectedValue({
      code: "microphone_unavailable",
      message: "no device",
    });
    await user.click(await screen.findByRole("button", { name: "Aufnahme starten" }));
    expect(await screen.findByText(/Das Mikrofon ist nicht erreichbar/)).toBeInTheDocument();
  });

  it("needs at least one source", async () => {
    const user = userEvent.setup();
    await renderApp({ path: "/meetings" });
    await user.click(await screen.findByRole("switch", { name: "Mikrofon" }));
    await user.click(screen.getByRole("switch", { name: "PC-Ton (z. B. Videokonferenz)" }));
    expect(screen.getByRole("button", { name: "Aufnahme starten" })).toBeDisabled();
  });

  it("transcribes a saved recording, then runs and keeps an analysis", async () => {
    const user = userEvent.setup();
    const meetings = createFakeMeetings({
      // One part: jsdom's FormData turns line breaks into CRLF and undici then refuses the body.
      recordings: [recording({ durationSeconds: 300 })],
      transcribePart: async (index) => `Teil ${index + 1}: Wir besprechen den Haushalt.`,
    });
    const result = await renderApp({ path: "/meetings?r=rec-1", meetings });

    await user.click(await screen.findByRole("button", { name: "Verschriftlichen" }));
    expect(await screen.findByText("Fertig verschriftlicht.")).toBeInTheDocument();
    const text = await screen.findByRole("textbox", { name: /^Text/ });
    expect(text).toHaveValue("Teil 1: Wir besprechen den Haushalt.");

    const save = vi.spyOn(result.services.bridge.meetings, "saveAnalysis");
    expect(screen.getByRole("combobox", { name: "Auswertung" })).toHaveValue("meetingminutes-v1");
    expect(screen.getByRole("combobox", { name: "Vorlage" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Auswerten" }));

    const region = await screen.findByRole("region", { name: "Ergebnis" });
    await waitFor(() =>
      expect(within(region).getByRole("button", { name: "Kopieren" })).toBeVisible(),
    );
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save.mock.calls[0]?.[1]).toMatchObject({
      toolId: "meetingminutes-v1",
      toolName: "Protokoll-Generator",
    });
    const saved = await screen.findByRole("article", { name: "Protokoll-Generator" });
    await user.click(within(saved).getByRole("button", { name: "Anzeigen" }));
    expect(await within(saved).findByRole("button", { name: /Kopieren/ })).toBeInTheDocument();
  });

  it("says the platform's words when a transcription stopped", async () => {
    const meetings = createFakeMeetings({
      recordings: [
        recording({
          transcript: {
            status: "partial",
            partsDone: 1,
            partsTotal: 3,
            chars: 20,
            edited: false,
            errorCode: "insufficient_credits",
            errorDetail: "Dein Guthaben reicht nicht aus.",
          },
        }),
      ],
      transcripts: { "rec-1": "Teil 1 ist fertig." },
    });
    await renderApp({ path: "/meetings?r=rec-1", meetings });
    expect(await screen.findByText("Dein Guthaben reicht nicht aus.")).toBeInTheDocument();
    expect(screen.getByText("Teilweise verschriftlicht: 1 von 3 Teilen.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Fortsetzen" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Neu beginnen" })).toBeEnabled();
  });

  it("keeps the recordings reachable when the switch is off, without recording", async () => {
    mockServer.use(
      http.get(`${MOCK_PLATFORM_URL}/api/v1/client/config/`, () =>
        HttpResponse.json({
          ...clientConfig,
          features: { ...clientConfig.features, meeting_recorder: false },
        }),
      ),
    );
    const meetings = createFakeMeetings({ recordings: [recording()] });
    await renderApp({ path: "/meetings?r=rec-1", meetings });
    expect(await screen.findByText(/Die Meeting-Aufnahme ist auf/)).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "Meetings" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Aufnahme starten" })).not.toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Audio speichern unter …" })).toBeEnabled();
    expect(screen.getByText(/kein Werkzeug zum Verschriftlichen/)).toBeInTheDocument();
  });

  it("deletes a recording after confirmation", async () => {
    const user = userEvent.setup();
    const meetings = createFakeMeetings({ recordings: [recording()] });
    await renderApp({ path: "/meetings?r=rec-1", meetings });
    await user.click(await screen.findByRole("button", { name: "Löschen" }));
    const dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "Löschen" }));
    expect(await screen.findByText("Noch keine Aufnahmen.")).toBeInTheDocument();
  });
});

describe("meeting helpers", () => {
  it("formats durations", () => {
    expect(formatDuration(0)).toBe("0:00");
    expect(formatDuration(65)).toBe("1:05");
    expect(formatDuration(3909)).toBe("1:05:09");
  });

  it("names an untitled recording by its date and makes safe file names", () => {
    expect(recordingTitle(recording({ title: "  " }), "de")).toMatch(/2026/);
    expect(fileStem('Plan: A/B "neu"?.')).toBe("Plan A B neu");
    expect(fileStem("...")).toBe("Meeting");
  });

  it("transcribes only a finished recording with sound", () => {
    expect(canTranscribe(recording())).toBe(true);
    expect(canTranscribe(recording({ state: "recording" }))).toBe(false);
    expect(canTranscribe(recording({ durationSeconds: 0 }))).toBe(false);
  });

  it("words transcript errors: the platform's detail, a known code, else a fallback", async () => {
    const { t } = await createI18n("de");
    expect(transcriptErrorMessage(t, {})).toBeNull();
    expect(transcriptErrorMessage(t, { errorCode: "" })).toBeNull();
    expect(transcriptErrorMessage(t, { errorCode: "x", errorDetail: "Vom Server." })).toBe(
      "Vom Server.",
    );
    expect(transcriptErrorMessage(t, { errorCode: "network_error" })).toMatch(/nicht erreichbar/);
    expect(transcriptErrorMessage(t, { errorCode: "something_new" })).toMatch(/fehlgeschlagen/);
  });
});
