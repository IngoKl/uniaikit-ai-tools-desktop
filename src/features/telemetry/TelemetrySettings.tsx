/** Einstellungen → Nutzungsdaten: the switch for the pseudonymous usage reports. */
import { Caption1, makeStyles, Subtitle2, Switch, Text, tokens } from "@fluentui/react-components";
import { useTranslation } from "react-i18next";
import { Surface } from "@/components/Surface";
import { localStoreErrorMessage } from "@/lib/errorMessage";
import { useTelemetryConsent, useTelemetryOffered } from "./telemetry";

const useStyles = makeStyles({
  muted: { color: tokens.colorNeutralForeground3 },
});

export function TelemetrySettings() {
  const styles = useStyles();
  const { t } = useTranslation();
  const offered = useTelemetryOffered();
  const { query, mutation } = useTelemetryConsent();
  if (!offered) return null;

  return (
    <Surface compact aria-labelledby="settings-telemetry">
      <Subtitle2 id="settings-telemetry">{t("telemetry.title")}</Subtitle2>
      <Switch
        label={t("telemetry.switch")}
        aria-describedby="settings-telemetry-hint"
        checked={query.data === true}
        // Stays focusable while loading or saving; input is ignored meanwhile.
        onChange={(_, data) => {
          if (query.isPending || mutation.isPending) return;
          mutation.mutate(data.checked);
        }}
      />
      <Caption1 id="settings-telemetry-hint" className={styles.muted}>
        {t("telemetry.hint")}
      </Caption1>
      {mutation.isError && <Text role="alert">{localStoreErrorMessage(t, mutation.error)}</Text>}
    </Surface>
  );
}
