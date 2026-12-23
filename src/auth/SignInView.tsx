import {
  Body1,
  Button,
  Caption1,
  MessageBar,
  MessageBarBody,
  makeStyles,
  Spinner,
  tokens,
} from "@fluentui/react-components";
import { PersonRegular } from "@fluentui/react-icons";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useServices } from "@/app/services";
import { InstanceSwitchDialog } from "@/features/instance/InstanceSwitchDialog";
import { errorMessage, signInErrorMessage } from "@/lib/errorMessage";
import { instanceHost } from "@/platform/instanceAddress";
import { AuthPage } from "./AuthPage";
import { useClientConfig, useHasSession, useSignIn, useSignOutError } from "./session";

const useStyles = makeStyles({
  muted: { color: tokens.colorNeutralForeground3 },
  instance: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalXS,
    color: tokens.colorNeutralForeground3,
  },
});

export interface SignInViewProps {
  /** The platform no longer accepts this device's sign-in. */
  expired?: boolean;
  /** The person's app waits behind this page. */
  openWork?: boolean;
}

export function SignInView({ expired = false, openWork = false }: SignInViewProps) {
  const styles = useStyles();
  const { t } = useTranslation();
  const { appInfo, bridge } = useServices();
  const config = useClientConfig();
  const signIn = useSignIn();
  const session = useHasSession();
  const signOutError = useSignOutError();
  // The sign-in kept on this PC could not be read, or not deleted at the last sign-out.
  const storeError = session.error ?? signOutError;
  const host = instanceHost(appInfo.platformUrl);
  const platform = config.data?.platform_name ?? host;
  const [switching, setSwitching] = useState(false);

  return (
    <AuthPage
      title={t("auth.welcomeTitle")}
      footer={
        <>
          <div className={styles.instance}>
            <Caption1>{t("instance.signInInstance", { host })}</Caption1>
            {!appInfo.instanceLocked && (
              <Button
                appearance="transparent"
                size="small"
                aria-label={t("instance.change")}
                onClick={() => setSwitching(true)}
              >
                {t("instance.changeShort")}
              </Button>
            )}
          </div>
          <InstanceSwitchDialog
            open={switching}
            onClose={() => setSwitching(false)}
            currentName={platform}
          />
        </>
      }
    >
      {expired && (
        <MessageBar intent="warning">
          <MessageBarBody>
            {t("errors.unauthorized")} {openWork && t("auth.openWork")}
          </MessageBarBody>
        </MessageBar>
      )}
      {storeError !== null && (
        <MessageBar intent="error" role="alert">
          <MessageBarBody>{errorMessage(t, storeError)}</MessageBarBody>
        </MessageBar>
      )}
      <Body1>{t("auth.welcomeBody")}</Body1>
      <Caption1 className={styles.muted}>{t("auth.dataFlow", { platform })}</Caption1>
      {signIn.isError && (
        <MessageBar intent="error" role="alert">
          <MessageBarBody>{signInErrorMessage(t, signIn.error)}</MessageBarBody>
        </MessageBar>
      )}
      {signIn.isPending ? (
        <>
          <Spinner size="small" label={t("auth.signingIn")} />
          <Button size="large" onClick={() => void bridge.auth.cancelSignIn()}>
            {t("auth.cancel")}
          </Button>
        </>
      ) : (
        <Button
          appearance="primary"
          size="large"
          icon={<PersonRegular />}
          onClick={() => signIn.mutate()}
        >
          {t("auth.signIn")}
        </Button>
      )}
    </AuthPage>
  );
}
