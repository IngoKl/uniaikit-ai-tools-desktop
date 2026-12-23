import { FluentProvider, webLightTheme } from "@fluentui/react-components";
import { focusManager, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createQueryClient } from "@/app/queryClient";
import { createServices, ServicesProvider } from "@/app/services";
import { createI18n } from "@/i18n";
import { createBrowserBridge, MOCK_PLATFORM_URL, storeBrowserInstance } from "@/platform/browser";
import type { DictationConfig } from "@/platform/dictation";
import { createFakeDictation, type FakeDictationOptions } from "@/platform/fakeDictation";
import { mockServer, renderApp } from "@/test/renderApp";
import { DictationSection } from "./DictationSection";
import { useDictationActivation, useDictationState } from "./useDictation";

beforeAll(() => mockServer.listen({ onUnhandledFrame: "error" }));
afterEach(() => mockServer.resetHandlers());
afterAll(() => mockServer.close());

const CONFIG: DictationConfig = {
  local: true,
  server: { available: false, tool_id: "" },
  cleanup: { available: false, tool_id: "" },
  max_seconds: 300,
  models: [
    {
      id: "parakeet-ultra",
      engine: "sherpa_onnx",
      packaging: "tar_bz2",
      label: "Parakeet Ultra (Deutsch, Englisch)",
      languages: ["de", "en"],
      url: "https://example.org/parakeet.tar.bz2",
      sha256: "a".repeat(64),
      bytes: 640_000_000,
      license: "CC-BY-4.0",
      recommended: true,
    },
    {
      id: "whisper",
      engine: "whisper_cpp",
      packaging: "file",
      label: "Whisper (nicht nutzbar)",
      languages: ["de"],
      url: "https://example.org/whisper.bin",
      sha256: "b".repeat(64),
      bytes: 100,
      license: "MIT",
      recommended: false,
    },
  ],
};

function Harness() {
  useDictationActivation();
  const state = useDictationState();
  if (state.data && !state.data.configured) return <p>nicht eingerichtet</p>;
  return state.data ? <DictationSection state={state.data} /> : null;
}

async function renderSection(
  options: FakeDictationOptions = {},
  config: DictationConfig | null = CONFIG,
) {
  window.sessionStorage.clear();
  storeBrowserInstance(window.sessionStorage, MOCK_PLATFORM_URL);
  const dictation = createFakeDictation({ stepMs: 0, levelMs: 0, ...options });
  dictation.setPlatformConfig(config);
  const bridge = createBrowserBridge({ storage: window.sessionStorage, dictation });
  const services = await createServices(bridge, await createI18n("de"));
  const queryClient = createQueryClient();
  queryClient.setDefaultOptions({ queries: { retry: false } });
  render(
    <I18nextProvider i18n={services.i18n}>
      <QueryClientProvider client={queryClient}>
        <ServicesProvider services={services}>
          <FluentProvider theme={webLightTheme}>
            <Harness />
          </FluentProvider>
        </ServicesProvider>
      </QueryClientProvider>
    </I18nextProvider>,
  );
  if (config !== null) await screen.findByRole("switch", { name: "Diktieren einschalten" });
  return { dictation };
}

describe("Einstellungen › Diktieren", () => {
  it("tests the microphone with a level meter and stops when asked", async () => {
    const user = userEvent.setup();
    const { dictation } = await renderSection();
    await user.click(screen.getByRole("button", { name: "Mikrofon testen" }));
    await waitFor(() => expect(dictation.micTesting()).toBe(true));
    expect(screen.getByText(/Bewegt sich der Balken/)).toBeInTheDocument();
    act(() => dictation.emitMicLevel({ level: 0.6, active: true }));
    expect(screen.getByRole("progressbar", { name: "Eingangspegel" })).toHaveAttribute(
      "aria-valuenow",
      "0.6",
    );
    const stop = screen.getByRole("button", { name: "Test beenden" });
    expect(stop).toHaveAttribute("aria-pressed", "true");
    await user.click(stop);
    await waitFor(() => expect(dictation.micTesting()).toBe(false));
    expect(screen.getByRole("button", { name: "Mikrofon testen" })).toBeInTheDocument();
  });

  it("ends the microphone test when a dictation takes the microphone", async () => {
    const user = userEvent.setup();
    const { dictation } = await renderSection();
    await user.click(screen.getByRole("button", { name: "Mikrofon testen" }));
    await waitFor(() => expect(dictation.micTesting()).toBe(true));
    act(() => dictation.simulate({ phase: "listening" }));
    expect(await screen.findByRole("button", { name: "Mikrofon testen" })).toBeInTheDocument();
  });

  it("says when the chosen microphone is unplugged", async () => {
    const user = userEvent.setup();
    const { dictation } = await renderSection();
    await user.click(screen.getByRole("combobox", { name: /Mikrofon/ }));
    await user.click(await screen.findByRole("option", { name: "Headset (USB)" }));
    await waitFor(async () =>
      expect((await dictation.state()).settings.microphone).toBe("wasapi:headset"),
    );
    expect(screen.queryByText(/gerade nicht angeschlossen/)).not.toBeInTheDocument();
    // The headset is pulled out; the list is read again on focus (and every few seconds).
    dictation.microphones = async () => [
      { id: "wasapi:default-mic", name: "Mikrofon (Realtek Audio)", isDefault: true },
    ];
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    expect(await screen.findByText(/gerade nicht angeschlossen/)).toBeInTheDocument();
  });

  it("says that another program holds the button instead of being ready", async () => {
    const dictation = createFakeDictation();
    dictation.setPlatformConfig(CONFIG);
    const state = await dictation.state();
    const services = await createServices(
      createBrowserBridge({ storage: window.sessionStorage, dictation }),
      await createI18n("de"),
    );
    render(
      <I18nextProvider i18n={services.i18n}>
        <QueryClientProvider client={createQueryClient()}>
          <ServicesProvider services={services}>
            <FluentProvider theme={webLightTheme}>
              <DictationSection
                state={{
                  ...state,
                  settings: { ...state.settings, enabled: true },
                  active: false,
                  bindingError: "shortcut_taken",
                }}
              />
            </FluentProvider>
          </ServicesProvider>
        </QueryClientProvider>
      </I18nextProvider>,
    );
    expect(screen.getByRole("alert")).toHaveTextContent(/schon ein anderes Programm/);
    expect(screen.queryByText(/^Bereit/)).not.toBeInTheDocument();
  });

  it("saves where the overlay sits", async () => {
    const user = userEvent.setup();
    const { dictation } = await renderSection();
    await user.click(screen.getByRole("combobox", { name: /Anzeige beim Diktieren/ }));
    await user.click(await screen.findByRole("option", { name: "Oben rechts" }));
    await waitFor(async () =>
      expect((await dictation.state()).settings.overlayPosition).toBe("top_right"),
    );
  });

  it("words a dictation canceled in the overlay", async () => {
    const { dictation } = await renderSection();
    act(() => dictation.simulate({ phase: "idle", outcome: "canceled" }));
    expect(await screen.findByText("Abgebrochen; es wurde nichts eingefügt.")).toBeInTheDocument();
  });

  it("says so when the instance does not offer dictation", async () => {
    await renderApp({ path: "/settings/dictation" });
    expect(
      await screen.findByText("Deine UniAiKit bietet das Diktieren noch nicht an."),
    ).toBeInTheDocument();
  });

  it("turns dictation on and asks for a model first", async () => {
    const user = userEvent.setup();
    await renderSection();
    await user.click(screen.getByRole("switch", { name: "Diktieren einschalten" }));
    expect(
      await screen.findByText("Lade unten ein Sprachmodell herunter, dann kannst du diktieren."),
    ).toBeInTheDocument();
  });

  it("lists only usable models, downloads one and offers to use it", async () => {
    const user = userEvent.setup();
    await renderSection();
    const list = screen.getByRole("list", { name: "Sprachmodelle" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(1);
    expect(within(list).queryByText(/Whisper/)).not.toBeInTheDocument();
    await user.click(within(list).getByRole("button", { name: /Herunterladen/ }));
    expect(
      await within(list).findByRole("radio", { name: /Dieses Modell verwenden/ }),
    ).toBeInTheDocument();
    expect(within(list).getByRole("button", { name: /Löschen/ })).toBeInTheDocument();

    await user.click(screen.getByRole("switch", { name: "Diktieren einschalten" }));
    expect(
      await screen.findByText("Bereit: Halte Rechte Strg-Taste gedrückt, sprich und lass los."),
    ).toBeInTheDocument();
  });

  it("captures a combo in the button field", async () => {
    const user = userEvent.setup();
    await renderSection();
    const capture = screen.getByRole("button", { name: /Taste festlegen/ });
    await user.click(capture);
    expect(screen.getByRole("button", { name: /Abbrechen/ })).toHaveFocus();
    fireEvent.keyDown(screen.getByRole("button", { name: /Abbrechen/ }), {
      code: "KeyD",
      key: "d",
      ctrlKey: true,
      altKey: true,
    });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Taste festlegen/ })).toBeInTheDocument(),
    );
    expect(await screen.findByText(/Strg \+ Alt \+ D|Strg\+Alt\+D/)).toBeInTheDocument();
  });

  it("explains a combo another program holds", async () => {
    const user = userEvent.setup();
    await renderSection({ takenShortcuts: ["Ctrl+Alt+D"] });
    await user.click(screen.getByRole("switch", { name: "Diktieren einschalten" }));
    await user.click(screen.getByRole("button", { name: /Taste festlegen/ }));
    fireEvent.keyDown(screen.getByRole("button", { name: /Abbrechen/ }), {
      code: "KeyD",
      key: "d",
      ctrlKey: true,
      altKey: true,
    });
    expect(await screen.findAllByRole("alert")).not.toHaveLength(0);
    expect(
      screen.getAllByText("Diese Kombination nutzt schon ein anderes Programm. Wähle eine andere.")
        .length,
    ).toBeGreaterThan(0);
  });

  it("saves every other setting while another program holds the button", async () => {
    const user = userEvent.setup();
    const takenShortcuts: string[] = [];
    const { dictation } = await renderSection({ takenShortcuts });
    const { settings } = await dictation.state();
    await dictation.setSettings({
      ...settings,
      enabled: true,
      binding: { kind: "shortcut", value: "Ctrl+Alt+D" },
    });
    takenShortcuts.push("Ctrl+Alt+D");
    act(() => dictation.setPlatformConfig(CONFIG));
    expect(await screen.findByRole("alert")).toHaveTextContent(/schon ein anderes Programm/);

    await user.click(screen.getByRole("combobox", { name: /Mikrofon/ }));
    await user.click(await screen.findByRole("option", { name: "Headset (USB)" }));
    await waitFor(async () =>
      expect((await dictation.state()).settings.microphone).toBe("wasapi:headset"),
    );
    // The reason stays, once: as the state of the button, not as a refused change.
    expect(await screen.findByRole("alert")).toHaveTextContent(/schon ein anderes Programm/);

    const toggle = screen.getByRole("switch", { name: "Diktieren einschalten" });
    await waitFor(() => expect(toggle).toBeEnabled());
    await user.click(toggle);
    await waitFor(async () => expect((await dictation.state()).settings.enabled).toBe(false));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());

    // Turning it on asks for the button again.
    await waitFor(() => expect(toggle).toBeEnabled());
    await user.click(toggle);
    expect(await screen.findAllByText(/schon ein anderes Programm/)).not.toHaveLength(0);
    expect((await dictation.state()).settings.enabled).toBe(false);
  });

  it("keeps cleanup off while the instance does not offer it", async () => {
    await renderSection();
    expect(screen.getByRole("switch", { name: "Text von UniAiKit glätten lassen" })).toBeDisabled();
    expect(screen.getByRole("radio", { name: /Durch UniAiKit/ })).toBeDisabled();
  });

  it("follows the settings the core fetched, and their clearing on sign-out", async () => {
    const { dictation } = await renderSection({}, null);
    expect(await screen.findByText("nicht eingerichtet")).toBeInTheDocument();

    act(() => dictation.setPlatformConfig(CONFIG));
    expect(
      await screen.findByRole("switch", { name: "Diktieren einschalten" }),
    ).toBeInTheDocument();

    act(() => dictation.setPlatformConfig(null));
    expect(await screen.findByText("nicht eingerichtet")).toBeInTheDocument();
  });

  it("announces how a dictation went", async () => {
    const { dictation } = await renderSection();
    dictation.simulate({ phase: "idle", outcome: "pasted" });
    expect(await screen.findByText("Eingefügt.")).toBeInTheDocument();
  });

  it("says that a password field got nothing and the text is on the clipboard", async () => {
    const { dictation } = await renderSection();
    dictation.simulate({ phase: "idle", outcome: "password_field" });
    expect(
      await screen.findByText(
        "In Passwortfelder fügt die App nichts ein. Der Text liegt in der Zwischenablage.",
      ),
    ).toBeInTheDocument();
  });

  it("says that an administrator window got nothing and how to paste the text", async () => {
    const { dictation } = await renderSection();
    dictation.simulate({ phase: "idle", outcome: "elevated" });
    expect(
      await screen.findByText(
        "Das Fenster läuft mit Administratorrechten, darum kann die Diktierfunktion nicht einfügen. Der Text liegt in der Zwischenablage – füge ihn mit Strg+V ein.",
      ),
    ).toBeInTheDocument();
  });

  it("says that a window that takes no input got nothing", async () => {
    const { dictation } = await renderSection();
    dictation.simulate({ phase: "idle", outcome: "blocked" });
    expect(await screen.findByText(/als Administrator läuft/)).toBeInTheDocument();
  });
});

const PLATFORM: DictationConfig = {
  ...CONFIG,
  server: { available: true, tool_id: "transcription-v1" },
  cleanup: { available: true, tool_id: "dictation-cleanup-v1" },
};

describe("Einstellungen › Diktieren: Erkennung durch UniAiKit und Glätten", () => {
  it("offers server recognition and says plainly that the recording leaves the PC", async () => {
    const user = userEvent.setup();
    await renderSection({}, PLATFORM);
    const server = screen.getByRole("radio", { name: /Durch UniAiKit/ });
    expect(server).toBeEnabled();
    expect(screen.queryByText(/verlässt deine Aufnahme/)).not.toBeInTheDocument();

    await user.click(server);
    expect(
      await screen.findByText(
        "Bei jedem Diktat verlässt deine Aufnahme diesen Computer: Sie wird an UniAiKit gesendet und dort erkannt. Das kostet Credits.",
      ),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("radio", { name: /^Automatisch/ }));
    expect(await screen.findByText(/verlässt deine Aufnahme den Computer/)).toBeInTheDocument();
    expect(
      screen.getByText(
        "Beim ersten Diktat misst die App einmal, ob dieser Computer schnell genug ist.",
      ),
    ).toBeInTheDocument();
  });

  it("tells what Automatisch does after the speed check", async () => {
    const user = userEvent.setup();
    await renderSection({ benchmark: { realTimeFactor: 0.9, loadSeconds: 8 } }, PLATFORM);
    await user.click(screen.getByRole("radio", { name: /^Automatisch/ }));
    expect(
      await screen.findByText(
        "Gemessen: Dieser Computer ist zu langsam. Es wird durch UniAiKit erkannt.",
      ),
    ).toBeInTheDocument();
  });

  it("keeps Automatisch on this PC when the platform does not recognize", async () => {
    const user = userEvent.setup();
    await renderSection();
    await user.click(screen.getByRole("radio", { name: /^Automatisch/ }));
    expect(
      await screen.findByText(
        "Die Erkennung durch UniAiKit ist nicht verfügbar; Automatisch erkennt deshalb immer auf diesem Computer.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/verlässt deine Aufnahme/)).not.toBeInTheDocument();
  });

  it("turns the cleanup on, off by default", async () => {
    const user = userEvent.setup();
    await renderSection({}, PLATFORM);
    const cleanup = screen.getByRole("switch", { name: "Text von UniAiKit glätten lassen" });
    expect(cleanup).toBeEnabled();
    expect(cleanup).not.toBeChecked();
    await user.click(cleanup);
    await waitFor(() => expect(cleanup).toBeChecked());
  });

  it("sets and removes a second button „Diktieren + glätten“", async () => {
    const user = userEvent.setup();
    await renderSection({}, PLATFORM);
    expect(screen.getByText("Taste für „Diktieren + glätten“")).toBeInTheDocument();
    expect(screen.getByText("Keine Taste")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Taste entfernen" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Glätten-Taste festlegen" }));
    fireEvent.keyDown(screen.getByRole("button", { name: "Abbrechen" }), {
      code: "KeyG",
      key: "g",
      ctrlKey: true,
      altKey: true,
    });
    expect(await screen.findByText(/Strg \+ Alt \+ G/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Taste entfernen" }));
    expect(await screen.findByText("Keine Taste")).toBeInTheDocument();
  });

  it("refuses the dictation button as the second button", async () => {
    const user = userEvent.setup();
    await renderSection({}, PLATFORM);
    await user.click(screen.getByRole("button", { name: "Glätten-Taste festlegen" }));
    const field = screen.getByRole("button", { name: "Abbrechen" });
    fireEvent.keyDown(field, { code: "ControlRight", key: "Control", ctrlKey: true });
    fireEvent.keyUp(field, { code: "ControlRight", key: "Control" });
    expect((await screen.findAllByText(/Diese Taste geht nicht/)).length).toBeGreaterThan(0);
    expect(screen.getByText("Keine Taste")).toBeInTheDocument();
  });

  it("refuses a download when the disk is too full", async () => {
    const user = userEvent.setup();
    await renderSection({ freeBytes: 700_000_000 });
    const list = screen.getByRole("list", { name: "Sprachmodelle" });
    await user.click(within(list).getByRole("button", { name: /Herunterladen/ }));
    expect(
      await within(list).findByText(/nicht genug Platz für dieses Modell frei/),
    ).toBeInTheDocument();
  });

  it("announces recognition by UniAiKit and the cleanup", async () => {
    const { dictation } = await renderSection({}, PLATFORM);
    act(() => dictation.simulate({ phase: "recognizing", route: "server" }));
    expect(
      await screen.findByText("Wird von UniAiKit erkannt … Deine Aufnahme wird dafür gesendet."),
    ).toBeInTheDocument();
    act(() => dictation.simulate({ phase: "cleaning" }));
    expect(await screen.findByText("Wird von UniAiKit geglättet …")).toBeInTheDocument();
    act(() =>
      dictation.simulate({ phase: "idle", outcome: "error", code: "insufficient_credits" }),
    );
    expect(
      await screen.findByText("Dein Guthaben reicht für die Erkennung durch UniAiKit nicht aus."),
    ).toBeInTheDocument();
    act(() => dictation.simulate({ phase: "idle", outcome: "error", code: "paste_failed" }));
    expect(await screen.findByText(/weil die Zwischenablage gesperrt ist/)).toBeInTheDocument();
  });
});
