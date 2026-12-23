import { FluentProvider, webLightTheme } from "@fluentui/react-components";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createI18n } from "@/i18n";
import {
  type NibPetBridge,
  type NibPetBubble,
  type NibPetStatus,
  QUIET_STATUS,
} from "@/platform/nibPet";
import { IDLE_POLL_MS, TIRED_AFTER_SECONDS } from "./mood";
import { BUBBLE_MS, NibPet, WALK_EVERY_MS } from "./NibPet";

type FakeBridge = NibPetBridge & {
  idle: number;
  emit: (change: Partial<NibPetStatus>) => void;
  /** The core says something (or, with `null`, takes it back). */
  say: (bubble: Partial<NibPetBubble> | null) => void;
  open: ReturnType<typeof vi.fn<NibPetBridge["open"]>>;
  step: ReturnType<typeof vi.fn<NibPetBridge["step"]>>;
  expand: ReturnType<typeof vi.fn<NibPetBridge["expand"]>>;
  dismissBubble: ReturnType<typeof vi.fn<NibPetBridge["dismissBubble"]>>;
  actOnBubble: ReturnType<typeof vi.fn<NibPetBridge["actOnBubble"]>>;
  timerStart: ReturnType<typeof vi.fn<NibPetBridge["timerStart"]>>;
};

function fakeBridge(first: Partial<NibPetStatus> = {}): FakeBridge {
  let current: NibPetStatus = { ...QUIET_STATUS, ...first };
  const listeners = new Set<(status: NibPetStatus) => void>();
  let said: NibPetBubble | null = null;
  let ids = 0;
  const bubbleListeners = new Set<(signal: { id: number; kind: string } | null) => void>();
  const bridge: FakeBridge = {
    idle: 0,
    idleSeconds: vi.fn(() => Promise.resolve(bridge.idle)),
    status: vi.fn(() => Promise.resolve(current)),
    onStatus: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    open: vi.fn<NibPetBridge["open"]>(() => Promise.resolve()),
    step: vi.fn<NibPetBridge["step"]>(() => Promise.resolve(true)),
    hide: vi.fn(() => Promise.resolve()),
    startDragging: vi.fn(() => Promise.resolve()),
    bubble: vi.fn(() => Promise.resolve(said)),
    onBubble: (listener) => {
      bubbleListeners.add(listener);
      return () => bubbleListeners.delete(listener);
    },
    dismissBubble: vi.fn<NibPetBridge["dismissBubble"]>(() => Promise.resolve()),
    actOnBubble: vi.fn<NibPetBridge["actOnBubble"]>(() => Promise.resolve()),
    expand: vi.fn<NibPetBridge["expand"]>(() => Promise.resolve(0)),
    timerStart: vi.fn<NibPetBridge["timerStart"]>(() => Promise.resolve()),
    timerPause: vi.fn(() => Promise.resolve()),
    timerResume: vi.fn(() => Promise.resolve()),
    timerStop: vi.fn(() => Promise.resolve()),
    emit: (change) => {
      current = { ...current, ...change };
      for (const listener of listeners) listener(current);
    },
    say: (bubble) => {
      if (bubble === null) {
        said = null;
      } else {
        ids += 1;
        said = {
          id: ids,
          kind: "timer_done",
          text: null,
          minutes: null,
          action: false,
          sticky: false,
          ...bubble,
        };
      }
      const signal = said === null ? null : { id: said.id, kind: said.kind };
      for (const listener of bubbleListeners) listener(signal);
    },
  };
  return bridge;
}

async function show(bridge: NibPetBridge) {
  const i18n = await createI18n("de");
  render(
    <I18nextProvider i18n={i18n}>
      <FluentProvider theme={webLightTheme}>
        <NibPet bridge={bridge} />
      </FluentProvider>
    </I18nextProvider>,
  );
  await waitFor(() => expect(bridge.status).toHaveBeenCalled());
  await act(() => Promise.resolve());
}

const pet = () => screen.getByRole("button", { name: "Nib-Menü" });
const sprite = () => pet().querySelector("img");
const mood = () => sprite()?.getAttribute("data-mood");
const bubble = () => screen.getByRole("status");

afterEach(() => vi.useRealTimers());

describe("Nib on the desktop", () => {
  it("is excited while someone is there and tired after a long quiet", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const bridge = fakeBridge({ wander: false });
    await show(bridge);
    await waitFor(() => expect(mood()).toBe("excited"));

    bridge.idle = TIRED_AFTER_SECONDS;
    await act(() => vi.advanceTimersByTimeAsync(IDLE_POLL_MS));
    expect(mood()).toBe("tired");
  });

  it("opens its menu on a click, and the window grows for it", async () => {
    const bridge = fakeBridge();
    await show(bridge);
    fireEvent.pointerDown(pet(), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.click(pet());
    expect(await screen.findByRole("menu", { name: "Nib-Menü" })).toBeInTheDocument();
    expect(pet()).toHaveAttribute("aria-expanded", "true");
    await waitFor(() => expect(bridge.expand).toHaveBeenLastCalledWith(true));
    expect(bridge.startDragging).not.toHaveBeenCalled();
  });

  it("moves the window when dragged, without opening the menu", async () => {
    const bridge = fakeBridge();
    await show(bridge);
    fireEvent.pointerDown(pet(), { button: 0, clientX: 10, clientY: 10, buttons: 1 });
    fireEvent.pointerMove(pet(), { clientX: 30, clientY: 12, buttons: 1 });
    fireEvent.click(pet());
    expect(bridge.startDragging).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("opens the chat on a double click or from its menu by keyboard, and hides on request", async () => {
    const user = userEvent.setup();
    const bridge = fakeBridge();
    await show(bridge);

    await user.dblClick(pet());
    expect(bridge.open).toHaveBeenLastCalledWith("chat");
    pet().focus();
    await user.keyboard("{Enter}");
    const chat = await screen.findByRole("menuitem", { name: "Mit Nib chatten" });
    // Fluent moves the focus into the menu after layout, which jsdom has not.
    chat.focus();
    await user.keyboard("{Enter}");
    expect(bridge.open).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("menu")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Nib ausblenden" }));
    expect(bridge.hide).toHaveBeenCalledTimes(1);
  });

  it("takes the keyboard when its window is focused from the tray", async () => {
    const user = userEvent.setup();
    const bridge = fakeBridge();
    await show(bridge);
    act(() => bridge.say({ kind: "timer_done", sticky: true }));
    await screen.findByRole("button", { name: "Sprechblase schließen" });

    fireEvent.focus(window);
    expect(pet()).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(bridge.dismissBubble).toHaveBeenCalledTimes(1);

    // A window that comes back keeps the person's place.
    act(() => bridge.say({ kind: "timer_done", sticky: true }));
    const close = await screen.findByRole("button", { name: "Sprechblase schließen" });
    act(() => close.focus());
    fireEvent.focus(window);
    expect(close).toHaveFocus();
  });

  it("sets the timer from its menu: a preset or a custom length", async () => {
    const user = userEvent.setup();
    const bridge = fakeBridge();
    await show(bridge);

    await user.click(pet());
    expect(screen.getByRole("group", { name: "Timer stellen" })).toBeInTheDocument();
    await user.click(screen.getByRole("menuitem", { name: "25 Minuten" }));
    expect(bridge.timerStart).toHaveBeenLastCalledWith(25);
    expect(screen.queryByRole("menu")).toBeNull();

    await user.click(pet());
    await user.click(screen.getByRole("menuitem", { name: "Eigene Dauer …" }));
    const minutes = screen.getByRole("spinbutton", { name: "Minuten (1–240)" });
    expect(minutes).toHaveFocus();
    await user.clear(minutes);
    await user.type(minutes, "241");
    await user.click(screen.getByRole("button", { name: "Timer starten" }));
    expect(screen.getByText("Gib eine ganze Zahl von 1 bis 240 ein.")).toBeInTheDocument();
    expect(bridge.timerStart).toHaveBeenCalledTimes(1);

    await user.clear(minutes);
    await user.type(minutes, "45{Enter}");
    expect(bridge.timerStart).toHaveBeenLastCalledWith(45);
    expect(screen.queryByRole("spinbutton")).toBeNull();
    expect(pet()).toHaveFocus();

    await user.click(pet());
    await user.click(screen.getByRole("menuitem", { name: "Eigene Dauer …" }));
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("spinbutton")).toBeNull();
    expect(bridge.timerStart).toHaveBeenCalledTimes(2);
  });

  it("shows the timer's time left and offers to pause, resume and end it", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const bridge = fakeBridge({ timer: { paused: false, remainingSeconds: 300 } });
    await show(bridge);
    expect(screen.getByRole("timer", { name: "Timer, noch 05:00" })).toHaveTextContent("05:00");
    await act(() => vi.advanceTimersByTimeAsync(3000));
    expect(screen.getByRole("timer")).toHaveTextContent(/04:5[67]/);

    await user.click(pet());
    expect(screen.queryByRole("menuitem", { name: "25 Minuten" })).toBeNull();
    await user.click(screen.getByRole("menuitem", { name: "Timer anhalten" }));
    expect(bridge.timerPause).toHaveBeenCalledTimes(1);

    act(() => bridge.emit({ timer: { paused: true, remainingSeconds: 290 } }));
    expect(screen.getByRole("timer", { name: "Timer angehalten, noch 04:50" })).toBeInTheDocument();
    await user.click(pet());
    await user.click(screen.getByRole("menuitem", { name: "Timer fortsetzen" }));
    expect(bridge.timerResume).toHaveBeenCalledTimes(1);
    await user.click(pet());
    await user.click(screen.getByRole("menuitem", { name: "Timer beenden" }));
    expect(bridge.timerStop).toHaveBeenCalledTimes(1);

    act(() => bridge.emit({ timer: null }));
    expect(screen.queryByRole("timer")).toBeNull();
  });

  it("says when the time is up, and keeps saying it until closed", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const bridge = fakeBridge();
    await show(bridge);
    act(() => bridge.say({ kind: "timer_done", sticky: true }));
    expect(await screen.findByText("Die Zeit ist um!")).toBeInTheDocument();
    expect(bubble()).toHaveAttribute("aria-live", "polite");
    expect(mood()).toBe("excited");
    await waitFor(() => expect(bridge.expand).toHaveBeenLastCalledWith(true));

    await act(() => vi.advanceTimersByTimeAsync(BUBBLE_MS * 3));
    expect(screen.getByText("Die Zeit ist um!")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Sprechblase schließen" }));
    expect(bridge.dismissBubble).toHaveBeenCalledWith(1);
    expect(bubble()).toBeEmptyDOMElement();
    await waitFor(() => expect(bridge.expand).toHaveBeenLastCalledWith(false));
  });

  it("lets a passing bubble go by itself, and Escape closes one", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const bridge = fakeBridge();
    await show(bridge);
    act(() => bridge.say({ kind: "timer_running", minutes: 10 }));
    expect(
      await screen.findByText("Ich sag dir Bescheid, wenn die 10 Minuten um sind."),
    ).toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(BUBBLE_MS + 100));
    expect(bubble()).toBeEmptyDOMElement();
    expect(bridge.dismissBubble).toHaveBeenCalledWith(1);

    act(() => bridge.say({ kind: "timer_done", sticky: true }));
    await screen.findByText("Die Zeit ist um!");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(bubble()).toBeEmptyDOMElement();
    expect(bridge.dismissBubble).toHaveBeenCalledWith(2);
  });

  it("words a reminder and leaves its action to the core", async () => {
    const user = userEvent.setup();
    const bridge = fakeBridge();
    await show(bridge);
    act(() =>
      bridge.say({ kind: "reminder", text: "Seminar Statistik", minutes: 10, action: true }),
    );
    await user.click(
      await screen.findByRole("button", { name: "„Seminar Statistik“ beginnt in 10 Minuten." }),
    );
    expect(bridge.actOnBubble).toHaveBeenCalledWith(1);
    expect(bridge.open).not.toHaveBeenCalled();

    act(() => bridge.say({ kind: "reminder", text: "Sprechstunde", minutes: 0, sticky: true }));
    expect(await screen.findByText("„Sprechstunde“ beginnt jetzt.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Sprechstunde/ })).toBeNull();

    act(() => bridge.say(null));
    expect(bubble()).toBeEmptyDOMElement();
  });

  it("shows an unknown kind's text, and closes one it cannot word", async () => {
    const bridge = fakeBridge();
    await show(bridge);
    act(() => bridge.say({ kind: "weather", text: "Es regnet gleich." }));
    expect(await screen.findByText("Es regnet gleich.")).toBeInTheDocument();
    act(() => bridge.say({ kind: "weather" }));
    await waitFor(() => expect(bridge.dismissBubble).toHaveBeenCalledWith(2));
    expect(bubble()).toBeEmptyDOMElement();
  });

  it("shows hearts when petted", async () => {
    const bridge = fakeBridge();
    await show(bridge);
    expect(screen.queryByTestId("hearts")).toBeNull();
    for (const [index, x] of [0, 20, 0, 20, 0, 20].entries()) {
      fireEvent.pointerMove(pet(), { clientX: x, clientY: 40, buttons: 0, timeStamp: index * 80 });
    }
    expect(screen.getByTestId("hearts")).toBeInTheDocument();
    expect(mood()).toBe("excited");
  });

  it("cheers for a finished run, and its bubble opens the result", async () => {
    const user = userEvent.setup();
    const bridge = fakeBridge({ runsFinished: 3 });
    await show(bridge);
    expect(bubble()).toBeEmptyDOMElement();

    act(() => bridge.emit({ runsFinished: 4, lastRunFailed: false }));
    await user.click(
      await screen.findByRole("button", { name: "Fertig! Klick hier für das Ergebnis." }),
    );
    expect(bridge.open).toHaveBeenCalledWith("result");

    act(() => bridge.emit({ runsFinished: 5, lastRunFailed: true }));
    expect(
      await screen.findByRole("button", { name: /das hat nicht geklappt/ }),
    ).toBeInTheDocument();
    expect(mood()).toBe("confused");
  });

  it("holds an envelope for unread messages and tells about a new one", async () => {
    const user = userEvent.setup();
    const bridge = fakeBridge({ unread: 1 });
    await show(bridge);
    expect(screen.getByRole("button", { name: "1 ungelesene Nachricht öffnen" })).toBeVisible();
    expect(bubble()).toBeEmptyDOMElement();

    act(() => bridge.emit({ unread: 2 }));
    expect(await screen.findByText("Du hast eine neue Nachricht.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "2 ungelesene Nachrichten öffnen" }));
    expect(bridge.open).toHaveBeenCalledWith("inbox");

    act(() => bridge.emit({ unread: 0 }));
    expect(screen.queryByRole("button", { name: /ungelesene/ })).toBeNull();
  });

  it("sits still with a countdown during a Lerneinheit and cheers at its end", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const bridge = fakeBridge({ focus: { paused: false, remainingSeconds: 600 } });
    await show(bridge);
    expect(screen.getByRole("timer")).toHaveTextContent("10:00");
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(screen.getByRole("timer")).toHaveTextContent(/09:5[45]/);

    // No news while working.
    act(() => bridge.emit({ runsFinished: 1, unread: 3 }));
    expect(bubble()).toBeEmptyDOMElement();

    act(() => bridge.emit({ focus: { paused: true, remainingSeconds: 590 } }));
    expect(screen.getByRole("timer", { name: "Lerneinheit pausiert" })).toHaveTextContent("Pause");

    act(() => bridge.emit({ focus: null, sessionsDone: 1 }));
    expect(bubble()).toHaveTextContent("Lerneinheit geschafft");
    expect(screen.queryByRole("timer")).toBeNull();
  });

  it("listens along while dictating", async () => {
    const bridge = fakeBridge();
    await show(bridge);
    expect(screen.queryByRole("img", { name: "Nib hört zu" })).toBeNull();
    act(() => bridge.emit({ listening: true }));
    expect(screen.getByRole("img", { name: "Nib hört zu" })).toBeInTheDocument();
  });

  it("wears the equipped skin", async () => {
    const bridge = fakeBridge();
    await show(bridge);
    const standard = sprite()?.getAttribute("src");
    act(() => bridge.emit({ skin: "cyber" }));
    expect(sprite()?.getAttribute("src")).not.toBe(standard);
    expect(sprite()?.getAttribute("src")).toMatch(/cyber/);
  });

  it("walks now and then, unless told to stay put", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const walker = fakeBridge({ wander: true });
    await show(walker);
    await act(() => vi.advanceTimersByTimeAsync(WALK_EVERY_MS[1] + 1000));
    expect(walker.step).toHaveBeenCalled();
    expect(Math.abs(walker.step.mock.calls[0]?.[0] ?? 0)).toBeGreaterThan(0);
  });

  it("stays put when walking is off", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const sitter = fakeBridge({ wander: false });
    await show(sitter);
    await act(() => vi.advanceTimersByTimeAsync(WALK_EVERY_MS[1] + 1000));
    expect(sitter.step).not.toHaveBeenCalled();
  });
});
