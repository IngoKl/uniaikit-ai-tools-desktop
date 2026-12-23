import { FluentProvider } from "@fluentui/react-components";
import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import type { i18n } from "i18next";
import { type ReactNode, useMemo } from "react";
import { I18nextProvider } from "react-i18next";
import { AuthGate } from "@/auth/AuthGate";
import { useClientConfig } from "@/auth/session";
import { LinkToaster } from "@/components/OpenLink";
import { EditorSessionProvider } from "@/features/editor/session";
import { UnsavedGuard } from "@/features/editor/UnsavedGuard";
import { InstanceView } from "@/features/instance/InstanceView";
import type { PlatformBridge } from "@/platform";
import { useAtmosphereStyles } from "./atmosphere";
import { primaryFromConfig } from "./brand";
import { DraftsProvider } from "./drafts";
import type { AppRouter } from "./router";
import { type Services, ServicesProvider } from "./services";
import { createThemes, useThemeMode } from "./theme";

export interface AppProps {
  services: Services;
  queryClient: QueryClient;
  router: AppRouter;
}

/** The provider stack. Tests render it with their own services and router. */
export function App({ services, queryClient, router }: AppProps) {
  return (
    <I18nextProvider i18n={services.i18n}>
      <QueryClientProvider client={queryClient}>
        <ServicesProvider services={services}>
          <ThemeRoot>
            <EditorSessionProvider>
              <UnsavedGuard>
                <AuthGate onAccountLeft={() => void router.navigate({ to: "/", replace: true })}>
                  <DraftsProvider store={services.bridge.store}>
                    <RouterProvider router={router} />
                  </DraftsProvider>
                </AuthGate>
              </UnsavedGuard>
            </EditorSessionProvider>
          </ThemeRoot>
        </ServicesProvider>
      </QueryClientProvider>
    </I18nextProvider>
  );
}

const DEFAULT_THEMES = createThemes(null);

/** First start: no instance chosen yet, so no platform to talk to. */
export function InstanceSetupApp({ bridge, i18n }: { bridge: PlatformBridge; i18n: i18n }) {
  const mode = useThemeMode();
  const atmosphere = useAtmosphereStyles();
  return (
    <I18nextProvider i18n={i18n}>
      <FluentProvider theme={DEFAULT_THEMES[mode]} className={atmosphere[mode]}>
        <InstanceView instance={bridge.instance} />
      </FluentProvider>
    </I18nextProvider>
  );
}

/** Light, dark or high contrast as Windows says, in the deployment's color. */
export function ThemeRoot({ children }: { children: ReactNode }) {
  const mode = useThemeMode();
  const config = useClientConfig();
  const primary = primaryFromConfig(config.data);
  const themes = useMemo(() => createThemes(primary), [primary]);
  const atmosphere = useAtmosphereStyles();
  return (
    <FluentProvider theme={themes[mode]} className={atmosphere[mode]}>
      {children}
      <LinkToaster />
    </FluentProvider>
  );
}
