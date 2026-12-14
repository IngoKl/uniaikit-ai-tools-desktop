import { FluentProvider, webLightTheme } from "@fluentui/react-components";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createI18n } from "@/i18n";
import { type NibPetBridge, type NibPetStatus, QUIET_STATUS } from "@/platform/nibPet";
import { IDLE_POLL_MS, POKE_MS, TIRED_AFTER_SECONDS } from "./mood";
import { NibPet, WALK_EVERY_MS } from "./NibPet";

type FakeBridge = NibPetBridge & {
  idle: number;
  emit: (change: Partial<NibPetStatus>) => void;
  open: ReturnType<typeof vi.fn<NibPetBridge["open"]>>;
  step: ReturnType<typeof vi.fn<NibPetBridge["step"]>>;
};

function fakeBridge(first: Partial<NibPetStatus> = {}): FakeBridge {
  let current: NibPetStatus = { ...QUIET_STATUS, ...first };
  const listeners = new Set<(status: NibPetStatus) => void>();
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
    emit: (change) => {
      current = { ...current, ...change };
      for (const listener of listeners) listener(current);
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

const pet = () => screen.getByRole("button", { name: "Mit Nib chatten" });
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

  it("is confused for a moment when poked", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const bridge = fakeBridge();
    await show(bridge);
    fireEvent.pointerDown(pet(), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.click(pet());
    expect(mood()).toBe("confused");
    await act(() => vi.advanceTimersByTimeAsync(POKE_MS));
    expect(mood()).toBe("excited");
    expect(bridge.startDragging).not.toHaveBeenCalled();
  });

  it("moves the window when dragged, without a poke", async () => {
    const bridge = fakeBridge();
    await show(bridge);
    fireEvent.pointerDown(pet(), { button: 0, clientX: 10, clientY: 10, buttons: 1 });
    fireEvent.pointerMove(pet(), { clientX: 30, clientY: 12, buttons: 1 });
    fireEvent.click(pet());
    expect(bridge.startDragging).toHaveBeenCalledTimes(1);
    expect(mood()).not.toBe("confused");
  });

  it("opens the chat on a double click or Enter, and hides on request", async () => {
    const user = userEvent.setup();
    const bridge = fakeBridge();
    await show(bridge);

    await user.dblClick(pet());
    expect(bridge.open).toHaveBeenLastCalledWith("chat");
    pet().focus();
    await user.keyboard("{Enter}");
    expect(bridge.open).toHaveBeenCalledTimes(2);

    await user.click(screen.getByRole("button", { name: "Nib ausblenden" }));
    expect(bridge.hide).toHaveBeenCalledTimes(1);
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
