/** Nib's desktop window's entry (`nib-pet.html`); see `src-tauri/src/nib_pet.rs`. */
import "@/app/fonts.css";
import { FluentProvider } from "@fluentui/react-components";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { createThemes, useThemeMode } from "@/app/theme";
import { createWindowI18n } from "@/app/windowI18n";
import { NibPet } from "@/features/nib/pet/NibPet";
import { createNibPetBridge, NIB_PET_WINDOW } from "@/platform/nibPet";

const THEMES = createThemes(null);
const bridge = createNibPetBridge();

function Window() {
  const mode = useThemeMode();
  return (
    // Transparent: only Nib shows on the desktop, not a window around it.
    <FluentProvider theme={THEMES[mode]} style={{ height: "100%", backgroundColor: "transparent" }}>
      <NibPet bridge={bridge} />
    </FluentProvider>
  );
}

async function start(): Promise<void> {
  const i18n = await createWindowI18n(NIB_PET_WINDOW);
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
  console.error("Nib on the desktop failed to start", error);
});
