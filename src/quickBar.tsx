/** The quick bar window's entry (`quick-bar.html`); see `src-tauri/src/quick_bar.rs`. */
import "@/app/fonts.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createQueryClient } from "@/app/queryClient";
import { createServices, isConnected } from "@/app/services";
import { QuickBarApp } from "@/features/quickBar/QuickBarApp";
import { createI18n } from "@/i18n";
import { createPlatformBridge } from "@/platform";
import { createQuickBarWindow } from "@/platform/quickBar";

async function bootstrap(): Promise<void> {
  if (import.meta.env.MODE === "mock") {
    const { startMockWorker } = await import("@/mocks/browser");
    await startMockWorker();
  }
  const [i18n, bridge] = [await createI18n(), createPlatformBridge()];
  const container = document.getElementById("root");
  if (container === null) throw new Error("#root is missing from quick-bar.html");
  // The shortcut is only registered once an instance is chosen and someone signed in.
  if (!isConnected(await bridge.appInfo())) return;
  const services = await createServices(bridge, i18n);
  createRoot(container).render(
    <StrictMode>
      <QuickBarApp
        services={services}
        queryClient={createQueryClient()}
        window={createQuickBarWindow()}
      />
    </StrictMode>,
  );
}

bootstrap().catch((error: unknown) => {
  console.error("The quick bar failed to start", error);
});
