/**
 * Decides what the main window shows: the sign-in screen until the device
 * holds a grant the server accepts, then the app. Also applies the person's
 * language from `/me`.
 *
 * The app holds open texts, forms and runs, so it goes only when it must:
 *
 * - `/me` is asked again all the time (on focus, after every run). A failed
 *   answer replaces the app only while nothing was ever loaded.
 * - An expired sign-in or a refusal covers the app, until the platform
 *   answers otherwise. It stays mounted out of sight, so the same person
 *   finds everything as they left it. A refusal can be put aside to save
 *   open work: the person is still signed in.
 * - A sign-out ends it, and so does another account signing in: that one
 *   starts on the first view, with nothing of what was loaded before.
 */
import { PortalMountNodeProvider, Spinner } from "@fluentui/react-components";
import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ErrorState } from "@/components/ErrorState";
import { isLocale } from "@/i18n";
import { AccessRefusedView } from "./AccessRefusedView";
import { SignInView } from "./SignInView";
import { isAppData, isRefusal, useHasSession, useMe } from "./session";

export interface AuthGateProps {
  children: ReactNode;
  /** The person the app was open for is gone; the next one starts on the first view. */
  onAccountLeft: () => void;
}

export function AuthGate({ children, onAccountLeft }: AuthGateProps) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const session = useHasSession();
  const me = useMe(session.data === true);
  const locale = me.data?.user.locale;
  // Whose app is mounted, and whose it should be. After a new sign-in nobody
  // is known until `/me` answers; until then the app waits behind its cover.
  const [account, setAccount] = useState<string | null>(null);
  const person = session.data === false ? null : (me.data?.user.id ?? account);
  const refusal = isRefusal(me.error) ? me.error : null;
  // The code of the refusal the person put aside.
  const [putAside, setPutAside] = useState<string | null>(null);

  useEffect(() => {
    if (isLocale(locale) && i18n.language !== locale) void i18n.changeLanguage(locale);
  }, [locale, i18n]);

  useEffect(() => {
    if (person === account) return;
    if (account !== null) {
      queryClient.removeQueries({ predicate: isAppData });
      queryClient.getMutationCache().clear();
      onAccountLeft();
    }
    setAccount(person);
  }, [person, account, queryClient, onAccountLeft]);

  // Let in again: what the app asked for meanwhile was refused, and what it
  // loaded before may be out of date.
  const refused = refusal !== null;
  const wasRefused = useRef(false);
  useEffect(() => {
    if (refused) wasRefused.current = true;
    else if (wasRefused.current && me.isSuccess) {
      wasRefused.current = false;
      setPutAside(null);
      void queryClient.invalidateQueries({ predicate: isAppData });
    }
  }, [refused, me.isSuccess, queryClient]);

  const loading = <Spinner label={t("app.loading")} />;
  const retry = () => void me.refetch();
  let cover: ReactNode = null;
  if (session.isPending) cover = loading;
  else if (session.data !== true) cover = <SignInView />;
  else if (refusal?.isUnauthorized) cover = <SignInView expired openWork={account !== null} />;
  else if (refusal !== null && (me.data === undefined || refusal.code !== putAside)) {
    cover = (
      <AccessRefusedView
        error={refusal}
        onRetry={retry}
        retrying={me.isFetching}
        onBack={me.data === undefined ? undefined : () => setPutAside(refusal.code)}
      />
    );
  } else if (me.data === undefined) {
    cover = me.isError ? <ErrorState error={me.error} onRetry={retry} /> : loading;
  } else if (person !== account) cover = loading;

  return (
    <>
      {cover}
      {account !== null && account === person && (
        <CoverableApp covered={cover !== null}>{children}</CoverableApp>
      )}
    </>
  );
}

/**
 * The app of the signed-in person. Covered, it is out of sight with its
 * dialogs and menus: they mount inside it instead of in the page's body.
 */
function CoverableApp({ covered, children }: { covered: boolean; children: ReactNode }) {
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const focused = useRef<Element | null>(null);

  // A layout effect: the cover takes the focus right after it.
  useLayoutEffect(() => {
    if (covered) {
      focused.current = document.activeElement ?? document.body;
      return;
    }
    if (focused.current === null) return;
    if (focused.current instanceof HTMLElement) focused.current.focus();
    focused.current = null;
  }, [covered]);

  return (
    <div ref={setRoot} hidden={covered}>
      {root !== null && <PortalMountNodeProvider value={root}>{children}</PortalMountNodeProvider>}
    </div>
  );
}
