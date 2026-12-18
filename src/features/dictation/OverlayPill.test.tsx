import { FluentProvider, webLightTheme } from "@fluentui/react-components";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { i18n as I18n } from "i18next";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it, vi } from "vitest";
import { createI18n } from "@/i18n";
import type { OverlayState } from "@/platform/dictation";
import { formatElapsed, OverlayPill, useOverlayState } from "./OverlayPill";

type Listen = (listener: (state: OverlayState) => void) => () => void;
const ignoreLanguage = () => {};

/** The overlay window's entry, without the core: `listen` plays its events. */
function OverlayProbe({ listen, i18n }: { listen: Listen; i18n: I18n }) {
  const state = useOverlayState(listen, ignoreLanguage);
  return (
    <I18nextProvider i18n={i18n}>
      <FluentProvider theme={webLightTheme}>
        <OverlayPill state={state} />
      </FluentProvider>
    </I18nextProvider>
  );
}

async function renderPill(state: OverlayState, onStop = vi.fn(), onCancel = vi.fn()) {
  const i18n = await createI18n("de");
  render(
    <I18nextProvider i18n={i18n}>
      <FluentProvider theme={webLightTheme}>
        <OverlayPill state={state} onStop={onStop} onCancel={onCancel} />
      </FluentProvider>
    </I18nextProvider>,
  );
  return { onStop, onCancel };
}

describe("overlay pill", () => {
  it("formats the elapsed time as m:ss", () => {
    expect(formatElapsed(0)).toBe("0:00");
    expect(formatElapsed(7.9)).toBe("0:07");
    expect(formatElapsed(65)).toBe("1:05");
    expect(formatElapsed(-3)).toBe("0:00");
  });

  it("shows the time while listening and stops or cancels on click", async () => {
    const user = userEvent.setup();
    const { onStop, onCancel } = await renderPill({ phase: "listening", level: 0.4, elapsed: 72 });
    expect(screen.getByRole("status")).toHaveTextContent("Hört zu …");
    expect(screen.getByText("1:12")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Beenden und einfügen" }));
    await user.click(screen.getByRole("button", { name: "Abbrechen, nichts einfügen" }));
    expect(onStop).toHaveBeenCalledOnce();
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it("has no buttons while recognizing", async () => {
    await renderPill({ phase: "recognizing" });
    expect(screen.getByRole("status")).toHaveTextContent("Wird erkannt …");
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("starts hidden until the core says what to show", async () => {
    let send: ((state: OverlayState) => void) | undefined;
    const listen = (listener: (state: OverlayState) => void) => {
      send = listener;
      return () => {};
    };
    const i18n = await createI18n("de");
    render(<OverlayProbe listen={listen} i18n={i18n} />);
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
    act(() => send?.({ phase: "listening", level: 0, elapsed: 0 }));
    expect(screen.getByRole("status")).toHaveTextContent("Hört zu …");
  });
});
