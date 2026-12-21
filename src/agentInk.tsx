/** The agent ink window's entry (`agent-ink.html`): the agent's marks on the screen. */
import "@/app/fonts.css";
import { FluentProvider } from "@fluentui/react-components";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createThemes, useThemeMode } from "@/app/theme";
import { AgentInk } from "@/features/desktopAgent/AgentInk";
import { createPlatformBridge } from "@/platform";

const THEMES = createThemes(null);
const INK = createPlatformBridge().agentInk;

function InkRoot() {
  const mode = useThemeMode();
  return (
    <FluentProvider theme={THEMES[mode]} style={{ background: "transparent", height: "100%" }}>
      <AgentInk bridge={INK} />
    </FluentProvider>
  );
}

const container = document.getElementById("root");
if (container !== null) {
  createRoot(container).render(
    <StrictMode>
      <InkRoot />
    </StrictMode>,
  );
}
