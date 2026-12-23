/**
 * The platform knows the person but will not let this app in: the account
 * may not use the desktop app or is deactivated (403), or this version is
 * too old (426). Retrying the same request does not help, so the view
 * offers what does: a new version, or signing in with another account.
 *
 * The person is still signed in. When the app was open already, they can go
 * back to it and save their work first; the platform keeps refusing there.
 */
import { Body1, Button, Caption1, makeStyles, Spinner, tokens } from "@fluentui/react-components";
import { ArrowDownloadRegular, SignOutRegular } from "@fluentui/react-icons";
import { useTranslation } from "react-i18next";
import type { ApiError } from "@/api/errors";
import { useServices } from "@/app/services";
import { useOpenExternal } from "@/components/OpenLink";
import { useGuardedSignOut } from "@/features/editor/UnsavedGuard";
import { errorMessage } from "@/lib/errorMessage";
import { AuthPage } from "./AuthPage";

const useStyles = makeStyles({
  muted: { color: tokens.colorNeutralForeground3 },
  actions: { display: "flex", flexWrap: "wrap", gap: tokens.spacingHorizontalS },
});

/** The server's download address for a new version, if it is a web address. */
export function downloadUrlOf(error: ApiError): string | null {
  const url = error.extra.download_url;
  if (typeof url !== "string") return null;
  try {
    const { protocol } = new URL(url);
    return protocol === "https:" || protocol === "http:" ? url : null;
  } catch {
    return null;
  }
}

export interface AccessRefusedViewProps {
  error: ApiError;
  onRetry: () => void;
  retrying: boolean;
  /** Back to the app that waits behind this page, if one does. */
  onBack: (() => void) | undefined;
}

export function AccessRefusedView({ error, onRetry, retrying, onBack }: AccessRefusedViewProps) {
  const styles = useStyles();
  const { t } = useTranslation();
  const { appInfo } = useServices();
  const openLink = useOpenExternal();
  const { signOut, isPending: signingOut } = useGuardedSignOut();
  const outdated = error.isClientOutdated;
  const downloadUrl = outdated ? downloadUrlOf(error) : null;
  const minVersion = error.extra.min_client_version;

  return (
    <AuthPage title={outdated ? t("auth.refused.outdatedTitle") : t("auth.refused.title")}>
      <Body1 role="alert">{errorMessage(t, error)}</Body1>
      {outdated && typeof minVersion === "string" && (
        <Caption1 className={styles.muted}>
          {t("auth.refused.versions", { required: minVersion, current: appInfo.version })}
        </Caption1>
      )}
      {onBack !== undefined && <Body1>{t("auth.refused.openWork")}</Body1>}
      <div className={styles.actions}>
        {downloadUrl !== null && (
          <Button
            appearance="primary"
            icon={<ArrowDownloadRegular />}
            onClick={() => openLink(downloadUrl)}
          >
            {t("auth.refused.download")}
          </Button>
        )}
        {!outdated && (
          <Button
            appearance="primary"
            disabledFocusable={retrying}
            onClick={onRetry}
            {...(retrying && { icon: <Spinner size="tiny" /> })}
          >
            {t("errors.retry")}
          </Button>
        )}
        <Button icon={<SignOutRegular />} disabled={signingOut} onClick={() => void signOut()}>
          {t("auth.refused.otherAccount")}
        </Button>
        {onBack !== undefined && <Button onClick={onBack}>{t("auth.refused.back")}</Button>}
      </div>
    </AuthPage>
  );
}
