/**
 * The agent pill window's provider stack: the main window's services and
 * theme (on a transparent page), no router. It never signs in itself; the
 * core registers the shortcut only for a signed-in person on a platform
 * that offers the agent, so the notices below are the rare case.
 */
import { FluentProvider, MessageBar, MessageBarBody } from "@fluentui/react-components";
import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { type ReactNode, useEffect, useMemo } from "react";
import { I18nextProvider, useTranslation } from "react-i18next";
import { isApiError } from "@/api/errors";
import { primaryFromConfig } from "@/app/brand";
import { type Services, ServicesProvider, useServices } from "@/app/services";
import { createThemes, useThemeMode } from "@/app/theme";
import { useClientConfig, useHasSession, useMe } from "@/auth/session";
import { isLocale } from "@/i18n";
import { errorMessage } from "@/lib/errorMessage";
import { AgentPill } from "./AgentPill";

export interface AgentPillAppProps {
  services: Services;
  queryClient: QueryClient;
}

export function AgentPillApp({ services, queryClient }: AgentPillAppProps) {
  return (
    <I18nextProvider i18n={services.i18n}>
      <QueryClientProvider client={queryClient}>
        <ServicesProvider services={services}>
          <PillTheme>
            <PillGate>
              <AgentPill />
            </PillGate>
          </PillTheme>
        </ServicesProvider>
      </QueryClientProvider>
    </I18nextProvider>
  );
}

/** The instance's color and Windows' mode; the page stays transparent around the pill. */
function PillTheme({ children }: { children: ReactNode }) {
  const mode = useThemeMode();
  const config = useClientConfig();
  const primary = primaryFromConfig(config.data);
  const themes = useMemo(() => createThemes(primary), [primary]);
  return (
    <FluentProvider theme={themes[mode]} style={{ background: "transparent", height: "100%" }}>
      {children}
    </FluentProvider>
  );
}

function PillGate({ children }: { children: ReactNode }) {
  const { t, i18n } = useTranslation();
  const { bridge } = useServices();
  const session = useHasSession();
  const me = useMe(session.data === true);
  const config = useClientConfig();
  const locale = me.data?.user.locale;
  const { isError: configFailed, refetch: loadConfig } = config;

  // The pill has no room for a retry button: shown again, it asks again.
  useEffect(
    () =>
      bridge.agentPill.onShown(() => {
        if (configFailed) void loadConfig();
      }),
    [bridge, configFailed, loadConfig],
  );
  useEffect(() => {
    if (isLocale(locale) && i18n.language !== locale) void i18n.changeLanguage(locale);
  }, [locale, i18n]);
  useEffect(() => {
    document.title = t("desktopAgent.title");
  }, [t]);

  const notice = (text: string) => (
    <MessageBar intent="info">
      <MessageBarBody>{text}</MessageBarBody>
    </MessageBar>
  );
  if (session.isPending || (session.data === true && (me.isPending || config.isPending))) {
    return null;
  }
  if (session.data !== true || (isApiError(me.error) && me.error.isUnauthorized)) {
    return notice(t("desktopAgent.signedOut"));
  }
  // Not loaded is not the same as switched off.
  if (config.data === undefined) return notice(errorMessage(t, config.error));
  if (config.data.features.computer_use !== true) return notice(t("desktopAgent.off"));
  return <>{children}</>;
}
