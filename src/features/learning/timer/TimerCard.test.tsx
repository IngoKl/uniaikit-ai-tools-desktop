import { FluentProvider, webLightTheme } from "@fluentui/react-components";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { i18n } from "i18next";
import { I18nextProvider } from "react-i18next";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createI18n } from "@/i18n";
import type { TimerBridge } from "@/platform/bridge";
import { createFakeTimer } from "@/platform/fakeTimer";
import { TimerCard } from "./TimerCard";
import type { SessionLogEntry } from "./timerTurn";
import { useLearningTimer } from "./useLearningTimer";

const MIN = 60_000;
const T0 = Date.UTC(2026, 11, 13, 9, 0);

let i18nInstance: i18n;
let now = T0;

/** The fake timer's ticks, run by hand: `waitFor` needs real timers. */
let pending: { at: number; run: () => void } | null = null;
function schedule(run: () => void, ms: number) {
  const entry = { at: now + ms, run };
  pending = entry;
  return () => {
    if (pending === entry) pending = null;
  };
}

function fakeTimer() {
  return createFakeTimer({ now: () => now, schedule });
}

function Card({
  bridge,
  onLog,
}: {
  bridge: TimerBridge;
  onLog: (entry: SessionLogEntry) => Promise<void>;
}) {
  const controls = useLearningTimer(bridge);
  return <TimerCard controls={controls} minuteChoices={[15, 25, 45]} onLog={onLog} />;
}

function renderCard(bridge: TimerBridge = fakeTimer()) {
  const onLog = vi.fn<(entry: SessionLogEntry) => Promise<void>>().mockResolvedValue();
  const user = userEvent.setup({ delay: null });
  render(
    <I18nextProvider i18n={i18nInstance}>
      <FluentProvider theme={webLightTheme}>
        <Card bridge={bridge} onLog={onLog} />
      </FluentProvider>
    </I18nextProvider>,
  );
  return { bridge, onLog, user };
}

/** Moves the clock and runs the ticks that are due. */
function advance(ms: number) {
  act(() => {
    now += ms;
    while (pending !== null && pending.at <= now) {
      const due = pending;
      pending = null;
      due.run();
    }
  });
}

const status = () => screen.getByRole("status");

describe("TimerCard", () => {
  beforeAll(async () => {
    i18nInstance = await createI18n("de");
  });
  beforeEach(() => {
    now = T0;
    pending = null;
  });

  it("starts with the chosen minutes and says so once", async () => {
    const { user } = renderCard();
    expect(screen.getByRole("radio", { name: "25 Min." })).toBeChecked();
    await user.click(screen.getByRole("radio", { name: "45 Min." }));
    await user.type(screen.getByRole("textbox", { name: "Wofür?" }), "Kapitel 3");
    await user.click(screen.getByRole("button", { name: "Lerneinheit starten" }));

    expect(await screen.findByRole("timer", { name: "Noch 45:00" })).toHaveTextContent("45:00");
    expect(screen.getByText("Kapitel 3")).toBeInTheDocument();
    expect(status()).toHaveTextContent("Lerneinheit gestartet: 45 Minuten.");

    // Ticks move the clock but not the live region.
    advance(MIN + 1000);
    expect(screen.getByRole("timer")).toHaveTextContent("43:59");
    expect(status()).toHaveTextContent("Lerneinheit gestartet: 45 Minuten.");
  });

  it("pauses and resumes", async () => {
    const { user } = renderCard();
    await user.click(screen.getByRole("button", { name: "Lerneinheit starten" }));
    advance(2 * MIN);
    await user.click(screen.getByRole("button", { name: "Pausieren" }));
    expect(status()).toHaveTextContent("Lerneinheit pausiert.");
    expect(screen.getByText(/Pausiert/)).toBeInTheDocument();
    advance(10 * MIN);
    expect(screen.getByRole("timer")).toHaveTextContent("23:00");
    await user.click(screen.getByRole("button", { name: "Fortsetzen" }));
    expect(status()).toHaveTextContent("Lerneinheit läuft weiter.");
    expect(screen.getByRole("progressbar", { name: "Fortschritt der Lerneinheit" })).toBeVisible();
  });

  it("says five minutes left, then the end, and logs the key points", async () => {
    const { user, onLog } = renderCard();
    await user.click(screen.getByRole("radio", { name: "15 Min." }));
    await user.click(screen.getByRole("button", { name: "Lerneinheit starten" }));
    advance(10 * MIN);
    expect(status()).toHaveTextContent("Noch 5 Minuten.");
    advance(5 * MIN);

    expect(await screen.findByRole("heading", { name: "Lerneinheit vorbei" })).toBeInTheDocument();
    expect(status()).toHaveTextContent("Lerneinheit vorbei.");
    expect(screen.getByText("Du hast 15 Minuten gelernt. Was hast Du geschafft?")).toBeVisible();

    await user.type(screen.getByRole("textbox", { name: "Kernpunkte" }), "Kettenregel");
    await user.click(screen.getByRole("checkbox", { name: "Auch ins Lerntagebuch schreiben" }));
    await user.click(screen.getByRole("button", { name: "Lerneinheit abschließen" }));

    expect(onLog).toHaveBeenCalledWith({
      minutes: 15,
      label: "",
      note: "Kettenregel",
      started_at: new Date(T0).toISOString(),
      journal: true,
    });
    expect(await screen.findByRole("button", { name: "Lerneinheit starten" })).toBeVisible();
  });

  it("keeps the wrap-up open when logging fails", async () => {
    const { user, onLog } = renderCard();
    onLog.mockRejectedValueOnce(new Error("offline"));
    await user.click(screen.getByRole("button", { name: "Lerneinheit starten" }));
    advance(3 * MIN);
    await user.click(screen.getByRole("button", { name: "Beenden" }));
    expect(
      await screen.findByText("Du hast 3 Minuten gelernt. Was hast Du geschafft?"),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Lerneinheit abschließen" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Die Lerneinheit konnte nicht gespeichert werden.",
    );
    await user.click(screen.getByRole("button", { name: "Verwerfen" }));
    expect(await screen.findByRole("button", { name: "Lerneinheit starten" })).toBeVisible();
  });

  it("follows changes made elsewhere (tray, page moves)", async () => {
    const bridge = fakeTimer();
    renderCard(bridge);
    await act(() => bridge.start({ label: "Vom Tray", minutes: 25 }));
    expect(await screen.findByRole("timer")).toHaveTextContent("25:00");
    await act(() => bridge.pause());
    await waitFor(() => expect(status()).toHaveTextContent("Lerneinheit pausiert."));
  });

  it("shows a timer that is already running without announcing it", async () => {
    const bridge = fakeTimer();
    await bridge.start({ label: "", minutes: 25 });
    now += 5 * MIN;
    renderCard(bridge);
    expect(await screen.findByRole("timer")).toHaveTextContent("20:00");
    expect(status()).toBeEmptyDOMElement();
  });
});
