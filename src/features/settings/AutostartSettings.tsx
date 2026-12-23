/**
 * Einstellungen → Autostart: whether Windows starts the app, hidden in the
 * tray. Windows keeps this setting and can change it in its own settings, so
 * every visit asks for it again, with or without a network.
 */
import { Caption1, makeStyles, Subtitle2, Switch, Text, tokens } from "@fluentui/react-components";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { queryKeys } from "@/app/queryClient";
import { useServices } from "@/app/services";
import { Surface } from "@/components/Surface";
import { localStoreErrorMessage } from "@/lib/errorMessage";

const useStyles = makeStyles({
  muted: { color: tokens.colorNeutralForeground3 },
});

export function AutostartSettings() {
  const styles = useStyles();
  const { t } = useTranslation();
  const { bridge } = useServices();
  const queryClient = useQueryClient();
  const state = useQuery({
    queryKey: queryKeys.autostart,
    queryFn: () => bridge.autostart.isOn(),
    staleTime: 0,
    networkMode: "always",
  });
  const change = useMutation({
    mutationFn: (on: boolean) => bridge.autostart.set(on),
    networkMode: "always",
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.autostart }),
  });

  return (
    <Surface compact aria-labelledby="settings-autostart">
      <Subtitle2 id="settings-autostart">{t("settings.autostart")}</Subtitle2>
      <Switch
        label={t("settings.autostartSwitch")}
        aria-describedby="settings-autostart-hint"
        checked={state.data ?? false}
        // Stays focusable while loading or saving; input is ignored meanwhile.
        onChange={(_, data) => {
          if (state.isPending || change.isPending) return;
          change.mutate(data.checked);
        }}
      />
      <Caption1 id="settings-autostart-hint" className={styles.muted}>
        {t("settings.autostartHint")}
      </Caption1>
      {change.isError && <Text role="alert">{localStoreErrorMessage(t, change.error)}</Text>}
    </Surface>
  );
}
