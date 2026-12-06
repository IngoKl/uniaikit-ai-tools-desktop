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
import { fonts } from "@/app/theme";
import { Surface } from "@/components/Surface";
import { InstanceSwitchDialog } from "@/features/instance/InstanceSwitchDialog";
import { errorMessage } from "@/lib/errorMessage";
import { instanceHost } from "@/platform/instanceAddress";
import { useClientConfig, useSignIn } from "./session";

const useStyles = makeStyles({
  root: {
    minHeight: "100vh",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: tokens.spacingVerticalXL,
    padding: tokens.spacingHorizontalXL,
    boxSizing: "border-box",
    backgroundColor: tokens.colorNeutralBackground2,
  },
  wordmark: {
    fontFamily: fonts.logo,
    fontSize: "1.75rem",
    fontWeight: 600,
    letterSpacing: "-0.02em",
    fontVariationSettings: '"opsz" 28, "SOFT" 50',
    color: tokens.colorNeutralForeground1,
  },
  card: { width: "100%", maxWidth: "440px", boxSizing: "border-box" },
  title: {
    margin: 0,
    fontFamily: fonts.display,
    fontWeight: 400,
    fontSize: "2rem",
    lineHeight: 1.15,
    letterSpacing: "-0.015em",
  },
  muted: { color: tokens.colorNeutralForeground3 },
  instance: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalXS,
    color: tokens.colorNeutralForeground3,
  },
});

export function SignInView({ expired = false }: { expired?: boolean }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const { appInfo } = useServices();
  const config = useClientConfig();
  const signIn = useSignIn();
  const host = instanceHost(appInfo.platformUrl);
  const platform = config.data?.platform_name ?? host;
  const [switching, setSwitching] = useState(false);

  return (
    <main className={styles.root}>
      <span className={styles.wordmark} aria-hidden>
        {t("app.name")}
      </span>
      <Surface as="div" className={styles.card}>
        <h1 className={styles.title}>{t("auth.welcomeTitle")}</h1>
        {expired && (
          <MessageBar intent="warning">
            <MessageBarBody>{t("errors.unauthorized")}</MessageBarBody>
          </MessageBar>
        )}
        <Body1>{t("auth.welcomeBody")}</Body1>
        <Caption1 className={styles.muted}>{t("auth.dataFlow", { platform })}</Caption1>
        {signIn.isError && (
          <MessageBar intent="error" role="alert">
            <MessageBarBody>{errorMessage(t, signIn.error)}</MessageBarBody>
          </MessageBar>
        )}
        {signIn.isPending ? (
          <Spinner size="small" label={t("auth.signingIn")} />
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
      </Surface>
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
    </main>
  );
}
