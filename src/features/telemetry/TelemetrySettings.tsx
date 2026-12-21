/** Einstellungen → Nutzungsdaten: the switch for the pseudonymous usage reports. */
import { Caption1, makeStyles, Subtitle2, Switch, Text, tokens } from "@fluentui/react-components";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { Surface } from "@/components/Surface";
import { localStoreErrorMessage } from "@/lib/errorMessage";
import {
  type ConsentRecord,
  useConsentRecord,
  useTelemetryConsent,
  useTelemetryOffered,
} from "./telemetry";

const useStyles = makeStyles({
  muted: { color: tokens.colorNeutralForeground3 },
});

/** „Zugestimmt am 5. Dez. 2026, 15:12 · Fassung 2026-12-21 des Einwilligungstextes“. */
function recordText(t: TFunction, locale: string, record: ConsentRecord): string {
  const date = new Date(record.at);
  const when = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(
    date,
  );
  const answer = t(`telemetry.consent.${record.answer}`, { date: when });
  return record.text_version === null
    ? answer
    : `${answer} · ${t("telemetry.consent.version", { version: record.text_version })}`;
}

export function TelemetrySettings() {
  const styles = useStyles();
  const { t, i18n } = useTranslation();
  const record = useConsentRecord();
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
      {record.data != null && (
        <Caption1 id="settings-telemetry-record" className={styles.muted}>
          {recordText(t, i18n.language, record.data)}
        </Caption1>
      )}
      {mutation.isError && <Text role="alert">{localStoreErrorMessage(t, mutation.error)}</Text>}
    </Surface>
  );
}
