/**
 * Shows the sign-in screen until the device holds a grant the server
 * accepts, then the app. Also applies the person's language from `/me`.
 *
 * `/me` is asked again all the time (on focus, after every run). A failed
 * answer replaces the app only while nothing was ever loaded: the app holds
 * open texts, forms and runs that must outlive a moment without the platform.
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
  if (isApiError(me.error) && me.error.isUnauthorized) return <SignInView expired />;
  if (isApiError(me.error) && isAccessRefused(me.error)) {
    return <AccessRefusedView error={me.error} onRetry={() => void me.refetch()} />;
  }
  if (me.data === undefined) {
    if (me.isError) return <ErrorState error={me.error} onRetry={() => void me.refetch()} />;
    return <Spinner label={t("app.loading")} />;
  }
  return <>{children}</>;
}
