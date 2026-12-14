import { FluentProvider, webLightTheme } from "@fluentui/react-components";
import { QueryClientProvider } from "@tanstack/react-query";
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
  const dictation = createFakeDictation({ stepMs: 0, ...options });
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
      await screen.findByText("Lade unten ein Sprachmodell herunter, dann kannst Du diktieren."),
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
});
