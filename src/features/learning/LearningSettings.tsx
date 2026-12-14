/**
 * The Lernbegleitung's settings: the learner's switches on the platform
 * (`updateLearningSettings`: paused, the check-in rhythm, the check-in
 * kinds, the reminders), each sent on change as the web's settings buttons
 * do, and one setting of this PC, the mini timer window (local store).
 * Check-ins and reminders the platform switched off are not offered.
 */
import {
  Caption1,
  MessageBar,
  MessageBarBody,
  makeStyles,
  Radio,
  RadioGroup,
  Switch,
  Text,
  tokens,
} from "@fluentui/react-components";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import type { LearningAssistantState, LearningSettingsUpdate } from "@/api/types";
import { queryKeys } from "@/app/queryClient";
import { useServices } from "@/app/services";
import { Surface } from "@/components/Surface";
import { localStoreErrorMessage } from "@/lib/errorMessage";
import { learningErrorMessage, useUpdateLearningSettings } from "./learning";

/** `SETTING_KEY` in `src-tauri/src/mini_timer.rs`: off unless turned on. */
export const MINI_TIMER_KEY = "settings.learning_mini_timer";

const useStyles = makeStyles({
  root: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalL,
    maxWidth: "640px",
  },
  title: { margin: 0, fontSize: tokens.fontSizeBase400, fontWeight: tokens.fontWeightSemibold },
  fieldset: { border: "none", margin: 0, padding: 0, minWidth: 0 },
  legend: { padding: 0, marginBottom: tokens.spacingVerticalXS },
  muted: { color: tokens.colorNeutralForeground3 },
  group: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalXS },
});

/** The local mini timer setting (decision 0007 store, `settings.*`). */
function useMiniTimerSetting() {
  const { bridge } = useServices();
  const queryClient = useQueryClient();
  const queryKey = queryKeys.localStore(MINI_TIMER_KEY);
  const query = useQuery({
    queryKey,
    queryFn: async () => (await bridge.store.get(MINI_TIMER_KEY)) === true,
  });
  const mutation = useMutation({
    mutationFn: (value: boolean) => bridge.store.set(MINI_TIMER_KEY, value),
    onSuccess: (_, value) => queryClient.setQueryData(queryKey, value),
  });
  return { on: query.data === true, ready: query.isSuccess, mutation };
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  const styles = useStyles();
  const id = useId();
  return (
    <Surface compact aria-labelledby={id}>
      <h2 id={id} className={styles.title}>
        {title}
      </h2>
      {children}
    </Surface>
  );
}

type SwitchName = Exclude<keyof LearningSettingsUpdate, "paused" | "checkin_rhythm">;

export function LearningSettings({
  state,
  title,
}: {
  state: LearningAssistantState;
  title: string;
}) {
  const styles = useStyles();
  const { t } = useTranslation();
  const update = useUpdateLearningSettings();
  const mini = useMiniTimerSetting();
  const rhythmId = useId();
  const [failed, setFailed] = useState<string | null>(null);

  const change = async (body: LearningSettingsUpdate) => {
    setFailed(null);
    try {
      await update.mutateAsync(body);
    } catch (error) {
      setFailed(learningErrorMessage(t, error));
    }
  };
  const switchOn = (name: SwitchName) => state.switches[name] === true;
  const toggle = (name: SwitchName, label: string, hint?: string) => (
    <div className={styles.group}>
      <Switch
        label={label}
        checked={switchOn(name)}
        disabled={update.isPending}
        onChange={(_, data) => void change({ [name]: data.checked })}
      />
      {hint !== undefined && <Caption1 className={styles.muted}>{hint}</Caption1>}
    </div>
  );
  const rhythmLabel = (rhythm: string) => {
    switch (rhythm) {
      case "weekly":
        return t("learning.settings.rhythm.weekly");
      case "biweekly":
        return t("learning.settings.rhythm.biweekly");
      case "monthly":
        return t("learning.settings.rhythm.monthly");
      default:
        return rhythm;
    }
  };

  return (
    <div className={styles.root}>
      <Section title={t("learning.settings.general")}>
        <div className={styles.group}>
          <Switch
            label={t("learning.settings.paused", { name: title })}
            checked={state.paused}
            disabled={update.isPending}
            onChange={(_, data) => void change({ paused: data.checked })}
          />
          <Caption1 className={styles.muted}>{t("learning.settings.pausedHint")}</Caption1>
        </div>
      </Section>

      {state.site.checkins !== false && (
        <Section title={t("learning.settings.checkins")}>
          <fieldset className={styles.fieldset}>
            <legend id={rhythmId} className={styles.legend}>
              {t("learning.settings.rhythmLegend")}
            </legend>
            <RadioGroup
              aria-labelledby={rhythmId}
              value={state.checkin_rhythm}
              disabled={update.isPending}
              onChange={(_, data) => void change({ checkin_rhythm: data.value })}
            >
              {state.checkin_rhythms.map((rhythm) => (
                <Radio key={rhythm} value={rhythm} label={rhythmLabel(rhythm)} />
              ))}
            </RadioGroup>
          </fieldset>
          {toggle("learning_checkins_enabled", t("learning.settings.learningCheckins"))}
          {toggle("wellbeing_checkins_enabled", t("learning.settings.wellbeingCheckins"))}
        </Section>
      )}

      {state.site.reminders !== false && (
        <Section title={t("learning.settings.reminders")}>
          {toggle(
            "session_reminders_enabled",
            t("learning.settings.sessionReminders"),
            t("learning.settings.sessionRemindersHint"),
          )}
          {toggle("deadline_reminders_enabled", t("learning.settings.deadlineReminders"))}
          {toggle("platform_dates_enabled", t("learning.settings.platformDates"))}
        </Section>
      )}

      <Section title={t("learning.settings.thisPc")}>
        <div className={styles.group}>
          <Switch
            label={t("learning.settings.miniTimer")}
            checked={mini.on}
            disabled={!mini.ready || mini.mutation.isPending}
            onChange={(_, data) => mini.mutation.mutate(data.checked)}
          />
          <Caption1 className={styles.muted}>{t("learning.settings.miniTimerHint")}</Caption1>
          {mini.mutation.isError && (
            <Text role="alert">{localStoreErrorMessage(t, mini.mutation.error)}</Text>
          )}
        </div>
      </Section>

      {failed !== null && (
        <MessageBar intent="error" role="alert">
          <MessageBarBody>{failed}</MessageBarBody>
        </MessageBar>
      )}
    </div>
  );
}
