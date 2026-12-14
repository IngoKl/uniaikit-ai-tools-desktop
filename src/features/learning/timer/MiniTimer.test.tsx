import { FluentProvider, webLightTheme } from "@fluentui/react-components";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it } from "vitest";
import { createI18n } from "@/i18n";
import { createFakeTimer } from "@/platform/fakeTimer";
import { MiniTimer } from "./MiniTimer";

async function renderMini() {
  let now = Date.UTC(2026, 11, 14, 9, 0);
  const bridge = createFakeTimer({ now: () => now, schedule: () => () => {} });
  const user = userEvent.setup();
  render(
    <I18nextProvider i18n={await createI18n("de")}>
      <FluentProvider theme={webLightTheme}>
        <MiniTimer bridge={bridge} />
      </FluentProvider>
    </I18nextProvider>,
  );
  return { bridge, user, advance: (ms: number) => (now += ms) };
}

describe("MiniTimer", () => {
  it("follows the core's timer and pauses, resumes and stops it", async () => {
    const { bridge, user } = await renderMini();
    expect(await screen.findByText("Gerade läuft keine Lerneinheit.")).toBeVisible();

    await act(() => bridge.start({ label: "Kapitel 3", minutes: 25 }));
    expect(await screen.findByRole("timer", { name: "Noch 25:00" })).toBeVisible();
    expect(screen.getByText("Kapitel 3")).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Pausieren" }));
    expect(await bridge.state()).toMatchObject({ state: "paused" });
    expect(screen.getByRole("status")).toHaveTextContent("Lerneinheit pausiert.");
    await user.click(screen.getByRole("button", { name: "Fortsetzen" }));
    expect(await bridge.state()).toMatchObject({ state: "running" });

    await user.click(screen.getByRole("button", { name: "Beenden" }));
    expect(await bridge.state()).toBeNull();
    expect(await screen.findByText("Gerade läuft keine Lerneinheit.")).toBeVisible();
  });
});
