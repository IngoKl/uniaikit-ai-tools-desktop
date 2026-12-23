import {
  Accordion,
  AccordionHeader,
  AccordionItem,
  AccordionPanel,
  Body1,
  Button,
  Caption1,
  makeStyles,
  Subtitle2,
  Switch,
  Text,
  tokens,
} from "@fluentui/react-components";
import {
  ArrowSwapRegular,
  DocumentTextRegular,
  MicRegular,
  SignOutRegular,
} from "@fluentui/react-icons";
import { useMutation } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useNotificationsSetting } from "@/app/appEvents";
import { useServices } from "@/app/services";
import { useClientConfig, useMe } from "@/auth/session";
import { PageHeader } from "@/components/PageHeader";
import { Surface } from "@/components/Surface";
import { DesktopAgentSettings } from "@/features/desktopAgent/DesktopAgentSettings";
import { useGuardedSignOut } from "@/features/editor/UnsavedGuard";
import { InboxNotificationSettings } from "@/features/inbox/InboxNotificationSettings";
import { InstanceSwitchDialog } from "@/features/instance/InstanceSwitchDialog";
import { NibSettingsLink } from "@/features/nib/NibSettingsLink";
import { QuickBarSettings } from "@/features/quickBar/QuickBarSettings";
import { TelemetrySettings } from "@/features/telemetry/TelemetrySettings";
import { localStoreErrorMessage } from "@/lib/errorMessage";
import { instanceHost } from "@/platform/instanceAddress";
import { AutostartSettings } from "./AutostartSettings";
import { RemindersSettings } from "./RemindersSettings";
import { THIRD_PARTY_NOTICES } from "./thirdPartyNotices";
import { UpdateSettings } from "./UpdateSettings";

const useStyles = makeStyles({
  root: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalL,
    maxWidth: "640px",
  },
  muted: { color: tokens.colorNeutralForeground3 },
  action: { alignSelf: "flex-start" },
  notices: {
    margin: 0,
    paddingLeft: tokens.spacingHorizontalL,
    display: "grid",
    gap: tokens.spacingVerticalXXS,
  },
});

export function SettingsView() {
  const styles = useStyles();
  const { t } = useTranslation();
  const { appInfo, bridge } = useServices();
  // A file on this computer: it opens without a network too.
  const openNotices = useMutation({
    mutationFn: () => bridge.openNotices(),
    networkMode: "always",
  });
  const me = useMe();
  const { signOut } = useGuardedSignOut();
  const config = useClientConfig();
  const [switching, setSwitching] = useState(false);
  const notifications = useNotificationsSetting();
  const navigate = useNavigate();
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
        <Button className={styles.action} icon={<SignOutRegular />} onClick={() => void signOut()}>
          {t("auth.signOut")}
        </Button>
      </Surface>
      <Surface compact aria-labelledby="settings-notifications">
        <Subtitle2 id="settings-notifications">{t("settings.notifications")}</Subtitle2>
        <Switch
          label={t("settings.notifications")}
          aria-describedby="settings-notifications-hint"
          checked={notifications.query.data ?? true}
          // Stays focusable while loading or saving; input is ignored meanwhile.
          onChange={(_, data) => {
            if (notifications.query.isPending || notifications.mutation.isPending) return;
            notifications.mutation.mutate(data.checked);
          }}
        />
        <Caption1 id="settings-notifications-hint" className={styles.muted}>
          {t("settings.notificationsHint")}
        </Caption1>
        {notifications.mutation.isError && (
          <Text role="alert">{localStoreErrorMessage(t, notifications.mutation.error)}</Text>
        )}
        {config.data?.features.inbox === true && (
          <InboxNotificationSettings notificationsOn={notifications.query.data ?? true} />
        )}
      </Surface>
      <RemindersSettings />
      <AutostartSettings />
      <QuickBarSettings />
      <DesktopAgentSettings />
      <Surface compact aria-labelledby="settings-dictation">
        <Subtitle2 id="settings-dictation">{t("dictation.title")}</Subtitle2>
        <Caption1 id="settings-dictation-hint" className={styles.muted}>
          {t("dictation.settingsHint")}
        </Caption1>
        <Button
          className={styles.action}
          icon={<MicRegular />}
          aria-describedby="settings-dictation-hint"
          onClick={() => void navigate({ to: "/settings/dictation" })}
        >
          {t("dictation.settingsLink")}
        </Button>
      </Surface>
      <NibSettingsLink />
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
      <UpdateSettings />
      <TelemetrySettings />
      <Surface compact aria-labelledby="settings-about">
        <Subtitle2 id="settings-about">{t("settings.about")}</Subtitle2>
        <Caption1 className={styles.muted}>
          {t("settings.version", { version: appInfo.version, platform: appInfo.platformUrl })}
        </Caption1>
        <Accordion collapsible>
          <AccordionItem value="notices">
            <AccordionHeader size="small">{t("settings.notices")}</AccordionHeader>
            <AccordionPanel>
              <ul className={styles.notices}>
                {THIRD_PARTY_NOTICES.map((notice) => (
                  <li key={notice.name}>
                    <Caption1>
                      {t("settings.notice", {
                        name: notice.name,
                        by: notice.by,
                        license: notice.license,
                      })}
                    </Caption1>
                  </li>
                ))}
              </ul>
            </AccordionPanel>
          </AccordionItem>
        </Accordion>
        <Caption1 id="settings-licenses-hint" className={styles.muted}>
          {t("settings.licensesHint")}
        </Caption1>
        <Button
          className={styles.action}
          icon={<DocumentTextRegular />}
          aria-describedby="settings-licenses-hint"
          onClick={() => openNotices.mutate()}
        >
          {t("settings.openLicenses")}
        </Button>
        {openNotices.isError && <Text role="alert">{t("settings.openLicensesFailed")}</Text>}
      </Surface>
    </div>
  );
}
