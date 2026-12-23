/**
 * Nib's settings pane, as the web's settings page (`nib/profile_nib.html`):
 * Nib on/off, memories with the server's consent notice, auto-archive, tone,
 * and the memory list. „Auf diesem PC“ holds this PC's switches for Nib on
 * the desktop, and its reminders while the platform offers any of what they
 * announce (`features.calendar_reminders`, `flashcards`, `courses`). Skins and
 * the character text (`ghost.md`) stay on the web: „Im Browser öffnen“.
 */
import {
  Body1,
  Button,
  Caption1,
  Label,
  MessageBar,
  MessageBarBody,
  makeStyles,
  Radio,
  RadioGroup,
  Slider,
  Spinner,
  Subtitle2,
  Switch,
  Text,
  tokens,
} from "@fluentui/react-components";
import {
  ArrowLeftRegular,
  CheckmarkRegular,
  DeleteRegular,
  OpenRegular,
} from "@fluentui/react-icons";
import { type ReactNode, useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import type { NibMemory, NibProfile, NibSettingsUpdate } from "@/api/types";
import { SURFACE_GRAIN } from "@/app/atmosphere";
import { useClientConfig } from "@/auth/session";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { ErrorState } from "@/components/ErrorState";
import { useOpenExternal } from "@/components/OpenLink";
import { PageHeader } from "@/components/PageHeader";
import { Surface } from "@/components/Surface";
import { errorMessage, localStoreErrorMessage } from "@/lib/errorMessage";
import {
  NIB_PET_KEY,
  NIB_PET_REMINDER_MINUTES,
  NIB_PET_REMINDERS_KEY,
  NIB_PET_WANDER_KEY,
  useNibMemories,
  useNibMemoryActions,
  useNibPetReminderMinutes,
  useNibPetSetting,
  useUpdateNibSettings,
} from "./nib";

const useStyles = makeStyles({
  root: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalL,
    maxWidth: "720px",
  },
  muted: { color: tokens.colorNeutralForeground3 },
  action: { alignSelf: "flex-start" },
  actions: { display: "flex", flexWrap: "wrap", gap: tokens.spacingHorizontalS },
  setting: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalXXS },
  consent: { whiteSpace: "pre-wrap" },
  slider: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalXXS },
  error: { color: tokens.colorPaletteRedForeground1 },
  list: {
    listStyle: "none",
    margin: 0,
    padding: 0,
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalS,
  },
  memory: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalXXS,
    padding: tokens.spacingHorizontalM,
    borderRadius: tokens.borderRadiusLarge,
    border: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
    backgroundColor: tokens.colorNeutralBackground3,
    backgroundImage: SURFACE_GRAIN,
  },
  memoryHead: {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: tokens.spacingHorizontalS,
  },
  memoryTitle: { flexGrow: 1, minWidth: 0, overflowWrap: "anywhere" },
  excerpt: { overflowWrap: "anywhere" },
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

/**
 * A switch with its hint. While a change is saved (`pending`) it stays
 * enabled, so keyboard focus stays on it, and ignores input; `disabled` is
 * for a switch that does not apply at all.
 */
function SettingSwitch({
  label,
  checked,
  disabled = false,
  pending,
  hint,
  onChange,
}: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  pending: boolean;
  hint: ReactNode;
  onChange: (checked: boolean) => void;
}) {
  const styles = useStyles();
  const hintId = useId();
  return (
    <div className={styles.setting}>
      <Switch
        label={label}
        checked={checked}
        disabled={disabled}
        aria-describedby={hintId}
        onChange={(_, data) => {
          if (!pending) onChange(data.checked);
        }}
      />
      <div id={hintId}>{hint}</div>
    </div>
  );
}

/** What the platform offers to remind of; each has its own reminder in the core. */
interface RemindersOffered {
  appointments: boolean;
  flashcards: boolean;
  deadlines: boolean;
}

/**
 * Reminders on this PC, kept in the local store: one switch for all the core
 * announces, and the lead time, which only appointments have.
 */
function RemindersSetting({ name, offered }: { name: string; offered: RemindersOffered }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const reminders = useNibPetSetting(NIB_PET_REMINDERS_KEY, false);
  const lead = useNibPetReminderMinutes();
  const legendId = useId();
  const failed = [reminders.mutation, lead.mutation].find((m) => m.isError);
  const hint = [
    offered.appointments && t("nib.settings.remindersHintAppointments", { name }),
    offered.flashcards && t("nib.settings.remindersHintFlashcards"),
    offered.deadlines && t("nib.settings.remindersHintDeadlines"),
    t("nib.settings.remindersHintScope"),
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <>
      <SettingSwitch
        label={t("nib.settings.reminders")}
        checked={reminders.on}
        disabled={!reminders.ready}
        pending={reminders.mutation.isPending}
        onChange={(checked) => reminders.mutation.mutate(checked)}
        hint={<Caption1 className={styles.muted}>{hint}</Caption1>}
      />
      {reminders.on && offered.appointments && (
        <fieldset className={styles.fieldset}>
          <legend id={legendId} className={styles.legend}>
            <Text weight="semibold">{t("nib.settings.reminderMinutes")}</Text>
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
                label={t("nib.settings.reminderMinutesOption", { count: minutes })}
              />
            ))}
          </RadioGroup>
        </fieldset>
      )}
      {failed?.isError && (
        <Text role="alert" className={styles.error}>
          {localStoreErrorMessage(t, failed.error)}
        </Text>
      )}
    </>
  );
}

/** Nib on the desktop: switches of this PC, kept in the local store. */
function DesktopSection({ name }: { name: string }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const pet = useNibPetSetting(NIB_PET_KEY, false);
  const wander = useNibPetSetting(NIB_PET_WANDER_KEY, true);
  // A switch the server does not send counts as off.
  const features = useClientConfig().data?.features;
  const offered: RemindersOffered = {
    appointments: features?.calendar_reminders === true,
    flashcards: features?.flashcards === true,
    deadlines: features?.courses === true,
  };
  return (
    <Surface as="div" compact>
      <Subtitle2 as="h2">{t("nib.settings.desktop")}</Subtitle2>
      <SettingSwitch
        label={t("nib.settings.pet")}
        checked={pet.on}
        disabled={!pet.ready}
        pending={pet.mutation.isPending}
        onChange={(checked) => pet.mutation.mutate(checked)}
        hint={<Caption1 className={styles.muted}>{t("nib.settings.petHint", { name })}</Caption1>}
      />
      {pet.on && (
        <SettingSwitch
          label={t("nib.settings.wander")}
          checked={wander.on}
          disabled={!wander.ready}
          pending={wander.mutation.isPending}
          onChange={(checked) => wander.mutation.mutate(checked)}
          hint={
            <Caption1 className={styles.muted}>{t("nib.settings.wanderHint", { name })}</Caption1>
          }
        />
      )}
      {pet.mutation.isError && (
        <Text role="alert" className={styles.error}>
          {localStoreErrorMessage(t, pet.mutation.error)}
        </Text>
      )}
      {wander.mutation.isError && (
        <Text role="alert" className={styles.error}>
          {localStoreErrorMessage(t, wander.mutation.error)}
        </Text>
      )}
      {Object.values(offered).some(Boolean) && <RemindersSetting name={name} offered={offered} />}
    </Surface>
  );
}

function ToneSection({ profile }: { profile: NibProfile }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const update = useUpdateNibSettings();
  const { tone } = profile;
  const [playful, setPlayful] = useState(tone.playful);
  const [verbosity, setVerbosity] = useState(tone.verbosity);
  const [saved, setSaved] = useState(false);
  const playfulId = useId();
  const verbosityId = useId();

  useEffect(() => {
    setPlayful(tone.playful);
    setVerbosity(tone.verbosity);
  }, [tone.playful, tone.verbosity]);

  const slider = (
    id: string,
    label: string,
    scale: string,
    value: number,
    set: (value: number) => void,
  ) => (
    <div className={styles.slider}>
      <Label htmlFor={id}>
        {label}{" "}
        <Text className={styles.muted}>
          {t("nib.settings.toneValue", { value, max: tone.maximum })}
        </Text>
      </Label>
      <Slider
        id={id}
        min={tone.minimum}
        max={tone.maximum}
        step={1}
        value={value}
        aria-describedby={`${id}-scale`}
        aria-valuetext={t("nib.settings.toneValue", { value, max: tone.maximum })}
        onChange={(_, data) => {
          setSaved(false);
          set(data.value);
        }}
      />
      <Caption1 id={`${id}-scale`} className={styles.muted}>
        {scale}
      </Caption1>
    </div>
  );

  return (
    <Surface as="div" compact>
      <Subtitle2 as="h2" id="nib-tone">
        {t("nib.settings.tone")}
      </Subtitle2>
      <Caption1 className={styles.muted}>
        {t("nib.settings.toneLead", { level: tone.default })}
      </Caption1>
      {slider(
        playfulId,
        t("nib.settings.playful"),
        t("nib.settings.playfulScale", { min: tone.minimum, mid: tone.default, max: tone.maximum }),
        playful,
        setPlayful,
      )}
      {slider(
        verbosityId,
        t("nib.settings.verbosity"),
        t("nib.settings.verbosityScale", {
          min: tone.minimum,
          mid: tone.default,
          max: tone.maximum,
        }),
        verbosity,
        setVerbosity,
      )}
      <div className={styles.actions}>
        <Button
          appearance="primary"
          disabledFocusable={update.isPending}
          onClick={() =>
            update.mutate(
              { tone_playful: playful, tone_verbosity: verbosity },
              { onSuccess: () => setSaved(true) },
            )
          }
        >
          {t("nib.settings.save")}
        </Button>
        <Text role="status">{saved ? t("nib.settings.saved") : ""}</Text>
      </div>
      {update.isError && (
        <Text role="alert" className={styles.error}>
          {errorMessage(t, update.error)}
        </Text>
      )}
    </Surface>
  );
}

function MemoryItem({
  memory,
  busy,
  onConfirm,
  onDelete,
}: {
  memory: NibMemory;
  busy: boolean;
  onConfirm: () => void;
  onDelete: () => void;
}) {
  const styles = useStyles();
  const { t } = useTranslation();
  const meta = [
    memory.type,
    memory.confidence,
    memory.created_at,
    memory.expires_at ? t("nib.memories.expires", { date: memory.expires_at }) : null,
  ].filter((part): part is string => typeof part === "string" && part !== "");
  return (
    <li className={styles.memory}>
      <div className={styles.memoryHead}>
        <span aria-hidden>{memory.icon}</span>
        <Body1 as="h3" className={styles.memoryTitle}>
          <strong>{memory.title}</strong>
        </Body1>
        {memory.confirmable && (
          <Button
            size="small"
            icon={<CheckmarkRegular />}
            aria-label={t("nib.memories.confirmLabel", { title: memory.title })}
            disabledFocusable={busy}
            onClick={onConfirm}
          >
            {t("nib.memories.confirm")}
          </Button>
        )}
        <Button
          size="small"
          icon={<DeleteRegular />}
          aria-label={t("nib.memories.deleteLabel", { title: memory.title })}
          disabledFocusable={busy}
          onClick={onDelete}
        >
          {t("nib.memories.delete")}
        </Button>
      </div>
      <Caption1 className={styles.muted}>{meta.join(" · ")}</Caption1>
      {memory.excerpt !== "" && <Body1 className={styles.excerpt}>{memory.excerpt}</Body1>}
    </li>
  );
}

function MemoriesSection({ profile, name }: { profile: NibProfile; name: string }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const memories = useNibMemories();
  const actions = useNibMemoryActions();
  const [deleting, setDeleting] = useState<NibMemory | null>(null);
  const [deletingAll, setDeletingAll] = useState(false);
  const [done, setDone] = useState("");
  const busy = actions.confirm.isPending || actions.remove.isPending || actions.removeAll.isPending;
  const failed = [actions.confirm, actions.remove, actions.removeAll].find((m) => m.isError);
  const list = memories.data?.memories ?? [];
  // Where focus goes when the deleted memory's button is gone.
  const focusHeading = () => document.getElementById("nib-memories");

  return (
    <Surface as="div" compact>
      <Subtitle2 as="h2" id="nib-memories" tabIndex={-1}>
        {t("nib.memories.title", { count: memories.data?.total ?? list.length })}
      </Subtitle2>
      {memories.isPending && <Spinner size="small" label={t("app.loading")} />}
      {memories.isError && (
        <ErrorState error={memories.error} onRetry={() => void memories.refetch()} />
      )}
      {memories.data?.memory_full && (
        <MessageBar intent="warning">
          <MessageBarBody>{t("nib.memories.full")}</MessageBarBody>
        </MessageBar>
      )}
      {memories.data !== undefined && list.length === 0 && (
        <Body1 className={styles.muted}>
          {profile.memory_enabled ? t("nib.memories.empty") : t("nib.memories.emptyOff", { name })}
        </Body1>
      )}
      {list.length > 0 && (
        <>
          <div className={styles.setting}>
            <Button
              className={styles.action}
              icon={<DeleteRegular />}
              disabledFocusable={busy}
              aria-describedby="nib-delete-all-hint"
              onClick={() => setDeletingAll(true)}
            >
              {t("nib.memories.deleteAll")}
            </Button>
            <Caption1 id="nib-delete-all-hint" className={styles.muted}>
              {t("nib.memories.deleteAllHint", { name })}
            </Caption1>
          </div>
          <ul className={styles.list} aria-labelledby="nib-memories">
            {list.map((memory) => (
              <MemoryItem
                key={memory.id}
                memory={memory}
                busy={busy}
                onConfirm={() =>
                  actions.confirm.mutate(memory.id, {
                    onSuccess: () => setDone(t("nib.memories.confirmed", { title: memory.title })),
                  })
                }
                onDelete={() => setDeleting(memory)}
              />
            ))}
          </ul>
        </>
      )}
      <Text role="status" className={styles.muted}>
        {done}
      </Text>
      {failed?.error && (
        <Text role="alert" className={styles.error}>
          {errorMessage(t, failed.error)}
        </Text>
      )}
      <ConfirmDialog
        open={deleting !== null}
        title={t("nib.memories.deleteTitle")}
        text={t("nib.memories.deleteText", { title: deleting?.title ?? "" })}
        confirmLabel={t("nib.memories.delete")}
        returnFocusTo={focusHeading}
        onConfirm={() => {
          const memory = deleting;
          if (memory === null) return;
          actions.remove.mutate(memory.id, {
            onSuccess: () => setDone(t("nib.memories.deleted", { title: memory.title })),
          });
        }}
        onClose={() => setDeleting(null)}
      />
      <ConfirmDialog
        open={deletingAll}
        title={t("nib.memories.deleteAllTitle")}
        text={t("nib.memories.deleteAllText", { name })}
        confirmLabel={t("nib.memories.deleteAll")}
        returnFocusTo={focusHeading}
        onConfirm={() =>
          actions.removeAll.mutate(undefined, {
            onSuccess: (answer) => setDone(t("nib.memories.deletedAll", { count: answer.deleted })),
          })
        }
        onClose={() => setDeletingAll(false)}
      />
    </Surface>
  );
}

export function NibSettings({ profile, onBack }: { profile: NibProfile; onBack: () => void }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const openLink = useOpenExternal();
  const update = useUpdateNibSettings();
  const name = profile.display_name || "Nib";
  const change = (value: NibSettingsUpdate) => update.mutate(value);
  const memoryOn = profile.memory_enabled;

  return (
    <div className={styles.root}>
      <PageHeader
        title={t("nib.settings.title", { name })}
        lead={t("nib.settings.lead", { name })}
        actions={
          profile.active ? (
            <Button icon={<ArrowLeftRegular />} onClick={onBack}>
              {t("nib.settings.back", { name })}
            </Button>
          ) : undefined
        }
      />

      <Surface as="div" compact>
        <Subtitle2 as="h2" id="nib-activation">
          {t("nib.settings.activation")}
        </Subtitle2>
        <SettingSwitch
          label={t("nib.settings.enabled", { name })}
          checked={profile.enabled}
          pending={update.isPending}
          onChange={(checked) => change({ nib_enabled: checked })}
          hint={
            <Caption1 className={styles.muted}>
              {profile.enabled
                ? t("nib.settings.enabledOn", { name })
                : t("nib.settings.enabledOff", { name })}{" "}
              {t("nib.settings.enabledHint", { name })}
            </Caption1>
          }
        />
        {profile.site_memory_available ? (
          <SettingSwitch
            label={t("nib.settings.memory")}
            checked={memoryOn}
            disabled={!profile.enabled}
            pending={update.isPending}
            onChange={(checked) => change({ memory_enabled: checked })}
            hint={
              <>
                {memoryOn ? (
                  <Caption1 className={styles.consent}>{profile.memory_consent.text}</Caption1>
                ) : (
                  <Caption1 className={styles.consent}>
                    {t("nib.settings.memoryConsent")} {profile.memory_consent.text}
                  </Caption1>
                )}
                {profile.memory_consent.help !== "" && (
                  <>
                    <br />
                    <Caption1 className={styles.muted}>{profile.memory_consent.help}</Caption1>
                  </>
                )}
              </>
            }
          />
        ) : (
          <Caption1 className={styles.muted}>{t("nib.settings.memoryUnavailable")}</Caption1>
        )}
        {profile.site_auto_archive_available && (
          <SettingSwitch
            label={t("nib.settings.autoArchive")}
            checked={profile.memory_auto_archive_enabled}
            disabled={!profile.enabled}
            pending={update.isPending}
            onChange={(checked) => change({ memory_auto_archive_enabled: checked })}
            hint={
              <Caption1 className={styles.muted}>
                {profile.memory_auto_archive_enabled
                  ? t("nib.settings.autoArchiveOn")
                  : t("nib.settings.autoArchiveOff")}{" "}
                {t("nib.settings.autoArchiveHint", { count: profile.project_memory_expiry_days })}
              </Caption1>
            }
          />
        )}
        {update.isError && (
          <Text role="alert" className={styles.error}>
            {errorMessage(t, update.error)}
          </Text>
        )}
      </Surface>

      {profile.enabled && <DesktopSection name={name} />}

      {profile.enabled && <ToneSection profile={profile} />}

      <Surface as="div" compact>
        <Subtitle2 as="h2" id="nib-web">
          {t("nib.settings.web")}
        </Subtitle2>
        <Caption1 id="nib-web-hint" className={styles.muted}>
          {profile.has_custom_ghost
            ? t("nib.settings.webHintCustom", { name })
            : t("nib.settings.webHint", { name })}
        </Caption1>
        <Button
          className={styles.action}
          icon={<OpenRegular />}
          aria-describedby="nib-web-hint"
          onClick={() => openLink(profile.web_url)}
        >
          {t("nib.settings.openInBrowser")}
        </Button>
      </Surface>

      <MemoriesSection profile={profile} name={name} />
    </div>
  );
}
