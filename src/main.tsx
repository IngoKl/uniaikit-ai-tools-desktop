import "@/app/fonts.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App, InstanceSetupApp } from "@/app/App";
import { createQueryClient } from "@/app/queryClient";
import { createAppRouter } from "@/app/router";
import { createServices, isConnected } from "@/app/services";
import { createI18n } from "@/i18n";
import { createPlatformBridge } from "@/platform";

async function bootstrap(): Promise<void> {
  if (import.meta.env.MODE === "mock") {
    const { startMockWorker } = await import("@/mocks/browser");
    await startMockWorker();
  }

  const [i18n, bridge] = [await createI18n(), createPlatformBridge()];
  const container = document.getElementById("root");
  if (container === null) throw new Error("#root is missing from index.html");
  const root = createRoot(container);

  // Choosing an instance restarts the app, so this is decided once.
  if (!isConnected(await bridge.appInfo())) {
    root.render(
      <StrictMode>
        <InstanceSetupApp bridge={bridge} i18n={i18n} />
      </StrictMode>,
    );
    return;
  }

  const services = await createServices(bridge, i18n);
  root.render(
    <StrictMode>
      <App services={services} queryClient={createQueryClient()} router={createAppRouter()} />
    </StrictMode>,
  );
}

bootstrap().catch((error: unknown) => {
  console.error("UniAiKit failed to start", error);
});
