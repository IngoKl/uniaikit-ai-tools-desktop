import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createI18n } from "@/i18n";
import { desktopAgentErrorMessage } from "@/lib/errorMessage";
import { LONG_TURN_REPEATS, LONG_TURN_STEPS } from "@/mocks/handlers";
import { MOCK_PLATFORM_URL } from "@/platform/browser";
import { mockServer, renderAgentPill } from "@/test/renderApp";
import { FADE_AFTER_MS, FADE_MS, plainSummary } from "./AgentPill";

// Whole turns run here, and the full suite runs many workers at once.
vi.setConfig({ testTimeout: 20_000 });

beforeAll(() => mockServer.listen({ onUnhandledFrame: "error" }));
afterEach(() => mockServer.resetHandlers());
afterAll(() => mockServer.close());

const TURNS = `${MOCK_PLATFORM_URL}/api/v1/desktop-agent/turns/`;

/** The pill's card; its text also goes to the live region, so look inside the card. */
const card = () => screen.getByRole("region", { name: "Nibdive" });

async function startTask(user: ReturnType<typeof userEvent.setup>, task: string) {
  await user.type(await screen.findByRole("textbox", { name: "Aufgabe" }), task);
  await user.click(screen.getByRole("button", { name: "Machen" }));
}

/** The bodies of the turn requests the pill sent. */
function recordTurns() {
  const bodies: Record<string, unknown>[] = [];
  mockServer.events.on("request:start", async ({ request }) => {
    if (request.method === "POST" && request.url === TURNS) {
      bodies.push((await request.clone().json()) as Record<string, unknown>);
    }
  });
  return bodies;
}

/** A turn whose one call waits for a yes to `label`; its stream stays open. */
function renderConfirm(label: string) {
  const event = {
    type: "tool_request",
    call_id: "s-long",
    tool: "screen_act",
    grant: "screen",
    args: { actions: [{ type: "key", keys: "enter" }] },
    timeout_seconds: 120,
    confirm: "always",
    confirm_label: label,
  };
  mockServer.use(
    http.get(`${MOCK_PLATFORM_URL}/api/v1/runs/:runId/events/`, () => {
      const frame = `id: 1\nevent: tool_request\ndata: ${JSON.stringify(event)}\n\n`;
      const body = new ReadableStream({
        start: (controller) => controller.enqueue(new TextEncoder().encode(frame)),
      });
      return new HttpResponse(body, { headers: { "Content-Type": "text/event-stream" } });
    }),
  );
  return renderAgentPill();
}

describe("Nibdive pill", () => {
  it("goes from the task field through working and a confirmation to the result (Ja)", async () => {
    const user = userEvent.setup();
    const turns = recordTurns();
    const { agent } = await renderAgentPill();

    await startTask(user, "Speichere den Bericht");
    expect(await screen.findByText("Soll Nibdive das tun?")).toBeVisible();
    expect(screen.getByText("Das Dokument „Bericht.docx“ speichern.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Ja (Strg+Alt+Y)" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Nein (Strg+Alt+N)" })).toBeVisible();
    // The person is shown where the call would act, and told at once how to answer.
    expect(agent.previews.at(-1)).toMatchObject({ actions: [{ type: "key", keys: "ctrl+s" }] });
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Bestätigung nötig: Das Dokument „Bericht.docx“ speichern. Antworte mit Strg+Alt+Y für Ja oder Strg+Alt+N für Nein.",
    );

    await user.click(screen.getByRole("button", { name: "Ja (Strg+Alt+Y)" }));

    expect(await within(card()).findByText(/Ich habe „Bericht.docx“ gespeichert/)).toBeVisible();
    expect(agent.previews.at(-1)).toBeNull();
    // The outcome takes the focus and is read out with its summary.
    await waitFor(() => expect(screen.getByRole("button", { name: "Details" })).toHaveFocus());
    expect(screen.getByRole("status")).toHaveTextContent(
      "Fertig. Erledigt: Ich habe „Bericht.docx“ gespeichert.",
    );
    expect(screen.getByRole("alert")).toBeEmptyDOMElement();
    const save = agent.executed.find((call) => call.callId === "s-save");
    expect(save).toMatchObject({ tool: "screen_act", grant: "screen", confirmed: true });
    expect(agent.executed.find((call) => call.callId === "s-click")).toMatchObject({
      confirmed: false,
    });
    expect(agent.states).toEqual(expect.arrayContaining(["input", "working", "confirm", "done"]));
    expect(turns[0]).toMatchObject({
      task: "Speichere den Bericht",
      mode: "act",
      screen: { scale: expect.any(Number) },
    });

    // Details: the outcome, where the time went, the step log; Neue Aufgabe:
    // back to an empty task field.
    await user.keyboard("{Enter}");
    expect(await screen.findByText("Klickt auf „Datei“")).toBeVisible();
    expect(agent.states.at(-1)).toBe("done_details");
    const details = screen.getByRole("region", { name: "Details zur Aufgabe" });
    await waitFor(() => expect(details).toHaveFocus());
    const outcome = within(details).getByRole("region", { name: "Ergebnis" });
    expect(within(outcome).getByText(/Ich habe „Bericht.docx“ gespeichert/)).toBeVisible();
    const time = within(details).getByRole("region", { name: "Dauer" });
    const stat = (label: string) => within(time).getByText(label).closest("div")?.textContent;
    expect(stat("Gesamtdauer")).toBe("Gesamtdauer4 min 13 s");
    expect(stat("Schritte")).toBe("Schritte13, davon 3 mit dem schnellen Modell");
    expect(stat("Im Schnitt pro Schritt")).toBe("Im Schnitt pro Schritt19,5 s");
    expect(stat("Modell")).toBe("Modell16,0 s");
    expect(stat("PC")).toBe("PC2,1 s");
    expect(stat("Übertragung")).toBe("Übertragung1,4 s");
    expect(stat("Warten auf dich")).toBe("Warten auf dich12,0 s");
    const log = within(details).getByRole("region", { name: "Was Nibdive getan hat" });
    expect(
      within(log)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["Klickt auf „Datei“", "Notiz: Speichern mit Strg+S"]);
    await user.click(screen.getByRole("button", { name: "Neue Aufgabe" }));
    expect(await screen.findByRole("textbox", { name: "Aufgabe" })).toHaveValue("");
  });

  it("shows the whole question: nothing is clamped, a long one scrolls", async () => {
    const last = "Soll das Modell das tun?";
    const label = `${"Das Modell möchte Text eingeben und Enter drücken. ".repeat(20)}${last}`;
    const user = userEvent.setup();
    const { agent } = await renderConfirm(label);

    await startTask(user, "Speichere den Bericht");

    const question = await within(card()).findByText((text) => text.endsWith(last));
    expect(question).toHaveTextContent(label);
    for (let element: HTMLElement | null = question; element; element = element.parentElement) {
      expect(["", "none"]).toContain(
        getComputedStyle(element).getPropertyValue("-webkit-line-clamp"),
      );
    }
    expect(getComputedStyle(question.parentElement as HTMLElement).overflowY).toBe("auto");
    await waitFor(() => expect(agent.states.at(-1)).toBe("confirm"));
  });

  it("answers Nein: the call runs without the yes and nothing is changed", async () => {
    const user = userEvent.setup();
    const { agent } = await renderAgentPill();

    await startTask(user, "Speichere den Bericht");
    await user.click(await screen.findByRole("button", { name: "Nein (Strg+Alt+N)" }));

    expect(await within(card()).findByText(/nichts gespeichert/)).toBeVisible();
    expect(agent.executed.find((call) => call.callId === "s-save")).toMatchObject({
      confirmed: false,
    });
    expect(agent.previews.at(-1)).toBeNull();
  });

  it("answers a confirmation with the shortcuts Ctrl+Alt+Y and Ctrl+Alt+N", async () => {
    const user = userEvent.setup();
    const { agent } = await renderAgentPill();

    await startTask(user, "Speichere den Bericht");
    await screen.findByText("Soll Nibdive das tun?");
    await waitFor(() => expect(agent.states.at(-1)).toBe("confirm"));
    act(() => agent.emitConfirmKey(true));

    expect(await within(card()).findByText(/Ich habe „Bericht.docx“ gespeichert/)).toBeVisible();
    expect(agent.executed.find((call) => call.callId === "s-save")?.confirmed).toBe(true);
  });

  it("approves nothing on the confirm event alone: the answer comes from the core", async () => {
    const user = userEvent.setup();
    const { agent } = await renderAgentPill();

    await startTask(user, "Speichere den Bericht");
    await screen.findByText("Soll Nibdive das tun?");
    await waitFor(() => expect(agent.states.at(-1)).toBe("confirm"));
    // Another window emits `agent-pill:confirm-key`: the core recorded no key press.
    act(() => agent.emitConfirmSignal());
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(screen.getByText("Soll Nibdive das tun?")).toBeVisible();
    expect(agent.executed.some((call) => call.callId === "s-save")).toBe(false);
    act(() => agent.emitConfirmKey(false));
    expect(await within(card()).findByText(/nichts gespeichert/)).toBeVisible();
  });

  it("asks only before big risks when „Ohne Rückfrage“ is on", async () => {
    const user = userEvent.setup();
    const turns = recordTurns();
    await renderAgentPill();

    const noAsk = await screen.findByRole("switch", { name: "Ohne Rückfrage" });
    expect(noAsk).toHaveAccessibleDescription(/fragt nur vor großen Risiken/);
    expect(noAsk).not.toBeChecked();
    await user.click(noAsk);
    expect(noAsk).toBeChecked();

    await startTask(user, "Räum den Desktop auf");
    await waitFor(() => expect(turns).toHaveLength(1));
    expect(turns[0]).toMatchObject({ mode: "act", confirmations: "risky" });
  });

  it("sends no confirmations field unless „Ohne Rückfrage“ is on", async () => {
    const user = userEvent.setup();
    const turns = recordTurns();
    await renderAgentPill();
    await startTask(user, "Räum den Desktop auf");
    await waitFor(() => expect(turns).toHaveLength(1));
    expect(turns[0]).not.toHaveProperty("confirmations");
  });

  it("closes with its close button while a task is typed", async () => {
    const user = userEvent.setup();
    const { agent } = await renderAgentPill();
    await user.click(await screen.findByRole("button", { name: "Nibdive schließen (Esc)" }));
    expect(agent.hides.count).toBe(1);
  });

  describe("voice", () => {
    it("listens as it opens and starts the spoken task, recognized on the PC", async () => {
      const turns = recordTurns();
      const { agent } = await renderAgentPill({
        agent: { listen: (auto) => ({ kind: "text", text: auto ? "Öffne den Explorer" : "" }) },
      });
      await screen.findByRole("textbox", { name: "Aufgabe" });

      act(() => agent.emitShown());

      await waitFor(() => expect(turns).toHaveLength(1));
      expect(agent.listens).toEqual([true]);
      expect(turns[0]).toMatchObject({ task: "Öffne den Explorer", mode: "act" });
    });

    it("a spoken task keeps „Ohne Rückfrage“", async () => {
      const user = userEvent.setup();
      const turns = recordTurns();
      const { agent } = await renderAgentPill({
        agent: { listen: (auto) => ({ kind: "text", text: auto ? "" : "Öffne den Explorer" }) },
      });
      await user.click(await screen.findByRole("switch", { name: "Ohne Rückfrage" }));
      await user.click(screen.getByRole("button", { name: "Aufgabe sprechen" }));

      await waitFor(() => expect(turns).toHaveLength(1));
      expect(agent.listens).toEqual([false]);
      expect(turns[0]).toMatchObject({ task: "Öffne den Explorer", confirmations: "risky" });
    });

    it("shows that it listens; Esc cancels the listening, not the pill", async () => {
      let answer: (heard: { kind: "canceled" }) => void = () => {};
      const { agent } = await renderAgentPill({
        agent: { listen: () => new Promise((resolve) => (answer = resolve)) },
      });
      await screen.findByRole("textbox", { name: "Aufgabe" });
      act(() => agent.emitShown());
      // The row appears once the microphone is open (its first meter value).
      act(() => agent.emitVoiceLevel(0.7));
      expect(await within(card()).findByText("Ich höre zu …")).toBeVisible();
      expect(screen.getByRole("progressbar", { name: "Lautstärke des Mikrofons" })).toBeVisible();
      expect(screen.getByRole("status")).toHaveTextContent("Nibdive hört zu.");
      expect(
        await within(card()).findByText(
          "Mikrofon: Mikrofon (Realtek Audio). Ändern unter Einstellungen → Diktieren.",
        ),
      ).toBeVisible();

      fireEvent.keyDown(screen.getByRole("textbox", { name: "Aufgabe" }), { key: "Escape" });
      expect(agent.listenCancels.count).toBe(1);
      expect(agent.hides.count).toBe(0);
      act(() => answer({ kind: "canceled" }));
      await waitFor(() => expect(within(card()).queryByText("Ich höre zu …")).toBeNull());
    });

    it("the Abbrechen button ends the listening; without a chosen microphone it names the default", async () => {
      const user = userEvent.setup();
      const { agent } = await renderAgentPill({
        agent: { listen: () => new Promise(() => {}), microphone: null },
      });
      await user.click(await screen.findByRole("button", { name: "Aufgabe sprechen" }));
      expect(
        await within(card()).findByText(/Mikrofon: das Standardmikrofon von Windows/),
      ).toBeVisible();
      await user.click(screen.getByRole("button", { name: "Abbrechen" }));
      expect(agent.listenCancels.count).toBe(1);
      expect(agent.hides.count).toBe(0);
    });

    it("says which microphone heard nothing", async () => {
      const user = userEvent.setup();
      await renderAgentPill({ agent: { listen: () => ({ kind: "nothing" }) } });
      await user.click(await screen.findByRole("button", { name: "Aufgabe sprechen" }));
      expect(
        await within(card()).findByText(
          /Ich habe nichts verstanden.*Mikrofon: Mikrofon \(Realtek Audio\)/,
        ),
      ).toBeVisible();
    });

    it("typing takes over from speaking", async () => {
      const user = userEvent.setup();
      const { agent } = await renderAgentPill({
        agent: { listen: () => new Promise(() => {}) },
      });
      const field = await screen.findByRole("textbox", { name: "Aufgabe" });
      act(() => agent.emitShown());
      await user.type(field, "D");
      expect(agent.listenCancels.count).toBeGreaterThan(0);
    });

    it("says how to get voice input when no model is installed, only when asked", async () => {
      const user = userEvent.setup();
      const { agent } = await renderAgentPill({
        agent: { listen: () => ({ kind: "unavailable" }) },
      });
      await screen.findByRole("textbox", { name: "Aufgabe" });
      act(() => agent.emitShown());
      await waitFor(() => expect(agent.listens).toEqual([true]));
      expect(within(card()).queryByText(/lade in Einstellungen/)).toBeNull();

      await user.click(screen.getByRole("button", { name: "Aufgabe sprechen" }));
      expect(await within(card()).findByText(/lade in Einstellungen → Diktieren/)).toBeVisible();
      expect(agent.listens).toEqual([true, false]);
    });
  });

  it("sends mode show from „Zeigen“ and shows the agent's words as plain text", async () => {
    const user = userEvent.setup();
    const turns = recordTurns();
    const { agent } = await renderAgentPill({ agent: { executeMs: 1000 } });

    const field = await screen.findByRole("textbox", { name: "Aufgabe" });
    const showButton = screen.getByRole("button", { name: "Zeigen" });
    expect(showButton).toBeDisabled();
    await user.type(field, "Zeig mir die Seitenränder");
    await user.click(showButton);
    await waitFor(() => expect(turns[0]).toMatchObject({ mode: "show" }));

    act(() => agent.say("**fett** <b>fett</b> [Link](https://example.org)"));
    const bubble = await screen.findByText("**fett** <b>fett</b> [Link](https://example.org)");
    expect(bubble.querySelector("b, a, strong")).toBeNull();
    // Only the newest line is read out, not everything said so far.
    expect(screen.getByRole("status")).toHaveTextContent(
      "Nibdive sagt: **fett** <b>fett</b> [Link](https://example.org)",
    );
    act(() => agent.say("Zweiter Satz"));
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(/^Nibdive sagt: Zweiter Satz$/),
    );
    // The count of steps has no upper bound in it.
    expect(await within(card()).findByText("Schritt 1", {}, { timeout: 3000 })).toBeVisible();
    expect(
      await within(card()).findByText(/gezeigt, wo du die Seitenränder/, {}, { timeout: 5000 }),
    ).toBeVisible();
    expect(agent.executed.some((call) => call.callId === "s-click")).toBe(false);
  });

  it("stops: Stopp ends the batch in the core and cancels the run", async () => {
    const user = userEvent.setup();
    const canceled: string[] = [];
    mockServer.events.on("request:start", ({ request }) => {
      if (request.method === "POST" && request.url.endsWith("/cancel/")) canceled.push(request.url);
    });
    const { agent } = await renderAgentPill({ agent: { executeMs: 60_000 } });

    await startTask(user, "Mach etwas Langes");
    const stop = await screen.findByRole("button", { name: "Stopp" });
    expect(stop).toHaveAccessibleDescription("Zweimal Esc stoppt ebenfalls.");
    expect(screen.getByRole("status")).toHaveTextContent(
      "Nibdive arbeitet. Zum Stoppen zweimal Esc drücken.",
    );
    await user.click(stop);

    expect(await within(card()).findByText("Du hast Nibdive gestoppt.")).toBeVisible();
    expect(agent.stops.count).toBe(1);
    await waitFor(() => expect(canceled).toHaveLength(1));
  });

  it("says that Stopp did not reach the platform, and stops when it is pressed again", async () => {
    const user = userEvent.setup();
    let stops = 0;
    mockServer.use(
      http.post(`${MOCK_PLATFORM_URL}/api/v1/runs/:runId/cancel/`, () => {
        stops += 1;
        return stops > 1
          ? undefined
          : HttpResponse.json(
              { success: false, error: "server_error", detail: "" },
              { status: 503 },
            );
      }),
    );
    await renderAgentPill({ agent: { executeMs: 60_000 } });

    await startTask(user, "Mach etwas Langes");
    await user.click(await screen.findByRole("button", { name: "Stopp" }));
    expect(await within(card()).findByText("Stoppen hat nicht geklappt.")).toBeVisible();
    expect(screen.getByRole("alert")).toHaveTextContent("Stoppen hat nicht geklappt.");

    await user.click(screen.getByRole("button", { name: "Stopp" }));
    expect(await within(card()).findByText("Du hast Nibdive gestoppt.")).toBeVisible();
    expect(screen.getByRole("alert")).toBeEmptyDOMElement();
  });

  it("stops the turn when the pill goes away: nothing else answers its calls", async () => {
    const user = userEvent.setup();
    const canceled: string[] = [];
    mockServer.events.on("request:start", ({ request }) => {
      if (request.method === "POST" && request.url.endsWith("/cancel/")) canceled.push(request.url);
    });
    const { unmount } = await renderAgentPill({ agent: { executeMs: 60_000 } });

    await startTask(user, "Mach etwas Langes");
    await screen.findByRole("button", { name: "Stopp" });
    unmount();

    await waitFor(() => expect(canceled).toHaveLength(1));
  });

  it("stops from a question: Stopp ends the task, not only this step", async () => {
    const user = userEvent.setup();
    const canceled: string[] = [];
    mockServer.events.on("request:start", ({ request }) => {
      if (request.method === "POST" && request.url.endsWith("/cancel/")) canceled.push(request.url);
    });
    const { agent } = await renderAgentPill();

    await startTask(user, "Speichere den Bericht");
    await screen.findByText("Soll Nibdive das tun?");
    const stop = screen.getByRole("button", { name: "Stopp" });
    expect(stop).toHaveAccessibleDescription("Zweimal Esc stoppt ebenfalls.");
    await user.click(stop);

    expect(await within(card()).findByText("Du hast Nibdive gestoppt.")).toBeVisible();
    expect(agent.stops.count).toBe(1);
    await waitFor(() => expect(canceled).toHaveLength(1));
    expect(agent.executed.find((call) => call.callId === "s-save")?.confirmed).toBe(false);
  });

  it.each([
    ["while the model thinks or Nibdive acts", "Stopp"],
    ["while a question is open", "Ja (Strg+Alt+Y)"],
  ])("ends the turn on Esc twice %s", async (_, shown) => {
    const user = userEvent.setup();
    const canceled: string[] = [];
    mockServer.events.on("request:start", ({ request }) => {
      if (request.method === "POST" && request.url.endsWith("/cancel/")) canceled.push(request.url);
    });
    const { agent } = await renderAgentPill({
      agent: shown === "Stopp" ? { executeMs: 60_000 } : {},
    });

    await startTask(user, "Speichere den Bericht");
    await screen.findByRole("button", { name: shown });
    act(() => agent.emitStopKey());

    expect(await within(card()).findByText("Du hast Nibdive gestoppt.")).toBeVisible();
    await waitFor(() => expect(canceled).toHaveLength(1));
  });

  it.each([
    ["computer_use_unavailable", 409, "ist gerade nicht verfügbar"],
    ["turn_in_progress", 409, "arbeitet schon an einer anderen Aufgabe"],
    ["computer_use_disabled", 403, "nicht freigeschaltet"],
  ])("words %s from the code when the server sent no detail", async (code, status, text) => {
    const user = userEvent.setup();
    mockServer.use(
      http.post(TURNS, () =>
        HttpResponse.json({ success: false, error: code, detail: "" }, { status }),
      ),
    );
    await renderAgentPill();

    await startTask(user, "Aufgabe");

    expect(await within(card()).findByText(new RegExp(text))).toBeVisible();
  });

  it("shows the server's own words first", async () => {
    const user = userEvent.setup();
    mockServer.use(
      http.post(TURNS, () =>
        HttpResponse.json(
          {
            success: false,
            error: "computer_use_disabled",
            detail: "Das hat deine Hochschule aus.",
          },
          { status: 403 },
        ),
      ),
    );
    await renderAgentPill();

    await startTask(user, "Aufgabe");

    expect(await within(card()).findByText("Das hat deine Hochschule aus.")).toBeVisible();
  });

  it("shows the first-use notice once, with the instance, and remembers it", async () => {
    const user = userEvent.setup();
    const { agent, services } = await renderAgentPill({ noticeSeen: false });

    expect(
      await screen.findByText(/Nibdive wird von einem Sprachmodell gesteuert/),
    ).toHaveTextContent(
      "die Bilder gehen an das von deiner Einrichtung freigegebene Sprachmodell über platform.mock",
    );
    await waitFor(() => expect(agent.states).toContain("notice"));
    await user.click(screen.getByRole("button", { name: "Verstanden" }));

    await waitFor(() =>
      expect(
        screen.queryByText(/Nibdive wird von einem Sprachmodell gesteuert/),
      ).not.toBeInTheDocument(),
    );
    expect(await services.bridge.store.get("ui.desktop_agent_notice_seen")).toBe(true);
    expect(agent.states.at(-1)).toBe("input");
  });

  it("names the approved model in the first-use notice when the platform sends it", async () => {
    mockServer.use(
      http.get(`${MOCK_PLATFORM_URL}/api/v1/me/`, () => {
        return HttpResponse.json({
          success: true,
          user: {
            id: "u1",
            display_name: "Ingo",
            email: null,
            locale: "de",
            credits: { balance: "1.00" },
          },
          device: null,
          computer_use_model: { name: "Claude Sonnet", provider: "Anthropic" },
        });
      }),
    );
    await renderAgentPill({ noticeSeen: false });

    expect(
      await screen.findByText(/Nibdive wird von einem Sprachmodell gesteuert/),
    ).toHaveTextContent("freigegebene Sprachmodell Claude Sonnet von Anthropic über platform.mock");
  });

  it("describes both start buttons to screen readers, not only in a tooltip", async () => {
    await renderAgentPill();

    expect(await screen.findByRole("button", { name: "Machen" })).toHaveAccessibleDescription(
      "Startet die Aufgabe: Nibdive klickt und tippt für dich.",
    );
    expect(screen.getByRole("button", { name: "Zeigen" })).toHaveAccessibleDescription(
      "Startet die Aufgabe: Nibdive zeigt dir auf dem Bildschirm, wo es langgeht; du klickst selbst.",
    );
  });

  it("keeps a long turn's step log whole and scrollable by keyboard", async () => {
    const user = userEvent.setup();
    await renderAgentPill();

    await startTask(user, "Baue einen Foliensatz in PowerPoint");
    await user.click(await screen.findByRole("button", { name: "Details" }));

    const details = await screen.findByRole("region", { name: "Details zur Aufgabe" });
    expect(details).toHaveAttribute("tabindex", "0");
    const log = within(details).getByRole("region", { name: "Was Nibdive getan hat" });
    // The slides added in a row are one line with their count.
    const items = within(log).getAllByRole("listitem");
    expect(items).toHaveLength(LONG_TURN_STEPS + 1);
    expect(items[0]).toHaveTextContent(`Klickt auf „Neue Folie“ (${LONG_TURN_REPEATS}×)`);
    expect(within(log).getByText(`Folie bearbeiten, Schritt ${LONG_TURN_STEPS}`)).toBeVisible();
  });

  describe("the outcome's fade", () => {
    afterEach(() => vi.useRealTimers());

    /** Runs a turn to its end, then lets the pill lose the focus (the person went back to work). */
    async function finishedTurn(task: string) {
      const user = userEvent.setup();
      const rendered = await renderAgentPill();
      await startTask(user, task);
      await screen.findByRole("button", { name: "Neue Aufgabe" });
      await waitFor(() => expect(screen.getByRole("button", { name: "Details" })).toHaveFocus());
      vi.useFakeTimers();
      act(() => (document.activeElement as HTMLElement).blur());
      return rendered;
    }

    it("hides a successful outcome after a while once the pill lost the focus", async () => {
      const { agent } = await finishedTurn("Baue einen Foliensatz in PowerPoint");

      act(() => vi.advanceTimersByTime(FADE_AFTER_MS + FADE_MS + 10));

      expect(agent.hides.count).toBe(1);
    });

    it("waits while the pill has the focus", async () => {
      const { agent } = await finishedTurn("Baue einen Foliensatz in PowerPoint");

      act(() => screen.getByRole("button", { name: "Neue Aufgabe" }).focus());
      act(() => vi.advanceTimersByTime(3 * FADE_AFTER_MS));
      expect(agent.hides.count).toBe(0);

      act(() => (document.activeElement as HTMLElement).blur());
      act(() => vi.advanceTimersByTime(FADE_AFTER_MS + FADE_MS + 10));
      expect(agent.hides.count).toBe(1);
    });

    it("waits while the pointer is over the pill", async () => {
      const { agent } = await finishedTurn("Baue einen Foliensatz in PowerPoint");

      fireEvent.pointerEnter(card());
      act(() => vi.advanceTimersByTime(3 * FADE_AFTER_MS));
      expect(agent.hides.count).toBe(0);

      fireEvent.pointerLeave(card());
      act(() => vi.advanceTimersByTime(FADE_AFTER_MS + FADE_MS + 10));
      expect(agent.hides.count).toBe(1);
    });

    it("never hides a failed turn on its own", async () => {
      mockServer.use(
        http.post(TURNS, () =>
          HttpResponse.json(
            { success: false, error: "turn_in_progress", detail: "" },
            { status: 409 },
          ),
        ),
      );
      const { agent } = await finishedTurn("Aufgabe");

      act(() => vi.advanceTimersByTime(10 * FADE_AFTER_MS));

      expect(agent.hides.count).toBe(0);
      expect(within(card()).getByText(/arbeitet schon an einer anderen Aufgabe/)).toBeVisible();
    });
  });

  it("puts a failure's words on their own row and its three buttons side by side below", async () => {
    mockServer.use(
      http.post(TURNS, () =>
        HttpResponse.json(
          { success: false, error: "turn_in_progress", detail: "" },
          { status: 409 },
        ),
      ),
    );
    const user = userEvent.setup();
    await renderAgentPill();
    await startTask(user, "Aufgabe");

    const words = await within(card()).findByText(/arbeitet schon an einer anderen Aufgabe/);
    const details = within(card()).getByRole("button", { name: "Details" });
    const row = details.parentElement as HTMLElement;
    // One row holds every button and none of the words.
    for (const name of ["Details", "Schließen", "Neue Aufgabe"]) {
      expect(within(row).getByRole("button", { name })).toBeVisible();
    }
    expect(row).not.toContainElement(words);
  });

  it("tells the core how tall its content is, so nothing is cut off", async () => {
    const observed: (() => void)[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          observed.push(callback);
        }
        observe() {}
        disconnect() {}
      },
    );
    const height = vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(210);
    try {
      const { agent } = await renderAgentPill();
      await screen.findByRole("textbox", { name: "Aufgabe" });
      // The content (210 px) plus the pill's frame around it.
      await waitFor(() => expect(agent.heights.at(-1)).toBe(230));
      expect(observed.length).toBeGreaterThan(0);
    } finally {
      height.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("goes on after a call answered app_changed: that is no failure of the turn", async () => {
    const user = userEvent.setup();
    const { agent } = await renderAgentPill({
      agent: {
        outcome: (request) =>
          request.callId === "s-click" ? { ok: false, code: "app_changed" } : { ok: true },
      },
    });

    await startTask(user, "Speichere den Bericht");

    // The platform takes a fresh look and the turn reaches its confirmation.
    expect(await screen.findByText("Soll Nibdive das tun?")).toBeVisible();
    expect(agent.executed.some((call) => call.callId === "s-click")).toBe(true);
    expect(screen.queryByText(/Programm im Vordergrund/)).not.toBeInTheDocument();
  });

  it("closes with Esc in the task field", async () => {
    const user = userEvent.setup();
    const { agent } = await renderAgentPill();

    await user.type(await screen.findByRole("textbox", { name: "Aufgabe" }), "{Escape}");

    expect(agent.hides.count).toBe(1);
  });

  it("leaves a signed-out person a pointer to the main window", async () => {
    await renderAgentPill({ signedIn: false });

    expect(await screen.findByText(/Melde dich im Hauptfenster/)).toBeVisible();
  });

  it("asks again when shown after the platform's settings did not load", async () => {
    mockServer.use(
      http.get(`${MOCK_PLATFORM_URL}/api/v1/client/config/`, () => HttpResponse.error(), {
        once: true,
      }),
    );
    const { agent } = await renderAgentPill();
    expect(await screen.findByText(/Keine Verbindung zu UniAiKit/)).toBeVisible();

    act(() => agent.emitShown());

    expect(await screen.findByRole("textbox", { name: "Aufgabe" })).toBeVisible();
  });
});

describe("desktopAgentErrorMessage", () => {
  it("has a sentence for every code of a turn, and the generic one for an unknown code", async () => {
    const i18n = await createI18n("de");
    const t = i18n.t.bind(i18n);
    const codes = [
      "user_took_over",
      "stopped",
      "canceled",
      "sensitive_window",
      "capture_failed",
      "elevated_window",
      "app_changed",
      "device_unanswered",
      "device_error",
      "no_response",
      "no_progress",
      "step_limit",
      "time_limit",
      "mode_violation",
      "computer_use_disabled",
      "computer_use_unavailable",
      "turn_in_progress",
    ];
    for (const code of codes) {
      const text = desktopAgentErrorMessage(t, { code, message: "" });
      expect(text, code).not.toBe(t("errors.generic"));
      expect(text, code).not.toContain("desktopAgent.");
    }
    expect(desktopAgentErrorMessage(t, { code: "other_thing", message: "" })).toBe(
      t("errors.generic"),
    );
    expect(desktopAgentErrorMessage(t, { code: "no_progress", message: "Vom Server." })).toBe(
      "Vom Server.",
    );
    // Stopp, Esc Esc and a canceled run read alike.
    expect(desktopAgentErrorMessage(t, { code: "canceled", message: "" })).toBe(
      desktopAgentErrorMessage(t, { code: "stopped", message: "" }),
    );
  });
});

describe("plainSummary", () => {
  it("reads Markdown without its markup, on one line and short", () => {
    expect(plainSummary("**Fertig:** [Bericht](https://example.org)\n\n- `a.docx`")).toBe(
      "Fertig: Bericht - a.docx",
    );
    expect(plainSummary("x".repeat(400))).toHaveLength(300);
  });
});
