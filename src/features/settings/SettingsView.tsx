import { Body1, Button, Caption1, makeStyles, Subtitle2, tokens } from "@fluentui/react-components";
import { ArrowSwapRegular, SignOutRegular } from "@fluentui/react-icons";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useServices } from "@/app/services";
import { useClientConfig, useMe, useSignOut } from "@/auth/session";
import { PageHeader } from "@/components/PageHeader";
import { Surface } from "@/components/Surface";
import { InstanceSwitchDialog } from "@/features/instance/InstanceSwitchDialog";
import { instanceHost } from "@/platform/instanceAddress";

const useStyles = makeStyles({
  root: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalL,
    maxWidth: "640px",
  },
  muted: { color: tokens.colorNeutralForeground3 },
  action: { alignSelf: "flex-start" },
});

export function SettingsView() {
  const styles = useStyles();
  const { t } = useTranslation();
  const { appInfo } = useServices();
  const me = useMe();
  const signOut = useSignOut();
  const config = useClientConfig();
  const [switching, setSwitching] = useState(false);
  const host = instanceHost(appInfo.platformUrl);
  const platformName = config.data?.platform_name ?? host;

  return (
    <div className={styles.root}>
      <PageHeader title={t("nav.settings")} />
      <Surface compact aria-labelledby="settings-account">
        <Subtitle2 id="settings-account">{t("settings.account")}</Subtitle2>
        {me.data && <Body1>{me.data.user.display_name}</Body1>}
        {me.data?.device && (
          <Caption1 className={styles.muted}>
            {t("settings.device", { name: me.data.device.name })}
          </Caption1>
        )}
        <Button
          className={styles.action}
          icon={<SignOutRegular />}
          onClick={() => signOut.mutate()}
        >
          {t("auth.signOut")}
        </Button>
      </Surface>
      <Surface compact aria-labelledby="settings-instance">
        <Subtitle2 id="settings-instance">{t("instance.current")}</Subtitle2>
        <Body1>{t("instance.currentValue", { name: platformName, host })}</Body1>
        {appInfo.instanceLocked ? (
          <Caption1 className={styles.muted}>{t("instance.locked", { host })}</Caption1>
        ) : (
          <>
            <Button
              className={styles.action}
              icon={<ArrowSwapRegular />}
              onClick={() => setSwitching(true)}
            >
              {t("instance.change")}
            </Button>
            <InstanceSwitchDialog
              open={switching}
              onClose={() => setSwitching(false)}
              currentName={platformName}
            />
          </>
        )}
      </Surface>
      <Surface compact aria-labelledby="settings-about">
        <Subtitle2 id="settings-about">{t("settings.about")}</Subtitle2>
        <Caption1 className={styles.muted}>
          {t("settings.version", { version: appInfo.version, platform: appInfo.platformUrl })}
        </Caption1>
      </Surface>
    </div>
  );
}
