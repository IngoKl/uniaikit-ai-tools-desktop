/**
 * Einstellungen → Benachrichtigungen, the inbox's part: toasts for new
 * messages on or off, and per kind. Kept in the local store
 * (`settings.inbox_toasts`, `settings.inbox_muted_kinds`); the core's
 * poller reads them before it raises a toast. E-mail copies stay on the web.
 */
import {
  Button,
  Caption1,
  Checkbox,
  makeStyles,
  Switch,
  Text,
  tokens,
} from "@fluentui/react-components";
import { GlobeRegular } from "@fluentui/react-icons";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { queryKeys } from "@/app/queryClient";
import { useServices } from "@/app/services";
import { useClientConfig } from "@/auth/session";
import { localStoreErrorMessage } from "@/lib/errorMessage";
import { STORE_KEYS } from "@/platform/bridge";
import { useInboxList } from "./inbox";

/** The web's notification settings, under the platform's path prefix. */
const WEB_EMAIL_SETTINGS = "user/settings/#benachrichtigungen";

const useStyles = makeStyles({
  root: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalS },
  fieldset: {
    border: "none",
    margin: 0,
    padding: 0,
    display: "flex",
    flexDirection: "column",
  },
  legend: { padding: 0, marginBottom: tokens.spacingVerticalXS },
  muted: { color: tokens.colorNeutralForeground3 },
  action: { alignSelf: "flex-start" },
});

/** A value of the local store with its default; `parse` drops a malformed one. */
function useLocalSetting<T>(key: string, parse: (raw: unknown) => T) {
  const { bridge } = useServices();
  const queryClient = useQueryClient();
  const queryKey = queryKeys.localStore(key);
  const query = useQuery({
    queryKey,
    queryFn: async () => parse(await bridge.store.get(key)),
    staleTime: Number.POSITIVE_INFINITY,
  });
  const mutation = useMutation({
    mutationFn: (value: T) => bridge.store.set(key, value),
    onSuccess: (_, value) => queryClient.setQueryData(queryKey, value),
  });
  return { query, mutation };
}

const parseOn = (raw: unknown) => raw !== false;
const parseKinds = (raw: unknown): string[] =>
  Array.isArray(raw) ? raw.filter((kind): kind is string => typeof kind === "string") : [];

export function webEmailSettingsUrl(webUrl: string): string {
  return `${webUrl.replace(/\/+$/, "")}/${WEB_EMAIL_SETTINGS}`;
}

/** `notificationsOn`: the general switch; with it off, nothing here applies. */
export function InboxNotificationSettings({ notificationsOn }: { notificationsOn: boolean }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const { bridge, appInfo } = useServices();
  const config = useClientConfig();
  const toasts = useLocalSetting(STORE_KEYS.inboxToasts, parseOn);
  const muted = useLocalSetting(STORE_KEYS.inboxMutedKinds, parseKinds);
  // The kinds and their labels come from the server, in the web's order.
  const list = useInboxList({ kind: null, unread: false });
  const kinds = list.data?.pages[0]?.kinds ?? [];
  const toastsOn = toasts.query.data ?? true;
  const mutedKinds = muted.query.data ?? [];
  const webUrl = config.data?.web_url ?? appInfo.platformUrl;
  const failed = toasts.mutation.error ?? muted.mutation.error;

  // While a value is loading or saving, the controls stay focusable and
  // ignore input: disabling them would drop the keyboard focus.
  const toggleToasts = (on: boolean) => {
    if (toasts.query.isPending || toasts.mutation.isPending) return;
    toasts.mutation.mutate(on);
  };
  const toggleKind = (kind: string, on: boolean) => {
    if (muted.query.isPending || muted.mutation.isPending) return;
    const rest = mutedKinds.filter((id) => id !== kind);
    muted.mutation.mutate(on ? rest : [...rest, kind]);
  };

  return (
    <div className={styles.root}>
      <Switch
        label={t("inbox.settings.toasts")}
        aria-describedby="inbox-toasts-hint"
        checked={notificationsOn && toastsOn}
        disabled={!notificationsOn}
        onChange={(_, data) => toggleToasts(data.checked)}
      />
      <Caption1 id="inbox-toasts-hint" className={styles.muted}>
        {notificationsOn ? t("inbox.settings.toastsHint") : t("inbox.settings.offHint")}
      </Caption1>
      {kinds.length > 0 && (
        <fieldset className={styles.fieldset} disabled={!notificationsOn || !toastsOn}>
          <legend className={styles.legend}>
            <Text>{t("inbox.settings.kindsLegend")}</Text>
          </legend>
          {kinds.map((kind) => (
            <Checkbox
              key={kind.id}
              label={kind.label}
              checked={!mutedKinds.includes(kind.id)}
              disabled={!notificationsOn || !toastsOn}
              onChange={(_, data) => toggleKind(kind.id, data.checked === true)}
            />
          ))}
        </fieldset>
      )}
      {list.isError && (
        <Caption1 className={styles.muted}>{t("inbox.settings.kindsFailed")}</Caption1>
      )}
      {failed && <Text role="alert">{localStoreErrorMessage(t, failed)}</Text>}
      {webUrl !== null && (
        <>
          <Button
            className={styles.action}
            icon={<GlobeRegular />}
            aria-describedby="inbox-email-hint"
            onClick={() => void bridge.openExternal(webEmailSettingsUrl(webUrl)).catch(() => {})}
          >
            {t("inbox.settings.email")}
          </Button>
          <Caption1 id="inbox-email-hint" className={styles.muted}>
            {t("inbox.settings.emailHint")}
          </Caption1>
        </>
      )}
    </div>
  );
}
