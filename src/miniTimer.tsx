/** The mini timer window's entry (`mini-timer.html`); see `src-tauri/src/mini_timer.rs`. */
import "@/app/fonts.css";
import { FluentProvider } from "@fluentui/react-components";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { createThemes, useThemeMode } from "@/app/theme";
import { createWindowI18n } from "@/app/windowI18n";
import { MiniTimer } from "@/features/learning/timer/MiniTimer";
import { createMiniTimerBridge, MINI_TIMER_WINDOW } from "@/platform/miniTimer";

const THEMES = createThemes(null);
const bridge = createMiniTimerBridge();

function Window() {
  const mode = useThemeMode();
  return (
    <FluentProvider theme={THEMES[mode]} style={{ height: "100%" }}>
      <MiniTimer bridge={bridge} />
    </FluentProvider>
  );
}

async function start(): Promise<void> {
  const i18n = await createWindowI18n(MINI_TIMER_WINDOW);
  // `mini-timer.html` carries the German title; the window's name follows the language.
  const name = () => {
    document.title = i18n.t("learningTimer.title");
  };
  name();
  i18n.on("languageChanged", name);
  const container = document.getElementById("root");
  if (container === null) return;
  createRoot(container).render(
    <StrictMode>
      <I18nextProvider i18n={i18n}>
        <Window />
      </I18nextProvider>
    </StrictMode>,
  );
}

start().catch((error: unknown) => {
  console.error("The mini timer failed to start", error);
});
