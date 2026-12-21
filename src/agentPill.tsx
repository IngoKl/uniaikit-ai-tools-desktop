/** The agent pill window's entry (`agent-pill.html`); see `src-tauri/src/screen_agent/pill.rs`. */
import "@/app/fonts.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createQueryClient } from "@/app/queryClient";
import { createServices, isConnected } from "@/app/services";
import { AgentPillApp } from "@/features/desktopAgent/AgentPillApp";
import { createI18n } from "@/i18n";
import { createPlatformBridge } from "@/platform";

async function bootstrap(): Promise<void> {
  if (import.meta.env.MODE === "mock") {
    const { startMockWorker } = await import("@/mocks/browser");
    await startMockWorker();
  }
  const [i18n, bridge] = [await createI18n(), createPlatformBridge()];
  const container = document.getElementById("root");
  if (container === null) throw new Error("#root is missing from agent-pill.html");
  // The pill is only offered once an instance is chosen and someone signed in.
  if (!isConnected(await bridge.appInfo())) return;
  const services = await createServices(bridge, i18n);
  createRoot(container).render(
    <StrictMode>
      <AgentPillApp services={services} queryClient={createQueryClient()} />
    </StrictMode>,
  );
}

bootstrap().catch((error: unknown) => {
  console.error("The agent pill failed to start", error);
});
