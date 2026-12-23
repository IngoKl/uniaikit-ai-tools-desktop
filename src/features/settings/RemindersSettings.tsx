/**
 * Einstellungen → Erinnerungen: one switch for all the core announces
 * (appointments, due flashcards, course deadlines), and the lead time, which
 * only appointments have. Both are kept on this PC in the local store. The
 * section shows while the platform offers any of the three, with or without
 * Nib: with Nib on the desktop an appointment comes as its speech bubble, else
 * as a Windows notification.
 */
import {
  Caption1,
  makeStyles,
  Radio,
  RadioGroup,
  Subtitle2,
  Switch,
  Text,
  tokens,
} from "@fluentui/react-components";
import { useId } from "react";
import { useTranslation } from "react-i18next";
import { useClientConfig } from "@/auth/session";
import { Surface } from "@/components/Surface";
import {
  NIB_PET_REMINDER_MINUTES,
  NIB_PET_REMINDERS_KEY,
  useNibPetReminderMinutes,
  useNibPetSetting,
} from "@/features/nib/nib";
import { localStoreErrorMessage } from "@/lib/errorMessage";

const useStyles = makeStyles({
  muted: { color: tokens.colorNeutralForeground3 },
  fieldset: {
    margin: 0,
    padding: 0,
    border: "none",
    minWidth: 0,
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalXXS,
  },
  legend: { padding: 0, marginBottom: tokens.spacingVerticalXXS },
});

export function RemindersSettings() {
  const styles = useStyles();
  const { t } = useTranslation();
  const reminders = useNibPetSetting(NIB_PET_REMINDERS_KEY, false);
  const lead = useNibPetReminderMinutes();
  const legendId = useId();
  // A switch the server does not send counts as off.
  const features = useClientConfig().data?.features;
  const appointments = features?.calendar_reminders === true;
  const flashcards = features?.flashcards === true;
  const deadlines = features?.courses === true;
  if (!appointments && !flashcards && !deadlines) return null;

  const failed = [reminders.mutation, lead.mutation].find((m) => m.isError);
  const hint = [
    appointments && t("settings.reminders.appointments"),
    flashcards && t("settings.reminders.flashcards"),
    deadlines && t("settings.reminders.deadlines"),
    t("settings.reminders.scope"),
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <Surface compact aria-labelledby="settings-reminders">
      <Subtitle2 id="settings-reminders">{t("settings.reminders.title")}</Subtitle2>
      <Switch
        label={t("settings.reminders.switch")}
        aria-describedby="settings-reminders-hint"
        checked={reminders.on}
        // Stays focusable while loading or saving; input is ignored meanwhile.
        onChange={(_, data) => {
          if (!reminders.ready || reminders.mutation.isPending) return;
          reminders.mutation.mutate(data.checked);
        }}
      />
      <Caption1 id="settings-reminders-hint" className={styles.muted}>
        {hint}
      </Caption1>
      {reminders.on && appointments && (
        <fieldset className={styles.fieldset}>
          <legend id={legendId} className={styles.legend}>
            <Text weight="semibold">{t("settings.reminders.minutes")}</Text>
          </legend>
          <RadioGroup
            layout="horizontal"
            aria-labelledby={legendId}
            value={String(lead.minutes)}
            disabled={!lead.ready}
            onChange={(_, data) => {
              if (!lead.mutation.isPending) lead.mutation.mutate(Number(data.value));
            }}
          >
            {NIB_PET_REMINDER_MINUTES.map((minutes) => (
              <Radio
                key={minutes}
                value={String(minutes)}
                label={t("settings.reminders.minutesOption", { count: minutes })}
              />
            ))}
          </RadioGroup>
        </fieldset>
      )}
      {failed?.isError && <Text role="alert">{localStoreErrorMessage(t, failed.error)}</Text>}
    </Surface>
  );
}
