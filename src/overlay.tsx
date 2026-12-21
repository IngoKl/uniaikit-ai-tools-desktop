/** The dictation overlay window's entry (`overlay.html`). */
import "@/app/fonts.css";
import { FluentProvider } from "@fluentui/react-components";
import type { i18n } from "i18next";
import { StrictMode, useCallback } from "react";
import { createRoot } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { createThemes, useThemeMode } from "@/app/theme";
import { OverlayPill, useOverlayState } from "@/features/dictation/OverlayPill";
import { createI18n, isLocale } from "@/i18n";
import { cancelRecording, listenOverlayState, stopRecording } from "@/platform/overlay";

const THEMES = createThemes(null);

function Overlay({ i18n }: { i18n: i18n }) {
  const mode = useThemeMode();
  const onLanguage = useCallback(
    (lang: string) => {
      if (isLocale(lang) && i18n.language !== lang) void i18n.changeLanguage(lang);
    },
    [i18n],
  );
  const state = useOverlayState(listenOverlayState, onLanguage);
  return (
    <FluentProvider theme={THEMES[mode]} style={{ background: "transparent" }}>
      <OverlayPill state={state} onStop={stopRecording} onCancel={cancelRecording} />
    </FluentProvider>
  );
}

async function start(): Promise<void> {
  const i18n = await createI18n();
  const container = document.getElementById("root");
  if (container === null) return;
  createRoot(container).render(
    <StrictMode>
      <I18nextProvider i18n={i18n}>
        <Overlay i18n={i18n} />
      </I18nextProvider>
    </StrictMode>,
  );
}

start().catch((error: unknown) => {
  console.error("The dictation overlay failed to start", error);
});
