import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createI18n } from "@/i18n";
import { transcriptErrorMessage } from "@/lib/errorMessage";
import { clientConfig } from "@/mocks/fixtures";
import {
  createMeetingStore,
  type MeetingStore,
  meetingSyncHandlers,
  webMeeting,
} from "@/mocks/meetings";
import { MOCK_PLATFORM_URL } from "@/platform/browser";
import type { DictationConfig } from "@/platform/dictation";
import { createFakeDictation } from "@/platform/fakeDictation";
import { createFakeMeetings } from "@/platform/fakeMeetings";
import type { MeetingRecording } from "@/platform/meetings";
import { contrastStyle } from "@/test/contrastStyle";
import { mockServer, renderApp } from "@/test/renderApp";
import { canTranscribe, fileStem, formatDuration, recordingTitle } from "./meetings";

beforeAll(() => mockServer.listen({ onUnhandledFrame: "error" }));
afterEach(() => mockServer.resetHandlers());
afterAll(() => mockServer.close());

const CREATED = Date.UTC(2026, 11, 16, 9, 30);

const DICTATION_CONFIG: DictationConfig = {
  local: true,
  server: { available: false, tool_id: "" },
  cleanup: { available: false, tool_id: "" },
  max_seconds: 300,
  models: [
    {
      id: "parakeet",
      engine: "sherpa_onnx",
      packaging: "tar_bz2",
      label: "Parakeet Deutsch",
      languages: ["de"],
      url: "https://example.org/parakeet.tar.bz2",
      sha256: "a".repeat(64),
      bytes: 1_000,
      license: "CC-BY-4.0",
      recommended: true,
    },
  ],
};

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
    share: { shared: false, platformId: null, revision: null },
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
  it("is in the rail and opens with the list; the recorder is a view of its own", async () => {
    const user = userEvent.setup();
    await renderApp({ path: "/meetings" });
    expect(await screen.findByRole("tab", { name: "Meetings" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByRole("heading", { level: 1, name: "Meetings" })).toBeInTheDocument();
    expect(await screen.findByText("Noch keine Aufnahmen.")).toBeInTheDocument();
    expect(screen.queryByRole("switch", { name: "Mikrofon" })).not.toBeInTheDocument();

    await user.click(await screen.findByRole("button", { name: "Neue Aufnahme" }));
    expect(
      await screen.findByRole("heading", { level: 1, name: "Neue Aufnahme" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "Mikrofon" })).toBeChecked();
    expect(screen.getByRole("switch", { name: "PC-Ton (z. B. Videokonferenz)" })).toBeChecked();
    expect(screen.queryByText("Noch keine Aufnahmen.")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Zu den Aufnahmen" }));
    expect(await screen.findByText("Noch keine Aufnahmen.")).toBeInTheDocument();
  });

  it("records, pauses and stops, then opens the new recording", async () => {
    const user = userEvent.setup();
    const clock = manualClock();
    const meetings = createFakeMeetings({ now: clock.now, schedule: clock.schedule });
    const result = await renderApp({ path: "/meetings?view=new", meetings });

    await user.type(await screen.findByRole("textbox", { name: /Titel/ }), "Team-Runde");
    await user.click(screen.getByRole("button", { name: "Aufnahme starten" }));
    expect(await screen.findByRole("heading", { name: "Aufnahme läuft" })).toBeInTheDocument();

    clock.advance(65);
    expect(await screen.findByRole("timer")).toHaveTextContent("1:05");

    // The list says a recording runs and leads back to it.
    await result.router.navigate({ to: "/meetings" });
    expect(await screen.findByText(/Eine Aufnahme läuft/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Neue Aufnahme" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Zur Aufnahme" }));

    await user.click(await screen.findByRole("button", { name: "Pausieren" }));
    expect(await screen.findByRole("heading", { name: "Aufnahme pausiert" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Aufnahme beenden" }));

    expect(
      await screen.findByRole("heading", { level: 2, name: "Team-Runde" }),
    ).toBeInTheDocument();
    const list = screen.getByRole("list", { name: "Aufnahmen" });
    expect(within(list).getByRole("button", { name: /Team-Runde/ })).toHaveAttribute(
      "aria-current",
      "true",
    );
    expect(screen.getByRole("button", { name: "Verschriftlichen" })).toBeEnabled();
  });

  it("marks the open recording also under a contrast theme", async () => {
    const meetings = createFakeMeetings({
      recordings: [recording(), recording({ id: "rec-2", title: "Planung" })],
    });
    await renderApp({ path: "/meetings?r=rec-2", meetings });

    const list = await screen.findByRole("list", { name: "Aufnahmen" });
    const open = within(list).getByRole("button", { name: /Planung/ });
    expect(contrastStyle(open)).toMatch(/highlight/i);
    const other = within(list).getByRole("button", { name: /Jour fixe/ });
    expect(contrastStyle(other)).not.toMatch(/highlight/i);
  });

  it("words a recorder error by its code", async () => {
    const user = userEvent.setup();
    const result = await renderApp({ path: "/meetings?view=new" });
    vi.spyOn(result.services.bridge.meetings, "start").mockRejectedValue({
      code: "microphone_unavailable",
      message: "no device",
    });
    await user.click(await screen.findByRole("button", { name: "Aufnahme starten" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/Das Mikrofon ist nicht erreichbar/);
  });

  it("says where people record when the audio will be deleted", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(CREATED);
    await renderApp({ path: "/meetings?view=new" });
    expect(
      await screen.findByText(/löscht die App ab dem 15\. Januar 2027, 30 Tage/),
    ).toBeInTheDocument();
    clock.mockRestore();
  });

  it("names a recording's deletion day", async () => {
    const meetings = createFakeMeetings({ recordings: [recording()] });
    await renderApp({ path: "/meetings?r=rec-1", meetings });
    expect(
      await screen.findByText(/Ab dem 15\. Januar 2027 löscht die App den Ton/),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Audio speichern unter …" })).toBeEnabled();
  });

  it("says that the audio is gone and offers no export of it", async () => {
    const meetings = createFakeMeetings({
      recordings: [recording({ bytes: 0, audioRemoved: true })],
    });
    await renderApp({ path: "/meetings?r=rec-1", meetings });
    expect(await screen.findByText(/Die App hat den Ton 30 Tage/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Audio speichern unter …" })).toBeDisabled();
  });

  it("keeps the old transcript when a new run fails", async () => {
    const user = userEvent.setup();
    const meetings = createFakeMeetings({
      recordings: [recording({ durationSeconds: 300 })],
      transcripts: { "rec-1": "Von Hand korrigiert." },
      transcribePart: () => Promise.reject({ code: "network_error" }),
    });
    await meetings.setTranscript("rec-1", "Von Hand korrigiert.");
    await renderApp({ path: "/meetings?r=rec-1", meetings });
    await user.click(await screen.findByRole("button", { name: "Erneut verschriftlichen" }));
    const dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "Neu beginnen" }));
    expect(await screen.findByText(/bisheriges Transkript ist erhalten/)).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: /^Text/ })).toHaveValue("Von Hand korrigiert.");
    // Nothing is left to resume, so the reason does not send people there.
    expect(screen.getByRole("alert")).toHaveTextContent("Die Plattform war nicht erreichbar.");
    expect(screen.getByRole("alert")).not.toHaveTextContent(/setz die/);
  });

  it("says that a half-done new run still shows the old transcript", async () => {
    const transcript = { status: "partial" as const, partsDone: 1, partsTotal: 3, chars: 3 };
    const meetings = createFakeMeetings({
      recordings: [recording({ transcript: { ...transcript, edited: false, previousKept: true } })],
      transcripts: { "rec-1": "Alt" },
    });
    await renderApp({ path: "/meetings?r=rec-1", meetings });
    expect(await screen.findByText(/noch dein bisheriges Transkript/)).toBeInTheDocument();
  });

  it("needs at least one source", async () => {
    const user = userEvent.setup();
    await renderApp({ path: "/meetings?view=new" });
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
    // The kept result is read under the next step, not beside the run.
    expect(screen.queryByRole("article", { name: "Protokoll-Generator" })).toBeNull();
    await user.click(await screen.findByRole("button", { name: "Ansehen" }));
    expect(screen.getByRole("tab", { name: "Ansehen und exportieren" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.queryByRole("button", { name: "Auswerten" })).toBeNull();
    const saved = await screen.findByRole("article", { name: "Protokoll-Generator" });
    // The newest result opens by itself.
    expect(within(saved).getByRole("button", { name: "Ausblenden" })).toBeInTheDocument();
    expect(await within(saved).findByRole("button", { name: /Kopieren/ })).toBeInTheDocument();
    const whole = screen.getByRole("region", { name: "Ganzes Meeting" });
    expect(await within(whole).findByRole("button", { name: /Kopieren/ })).toBeInTheDocument();
    const transcript = screen.getByRole("region", { name: "Transkript" });
    expect(within(transcript).getByText("Teil 1: Wir besprechen den Haushalt.")).toBeVisible();

    await user.click(screen.getByRole("tab", { name: "Bearbeiten" }));
    expect(screen.getByRole("button", { name: "Auswerten" })).toBeInTheDocument();
    expect(screen.queryByRole("article", { name: "Protokoll-Generator" })).toBeNull();
  });

  it("opens a recording with analyses on what came of it", async () => {
    const meetings = createFakeMeetings({
      recordings: [
        recording({
          transcript: { status: "done", partsDone: 1, partsTotal: 1, chars: 0, edited: false },
          analyses: [
            {
              id: "a1",
              toolId: "meetingminutes-v1",
              toolName: "Protokoll-Generator",
              runId: "run-1",
              createdAtMs: CREATED,
            },
          ],
        }),
      ],
    });
    await renderApp({ path: "/meetings?r=rec-1", meetings });
    expect(await screen.findByRole("tab", { name: "Ansehen und exportieren" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByRole("article", { name: "Protokoll-Generator" })).toBeInTheDocument();
    expect(screen.getByText("Noch kein Transkript.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Erneut verschriftlichen" })).toBeNull();
  });

  it("points to the work when there is nothing to view yet", async () => {
    const user = userEvent.setup();
    await renderApp({
      path: "/meetings?r=rec-1",
      meetings: createFakeMeetings({ recordings: [recording()] }),
    });
    await user.click(await screen.findByRole("tab", { name: "Ansehen und exportieren" }));
    expect(screen.getByText(/Noch nichts zum Ansehen/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Zum Bearbeiten" }));
    expect(screen.getByRole("button", { name: "Verschriftlichen" })).toBeInTheDocument();
  });

  it("transcribes on this PC when a dictation model is installed, or on the platform", async () => {
    const user = userEvent.setup();
    const dictation = createFakeDictation({ stepMs: 0, levelMs: 0 });
    dictation.setPlatformConfig(DICTATION_CONFIG);
    await dictation.downloadModel("parakeet");
    const meetings = createFakeMeetings({
      recordings: [recording({ durationSeconds: 300 })],
      transcribePart: async () => "Lokal erkannt.",
    });
    const result = await renderApp({ path: "/meetings?r=rec-1", meetings, dictation });
    const transcribe = vi.spyOn(result.services.bridge.meetings, "transcribe");

    const here = await screen.findByRole("radio", { name: "Auf diesem PC (Parakeet Deutsch)" });
    expect(here).toBeChecked();
    expect(screen.getByText(/Das Audio bleibt auf diesem PC/)).toBeInTheDocument();
    await user.click(screen.getByRole("radio", { name: "Auf der Plattform" }));
    expect(screen.getByText(/an die Plattform geschickt/)).toBeInTheDocument();
    await user.click(here);

    await user.click(screen.getByRole("button", { name: "Verschriftlichen" }));
    expect(await screen.findByText("Fertig verschriftlicht.")).toBeInTheDocument();
    expect(transcribe.mock.calls[0]?.[1]).toMatchObject({
      local: true,
      toolId: "",
      restart: false,
    });
  });

  it("transcribes on the platform without asking when no model is installed", async () => {
    const user = userEvent.setup();
    const meetings = createFakeMeetings({
      recordings: [recording({ durationSeconds: 300 })],
      transcribePart: async () => "Vom Server.",
    });
    const result = await renderApp({ path: "/meetings?r=rec-1", meetings });
    const transcribe = vi.spyOn(result.services.bridge.meetings, "transcribe");
    await user.click(await screen.findByRole("button", { name: "Verschriftlichen" }));
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
    await waitFor(() => expect(transcribe).toHaveBeenCalledTimes(1));
    expect(transcribe.mock.calls[0]?.[1]).toMatchObject({ local: false });
    expect(transcribe.mock.calls[0]?.[1].toolId).not.toBe("");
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
    expect(await screen.findByText(/kein Werkzeug zum Verschriftlichen/)).toBeInTheDocument();
  });

  it("keeps unsaved transcript corrections while another recording is open", async () => {
    const user = userEvent.setup();
    const done = { status: "done", partsDone: 1, partsTotal: 1, chars: 17, edited: false } as const;
    const meetings = createFakeMeetings({
      recordings: [
        recording({ transcript: done }),
        recording({ id: "rec-2", title: "Planung", createdAtMs: CREATED - 1000 }),
      ],
      transcripts: { "rec-1": "Herr Meier kommt." },
    });
    await renderApp({ path: "/meetings?r=rec-1", meetings });
    const text = await screen.findByRole("textbox", { name: /^Text/ });
    await waitFor(() => expect(text).toHaveValue("Herr Meier kommt."));
    await user.type(text, " Frau Kaya auch.");

    await user.click(screen.getByRole("button", { name: /Planung/ }));
    expect(await screen.findByRole("heading", { level: 2, name: "Planung" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Jour fixe/ }));

    expect(await screen.findByRole("textbox", { name: /^Text/ })).toHaveValue(
      "Herr Meier kommt. Frau Kaya auch.",
    );
    await user.click(screen.getByRole("button", { name: "Änderungen speichern" }));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Änderungen speichern" })).toBeNull(),
    );
    expect(await meetings.transcript("rec-1")).toBe("Herr Meier kommt. Frau Kaya auch.");
  });

  it("warns that a kept correction would replace a transcript changed meanwhile", async () => {
    const user = userEvent.setup();
    const done = { status: "done", partsDone: 1, partsTotal: 1, chars: 17, edited: false } as const;
    const meetings = createFakeMeetings({
      recordings: [
        recording({ transcript: done }),
        recording({ id: "rec-2", title: "Planung", createdAtMs: CREATED - 1000 }),
      ],
      transcripts: { "rec-1": "Herr Meier kommt." },
    });
    await renderApp({ path: "/meetings?r=rec-1", meetings });
    const text = await screen.findByRole("textbox", { name: /^Text/ });
    await waitFor(() => expect(text).toHaveValue("Herr Meier kommt."));
    await user.type(text, " Frau Kaya auch.");
    expect(screen.queryByText(/hat sich geändert, seit du/)).toBeNull();

    await user.click(screen.getByRole("button", { name: /Planung/ }));
    await meetings.setTranscript("rec-1", "Herr Maier kommt später.");
    await user.click(screen.getByRole("button", { name: /Jour fixe/ }));

    expect(await screen.findByText(/hat sich geändert, seit du/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Verwerfen" }));
    expect(screen.getByRole("textbox", { name: /^Text/ })).toHaveValue("Herr Maier kommt später.");
  });

  it("opens on the work when a result could not be kept while the person was away", async () => {
    const user = userEvent.setup();
    let finish = () => {};
    const gate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    mockServer.use(
      http.get(`${MOCK_PLATFORM_URL}/api/v1/runs/:runId/events/`, async () => {
        await gate;
      }),
    );
    const meetings = createFakeMeetings({
      recordings: [
        recording({
          transcript: { status: "done", partsDone: 1, partsTotal: 1, chars: 15, edited: false },
          analyses: [
            { id: "a1", toolId: "", toolName: "Notiz", runId: null, createdAtMs: CREATED },
          ],
        }),
        recording({ id: "rec-2", title: "Planung", createdAtMs: CREATED - 1000 }),
      ],
      transcripts: { "rec-1": "Wir besprechen." },
    });
    vi.spyOn(meetings, "analysis").mockResolvedValue("Text");
    const save = vi.spyOn(meetings, "saveAnalysis").mockRejectedValue(new Error("disk"));
    await renderApp({ path: "/meetings?r=rec-1", meetings });
    await user.click(await screen.findByRole("tab", { name: "Bearbeiten" }));
    await user.click(await screen.findByRole("button", { name: "Auswerten" }));

    await user.click(screen.getByRole("button", { name: /Planung/ }));
    finish();
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    await user.click(screen.getByRole("button", { name: /Jour fixe/ }));

    expect(await screen.findByRole("tab", { name: "Bearbeiten" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(await screen.findByRole("alert")).toBeInTheDocument();
  });

  it("keeps an analysis that finishes after the person left the recording", async () => {
    const user = userEvent.setup();
    let finish = () => {};
    const gate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    mockServer.use(
      http.get(`${MOCK_PLATFORM_URL}/api/v1/runs/:runId/events/`, async () => {
        await gate;
        // Nothing returned: the mock platform's own stream answers.
      }),
    );
    const meetings = createFakeMeetings({
      recordings: [
        recording({
          transcript: { status: "done", partsDone: 1, partsTotal: 1, chars: 15, edited: false },
        }),
        recording({ id: "rec-2", title: "Planung", createdAtMs: CREATED - 1000 }),
      ],
      transcripts: { "rec-1": "Wir besprechen." },
    });
    const save = vi.spyOn(meetings, "saveAnalysis");
    const result = await renderApp({ path: "/meetings?r=rec-1", meetings });
    await user.click(await screen.findByRole("button", { name: "Auswerten" }));
    expect(await screen.findByRole("region", { name: "Ergebnis" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Planung/ }));
    expect(await screen.findByRole("heading", { level: 2, name: "Planung" })).toBeInTheDocument();
    await result.router.navigate({ to: "/chats" });
    finish();

    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save.mock.calls[0]?.[0]).toBe("rec-1");
    await result.router.navigate({ to: "/meetings", search: { r: "rec-1" } });
    // Back on the recording: it says the result is kept and leads to it.
    await user.click(await screen.findByRole("button", { name: "Ansehen" }));
    expect(await screen.findByRole("article", { name: "Protokoll-Generator" })).toBeInTheDocument();
  });

  it("marks a saved analysis a tool wrote as AI text, not a typed note", async () => {
    const analysis = { toolName: "Protokoll-Generator", runId: null, createdAtMs: CREATED };
    const meetings = createFakeMeetings({
      recordings: [recording({ analyses: [{ ...analysis, id: "a1", toolId: "summary-v1" }] })],
    });
    vi.spyOn(meetings, "analysis").mockResolvedValue("## Beschlüsse");
    await renderApp({ path: "/meetings?r=rec-1", meetings });
    const saved = await screen.findByRole("article", { name: "Protokoll-Generator" });
    expect(await within(saved).findByText(/von einer KI erzeugt/)).toBeInTheDocument();
  });

  it("shows no AI line under a typed note taken from the platform", async () => {
    const analysis = { toolName: "Notiz", runId: null, createdAtMs: CREATED };
    const meetings = createFakeMeetings({
      recordings: [recording({ analyses: [{ ...analysis, id: "a1", toolId: "" }] })],
    });
    vi.spyOn(meetings, "analysis").mockResolvedValue("Kaffee holen");
    await renderApp({ path: "/meetings?r=rec-1", meetings });
    const saved = await screen.findByRole("article", { name: "Notiz" });
    expect(await within(saved).findByText("Kaffee holen")).toBeInTheDocument();
    expect(within(saved).queryByText(/von einer KI erzeugt/)).toBeNull();
  });

  it("deletes a recording after confirmation", async () => {
    const user = userEvent.setup();
    const meetings = createFakeMeetings({ recordings: [recording()] });
    await renderApp({ path: "/meetings?r=rec-1", meetings });
    await user.click(await screen.findByRole("button", { name: "Löschen" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).not.toHaveTextContent("auf der Plattform");
    await user.click(within(dialog).getByRole("button", { name: "Löschen" }));
    expect(await screen.findByText("Noch keine Aufnahmen.")).toBeInTheDocument();
  });

  it("moves focus to the list after a delete, not to the page", async () => {
    const user = userEvent.setup();
    const meetings = createFakeMeetings({
      recordings: [recording(), recording({ id: "rec-2", title: "Planung" })],
    });
    await renderApp({ path: "/meetings?r=rec-1", meetings });
    await user.click(await screen.findByRole("button", { name: "Löschen" }));
    const dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "Löschen" }));
    const heading = screen.getByRole("heading", { level: 2, name: "Aufnahmen" });
    await waitFor(() => expect(heading).toHaveFocus());
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /Jour fixe/ })).not.toBeInTheDocument(),
    );
    expect(screen.getByRole("button", { name: /Planung/ })).toBeInTheDocument();
  });

  it("announces a failed delete as an alert and keeps the recording open", async () => {
    const user = userEvent.setup();
    const meetings = createFakeMeetings({ recordings: [recording()] });
    vi.spyOn(meetings, "remove").mockRejectedValue({ code: "io_error", message: "locked" });
    await renderApp({ path: "/meetings?r=rec-1", meetings });
    await user.click(await screen.findByRole("button", { name: "Löschen" }));
    const dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "Löschen" }));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2, name: "Jour fixe" })).toBeInTheDocument();
  });
});

describe("Shared meetings", () => {
  const fresh = (store: MeetingStore = createMeetingStore([])) => {
    mockServer.use(
      ...meetingSyncHandlers(
        MOCK_PLATFORM_URL,
        () => true,
        () => HttpResponse.json({}, { status: 401 }),
        store,
      ),
    );
    return store;
  };
  const transcribed = (overrides: Partial<MeetingRecording> = {}) =>
    recording({
      transcript: { status: "done", partsDone: 1, partsTotal: 1, chars: 30, edited: false },
      ...overrides,
    });

  it("lists meetings from the web and shows one read-only, with who spoke", async () => {
    const user = userEvent.setup();
    fresh(createMeetingStore([webMeeting()]));
    const result = await renderApp({ path: "/meetings" });
    const open = vi.spyOn(result.services.bridge, "openExternal").mockResolvedValue();

    const list = await screen.findByRole("list", { name: "Auf der Plattform" });
    await user.click(within(list).getByRole("button", { name: /Projektabstimmung/ }));
    expect(
      await screen.findByRole("heading", { level: 2, name: "Projektabstimmung" }),
    ).toBeInTheDocument();
    expect(await screen.findByText("Der Entwurf ist bis Freitag fertig.")).toBeInTheDocument();
    expect(screen.getByText("Ben")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 3, name: "Protokoll" })).toBeInTheDocument();
    expect(screen.getByText(/von einer KI erzeugt/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Im Browser öffnen" }));
    expect(open).toHaveBeenCalledWith(`${MOCK_PLATFORM_URL}/meetings/${webMeeting().header.id}/`);
  });

  it("shares a transcribed recording with the platform", async () => {
    const user = userEvent.setup();
    const store = fresh();
    const meetings = createFakeMeetings({
      recordings: [transcribed()],
      transcripts: { "rec-1": "Wir besprechen den Haushalt." },
    });
    await renderApp({ path: "/meetings?r=rec-1", meetings });

    const share = await screen.findByRole("switch", { name: "Mit der Plattform teilen" });
    expect(share).not.toBeChecked();
    expect(screen.getByText("Bleibt nur auf diesem PC.")).toBeInTheDocument();
    await user.click(share);

    expect(await screen.findByText(/liegen in deinem Ordner „Meetings“/)).toBeInTheDocument();
    expect([...store.values()].map((meeting) => meeting.header.title)).toEqual(["Jour fixe"]);
    // Linked to the recording, so not listed again as a meeting of the platform.
    await waitFor(() =>
      expect(screen.queryByRole("list", { name: "Auf der Plattform" })).not.toBeInTheDocument(),
    );
  });

  it("says that deleting a shared recording leaves the platform's copy", async () => {
    const user = userEvent.setup();
    fresh();
    const meetings = createFakeMeetings({
      recordings: [transcribed({ share: { shared: true, platformId: null, revision: null } })],
      transcripts: { "rec-1": "Hallo." },
    });
    await renderApp({ path: "/meetings?r=rec-1", meetings });
    expect(await screen.findByText(/liegen in deinem Ordner „Meetings“/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Löschen" }));
    expect(await screen.findByRole("alertdialog")).toHaveTextContent(
      /auf der Plattform bleibt erhalten, bis du sie dort löschst/,
    );
  });

  it("sends a correction that keeps the transcript's length", async () => {
    const user = userEvent.setup();
    const store = fresh();
    const meetings = createFakeMeetings({
      recordings: [
        recording({
          // The length of both texts, so only the content changes.
          transcript: { status: "done", partsDone: 1, partsTotal: 1, chars: 17, edited: false },
          share: { shared: true, platformId: null, revision: null },
        }),
      ],
      transcripts: { "rec-1": "Herr Meier kommt." },
    });
    await renderApp({ path: "/meetings?r=rec-1", meetings });
    const platformText = () =>
      [...store.values()].flatMap((meeting) => meeting.transcript.turns.map((turn) => turn.text));
    await waitFor(() => expect(platformText()).toEqual(["Herr Meier kommt."]));

    const text = await screen.findByRole("textbox", { name: /^Text/ });
    await waitFor(() => expect(text).toHaveValue("Herr Meier kommt."));
    await user.clear(text);
    await user.type(text, "Herr Maier kommt.");
    await user.click(screen.getByRole("button", { name: "Änderungen speichern" }));

    await waitFor(() => expect(platformText()).toEqual(["Herr Maier kommt."]));
  });

  it("announces a failed sync as an alert and still syncs the other recordings", async () => {
    const store = fresh();
    const meetings = createFakeMeetings({
      recordings: [
        transcribed({ share: { shared: true, platformId: null, revision: null } }),
        transcribed({
          id: "rec-2",
          title: "Planung",
          share: { shared: true, platformId: null, revision: null },
        }),
      ],
      transcripts: { "rec-1": "Hallo.", "rec-2": "Wir planen." },
    });
    const document = meetings.document.bind(meetings);
    vi.spyOn(meetings, "document").mockImplementation(async (id) => {
      if (id === "rec-1") throw { code: "io_error", message: "locked" };
      return document(id);
    });
    await renderApp({ path: "/meetings", meetings });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /Der Abgleich mit der Plattform hat nicht geklappt/,
    );
    await waitFor(() =>
      expect([...store.values()].map((meeting) => meeting.header.title)).toEqual(["Planung"]),
    );
  });

  it("searches the recordings on this PC and the platform's meetings", async () => {
    const user = userEvent.setup();
    fresh(createMeetingStore([webMeeting()]));
    const meetings = createFakeMeetings({
      recordings: [
        transcribed(),
        transcribed({ id: "rec-2", title: "Mensa", createdAtMs: CREATED - 86_400_000 }),
      ],
      transcripts: { "rec-1": "Wir besprechen den Haushalt.", "rec-2": "Es gibt Suppe." },
    });
    await renderApp({ path: "/meetings", meetings });
    await screen.findByRole("list", { name: "Auf der Plattform" });
    const box = screen.getByRole("searchbox", { name: "Meetings durchsuchen" });

    await user.type(box, "haushalt");
    expect(await screen.findByText("1 Treffer")).toBeInTheDocument();
    const local = screen.getByRole("list", { name: "Aufnahmen" });
    expect(within(local).getAllByRole("listitem")).toHaveLength(1);
    expect(
      within(local).getByText("Im Transkript: Wir besprechen den Haushalt."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Auf der Plattform" })).not.toBeInTheDocument();

    await user.clear(box);
    await user.type(box, "beschlüsse");
    const platform = await screen.findByRole("list", { name: "Auf der Plattform" });
    expect(
      within(platform).getByText(/^In einer Notiz: Protokoll ## Beschlüsse/),
    ).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Aufnahmen" })).not.toBeInTheDocument();

    await user.clear(box);
    await user.type(box, "nirgends");
    expect(await screen.findByText("Kein Meeting passt zu „nirgends“.")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Suche leeren" }));
    expect(await screen.findByRole("list", { name: "Aufnahmen" })).toBeInTheDocument();
    expect(
      within(screen.getByRole("list", { name: "Aufnahmen" })).getAllByRole("listitem"),
    ).toHaveLength(2);
  });

  it("says when the platform's meetings could not be loaded, and tries again", async () => {
    const user = userEvent.setup();
    fresh(createMeetingStore([webMeeting()]));
    mockServer.use(
      http.get(
        `${MOCK_PLATFORM_URL}/api/v1/meetings/`,
        () =>
          HttpResponse.json(
            { success: false, error: "server_error", detail: "Gerade nicht erreichbar." },
            { status: 500 },
          ),
        { once: true },
      ),
    );
    await renderApp({ path: "/meetings", meetings: createFakeMeetings({ recordings: [] }) });

    expect(await screen.findByRole("heading", { name: "Auf der Plattform" })).toBeVisible();
    expect(screen.getByRole("alert")).toHaveTextContent("Gerade nicht erreichbar.");

    await user.click(screen.getByRole("button", { name: "Erneut versuchen" }));
    expect(await screen.findByRole("list", { name: "Auf der Plattform" })).toBeVisible();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("still searches this PC when the platform's search fails", async () => {
    const user = userEvent.setup();
    fresh();
    mockServer.use(
      http.get(`${MOCK_PLATFORM_URL}/api/v1/meetings/`, ({ request }) =>
        new URL(request.url).searchParams.has("q")
          ? HttpResponse.json(
              { success: false, error: "server_error", detail: "" },
              { status: 500 },
            )
          : HttpResponse.json({ success: true, meetings: [] }),
      ),
    );
    const meetings = createFakeMeetings({
      recordings: [transcribed()],
      transcripts: { "rec-1": "Wir besprechen den Haushalt." },
    });
    await renderApp({ path: "/meetings", meetings });
    await user.type(
      await screen.findByRole("searchbox", { name: "Meetings durchsuchen" }),
      "haushalt",
    );
    expect(
      await screen.findByText(/Die Meetings auf der Plattform konnten nicht durchsucht werden/),
    ).toBeInTheDocument();
    expect(screen.getByText("Im Transkript: Wir besprechen den Haushalt.")).toBeInTheDocument();
  });

  it("asks which version applies when both sides changed", async () => {
    const user = userEvent.setup();
    fresh(createMeetingStore([webMeeting()]));
    const meetings = createFakeMeetings({
      recordings: [
        transcribed({
          title: "Abstimmung (PC)",
          share: { shared: true, platformId: webMeeting().header.id, revision: 1 },
        }),
      ],
      transcripts: { "rec-1": "Lass uns anfangen." },
    });
    await renderApp({ path: "/meetings?r=rec-1", meetings });

    expect(await screen.findByText(/Ein geteiltes Meeting wurde hier/)).toBeInTheDocument();
    expect(screen.getByText("Auf beiden Seiten geändert")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Fassung der Plattform übernehmen" }));
    expect(
      await screen.findByRole("heading", { level: 2, name: "Projektabstimmung" }),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Meine Fassung behalten" })).toBeNull(),
    );
  });

  it("keeps the recorder's choice as the default and passes it to the core", async () => {
    const user = userEvent.setup();
    fresh();
    const meetings = createFakeMeetings();
    const start = vi.spyOn(meetings, "start");
    const result = await renderApp({ path: "/meetings?view=new", meetings });

    const share = await screen.findByRole("switch", { name: "Mit der Plattform teilen" });
    expect(share).not.toBeChecked();
    await user.click(share);
    await user.click(screen.getByRole("button", { name: "Aufnahme starten" }));
    await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    expect(start.mock.calls[0]?.[0]).toMatchObject({ share: true });
    expect(await result.services.bridge.store.get("settings.meeting_share")).toBe(true);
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
    expect(transcriptErrorMessage(t, { errorCode: "model_not_installed" })).toMatch(/Sprachmodell/);
    expect(transcriptErrorMessage(t, { errorCode: "something_new" })).toMatch(/fehlgeschlagen/);
  });
});
