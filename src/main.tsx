import "@/app/fonts.css";
import type { i18n } from "i18next";
import { StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { App, InstanceSetupApp } from "@/app/App";
import { createQueryClient } from "@/app/queryClient";
import { createAppRouter } from "@/app/router";
import { StartupErrorApp } from "@/app/StartupError";
import { createServices, isConnected } from "@/app/services";
import { createI18n } from "@/i18n";
import { blockStrayDrops } from "@/lib/strayDrops";
import { createPlatformBridge } from "@/platform";

async function start(root: Root, i18n: i18n): Promise<void> {
  const bridge = createPlatformBridge();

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

/** Starts the app; a failure shows a message with a retry instead of a blank window. */
async function startOrShowError(root: Root, i18n: i18n, attempt = 0): Promise<void> {
  try {
    await start(root, i18n);
  } catch (error: unknown) {
    console.error("UniAiKit failed to start", error);
    root.render(
      <StrictMode>
        <StartupErrorApp
          key={attempt}
          i18n={i18n}
          onRetry={() => startOrShowError(root, i18n, attempt + 1)}
        />
      </StrictMode>,
    );
  }
}

async function bootstrap(): Promise<void> {
  // The window's own drag-and-drop is off; a stray drop must not navigate it away.
  blockStrayDrops();
  if (import.meta.env.MODE === "mock") {
    const { startMockWorker } = await import("@/mocks/browser");
    await startMockWorker();
  }

  const i18n = await createI18n();
  const container = document.getElementById("root");
  if (container === null) throw new Error("#root is missing from index.html");
  await startOrShowError(createRoot(container), i18n);
}

bootstrap().catch((error: unknown) => {
  console.error("UniAiKit failed to start", error);
});
