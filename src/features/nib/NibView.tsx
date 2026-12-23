/**
 * Nib in the app: the chat, or its settings pane
 * (`?pane=settings`, linked from Einstellungen). The profile decides what
 * shows: refused for the site (`403 nib_disabled`), switched off by the
 * person (the settings pane offers to switch it on again), or on.
 */
import {
  Button,
  MessageBar,
  MessageBarActions,
  MessageBarBody,
  makeStyles,
  Spinner,
  tokens,
} from "@fluentui/react-components";
import { useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { isApiError } from "@/api/errors";
import { ErrorState } from "@/components/ErrorState";
import { PageHeader } from "@/components/PageHeader";
import { errorMessage } from "@/lib/errorMessage";
import { NibChat } from "./NibChat";
import { NibSettings } from "./NibSettings";
import { useNibProfile, useUpdateNibSettings } from "./nib";

export type NibPane = "chat" | "settings";

const useStyles = makeStyles({
  root: {
    height: "100%",
    minHeight: 0,
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalM,
  },
});

export function NibView({ pane = "chat" }: { pane?: NibPane }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const profile = useNibProfile();
  const update = useUpdateNibSettings();
  const show = (next: NibPane) =>
    void navigate({ to: "/nib", search: next === "settings" ? { pane: "settings" } : {} });

  if (profile.isPending) return <Spinner label={t("app.loading")} />;
  // Refused (Nib not offered in the app): the server's sentence, nothing to retry.
  const refused = isApiError(profile.error) && profile.error.status === 403;
  if (refused || profile.data === undefined) {
    return (
      <div className={styles.root}>
        <PageHeader title={t("nav.nib")} />
        {refused ? (
          <MessageBar intent="info">
            <MessageBarBody>{errorMessage(t, profile.error)}</MessageBarBody>
          </MessageBar>
        ) : (
          <ErrorState error={profile.error} onRetry={() => void profile.refetch()} />
        )}
      </div>
    );
  }

  const nib = profile.data;
  if (pane === "settings") return <NibSettings profile={nib} onBack={() => show("chat")} />;

  if (!nib.active) {
    const name = nib.display_name || "Nib";
    return (
      <div className={styles.root}>
        <PageHeader title={name} />
        <MessageBar intent="info" layout="multiline">
          <MessageBarBody>
            {nib.enabled ? t("nib.inactive", { name }) : t("nib.switchedOff", { name })}
          </MessageBarBody>
          <MessageBarActions>
            {!nib.enabled && (
              <Button
                appearance="primary"
                disabledFocusable={update.isPending}
                onClick={() => update.mutate({ nib_enabled: true })}
              >
                {t("nib.switchOn", { name })}
              </Button>
            )}
            <Button onClick={() => show("settings")}>{t("nib.settingsLink")}</Button>
          </MessageBarActions>
        </MessageBar>
        {update.isError && (
          <MessageBar intent="error" role="alert">
            <MessageBarBody>{errorMessage(t, update.error)}</MessageBarBody>
          </MessageBar>
        )}
      </div>
    );
  }

  return (
    <div className={styles.root}>
      <NibChat profile={nib} onOpenSettings={() => show("settings")} />
    </div>
  );
}
