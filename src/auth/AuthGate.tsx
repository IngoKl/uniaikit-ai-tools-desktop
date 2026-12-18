/**
 * Shows the sign-in screen until the device holds a grant the server
 * accepts, then the app. Also applies the person's language from `/me`.
 */
import { Spinner } from "@fluentui/react-components";
import { type ReactNode, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { isApiError } from "@/api/errors";
import { ErrorState } from "@/components/ErrorState";
import { isLocale } from "@/i18n";
import { AccessRefusedView, isAccessRefused } from "./AccessRefusedView";
import { SignInView } from "./SignInView";
import { useHasSession, useMe } from "./session";

export function AuthGate({ children }: { children: ReactNode }) {
  const { t, i18n } = useTranslation();
  const session = useHasSession();
  const me = useMe(session.data === true);
  const locale = me.data?.user.locale;

  useEffect(() => {
    if (isLocale(locale) && i18n.language !== locale) void i18n.changeLanguage(locale);
  }, [locale, i18n]);

  if (session.isPending) return <Spinner label={t("app.loading")} />;
  if (session.data !== true) return <SignInView />;
  if (me.isPending) return <Spinner label={t("app.loading")} />;
  if (me.isError) {
    if (isApiError(me.error) && me.error.isUnauthorized) return <SignInView expired />;
    if (isApiError(me.error) && isAccessRefused(me.error)) {
      return <AccessRefusedView error={me.error} onRetry={() => void me.refetch()} />;
    }
    return <ErrorState error={me.error} onRetry={() => void me.refetch()} />;
  }
  return <>{children}</>;
}
