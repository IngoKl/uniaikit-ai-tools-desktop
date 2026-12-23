/**
 * The platform knows the person but will not let this app in: the account
 * may not use the desktop app or is deactivated (403), or this version is
 * too old (426). Retrying the same request does not help, so the view
 * offers what does: a new version, or signing in with another account.
 */
import { Body1, Button, Caption1, makeStyles, tokens } from "@fluentui/react-components";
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

/** Whether `/me` failed in a way only this view can help with. */
export function isAccessRefused(error: ApiError): boolean {
  return error.status === 403 || error.isClientOutdated;
}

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

export function AccessRefusedView({ error, onRetry }: { error: ApiError; onRetry: () => void }) {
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
          <Button appearance="primary" onClick={onRetry}>
            {t("errors.retry")}
          </Button>
        )}
        <Button icon={<SignOutRegular />} disabled={signingOut} onClick={() => void signOut()}>
          {t("auth.refused.otherAccount")}
        </Button>
      </div>
    </AuthPage>
  );
}
