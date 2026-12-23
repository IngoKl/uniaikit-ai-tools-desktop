/**
 * The quick bar window's provider stack: the main window's services and
 * theme, no router. It never signs in itself; without a session it points
 * to the main window. Whatever it shows, Esc hides it: the window has no
 * title bar of its own.
 */
import { MessageBar, MessageBarBody, Spinner } from "@fluentui/react-components";
import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { type ReactNode, useEffect } from "react";
import { I18nextProvider, useTranslation } from "react-i18next";
import { isApiError } from "@/api/errors";
import { ThemeRoot } from "@/app/App";
import { type Services, ServicesProvider } from "@/app/services";
import { useClientConfig, useHasSession, useMe } from "@/auth/session";
import { ErrorState } from "@/components/ErrorState";
import { isLocale } from "@/i18n";
import type { QuickBarWindow } from "@/platform/quickBar";
import { QuickBar } from "./QuickBar";

export interface QuickBarAppProps {
  services: Services;
  queryClient: QueryClient;
  window: QuickBarWindow;
}

export function QuickBarApp({ services, queryClient, window }: QuickBarAppProps) {
  // On the document, so Esc works while no control has the focus.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // A dropdown or menu that handled Esc itself keeps the window open.
      if (event.key === "Escape" && !event.defaultPrevented) void window.hide();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [window]);

  return (
    <I18nextProvider i18n={services.i18n}>
      <QueryClientProvider client={queryClient}>
        <ServicesProvider services={services}>
          <ThemeRoot>
            <QuickBarGate>
              <QuickBar window={window} />
            </QuickBarGate>
          </ThemeRoot>
        </ServicesProvider>
      </QueryClientProvider>
    </I18nextProvider>
  );
}

function Notice({ children }: { children: ReactNode }) {
  return (
    <MessageBar intent="info" style={{ margin: 16 }}>
      <MessageBarBody>{children}</MessageBarBody>
    </MessageBar>
  );
}

function QuickBarGate({ children }: { children: ReactNode }) {
  const { t, i18n } = useTranslation();
  const session = useHasSession();
  const me = useMe(session.data === true);
  const config = useClientConfig();
  const locale = me.data?.user.locale;

  useEffect(() => {
    if (isLocale(locale) && i18n.language !== locale) void i18n.changeLanguage(locale);
  }, [locale, i18n]);
  useEffect(() => {
    document.title = t("quickBar.title");
  }, [t]);

  if (session.isPending) return <Spinner label={t("app.loading")} />;
  if (session.data !== true || (isApiError(me.error) && me.error.isUnauthorized)) {
    return <Notice>{t("quickBar.signedOut")}</Notice>;
  }
  // As in the main window: an error page only while nothing was ever loaded,
  // so a filled form outlives a later answer that fails.
  for (const query of [me, config]) {
    if (query.data !== undefined) continue;
    if (query.isError) {
      return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
    }
    return <Spinner label={t("app.loading")} />;
  }
  if (config.data?.features.quick_bar !== true) return <Notice>{t("quickBar.off")}</Notice>;
  return <>{children}</>;
}
