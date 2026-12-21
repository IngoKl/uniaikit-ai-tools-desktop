/**
 * Einstellungen → Nibdive: the shortcut on or off (off by default),
 * which combo and where the pill sits. Kept in the local store
 * (`settings.desktop_agent`, `settings.desktop_agent_shortcut`,
 * `settings.desktop_agent_position`); the core registers the combo at once
 * and says when another app holds it. Shown only while the platform offers
 * the agent (`features.computer_use`).
 */
import {
  Caption1,
  Field,
  makeStyles,
  Select,
  Subtitle2,
  Switch,
  Text,
  tokens,
} from "@fluentui/react-components";
import { useTranslation } from "react-i18next";
import { useLocalSetting } from "@/app/appEvents";
import { useClientConfig } from "@/auth/session";
import { Surface } from "@/components/Surface";
import { localStoreErrorMessage } from "@/lib/errorMessage";
import { isBridgeError, STORE_KEYS } from "@/platform/bridge";
import { OVERLAY_POSITIONS, type OverlayPosition } from "@/platform/dictation";
import {
  AGENT_SHORTCUTS,
  type AgentShortcut,
  agentShortcutLabel,
  parseAgentShortcut,
} from "./shortcuts";

const useStyles = makeStyles({
  muted: { color: tokens.colorNeutralForeground3 },
  select: { maxWidth: "320px" },
});

const parseOn = (raw: unknown) => raw === true;
/** Listening as the pill opens is off unless switched on. */
const parseVoice = (raw: unknown) => raw === true;
const parsePosition = (raw: unknown): OverlayPosition =>
  OVERLAY_POSITIONS.find((known) => known === raw) ?? "bottom_center";

export function DesktopAgentSettings() {
  const styles = useStyles();
  const { t } = useTranslation();
  const config = useClientConfig();
  const enabled = useLocalSetting(STORE_KEYS.desktopAgent, parseOn);
  const shortcut = useLocalSetting(STORE_KEYS.desktopAgentShortcut, parseAgentShortcut);
  const position = useLocalSetting(STORE_KEYS.desktopAgentPosition, parsePosition);
  const voice = useLocalSetting(STORE_KEYS.desktopAgentVoice, parseVoice);
  if (config.data?.features.computer_use !== true) return null;

  const on = enabled.query.data ?? false;
  const failed =
    enabled.mutation.error ??
    shortcut.mutation.error ??
    position.mutation.error ??
    voice.mutation.error;
  const busy =
    enabled.query.isPending ||
    enabled.mutation.isPending ||
    shortcut.query.isPending ||
    shortcut.mutation.isPending ||
    position.query.isPending ||
    position.mutation.isPending ||
    voice.query.isPending ||
    voice.mutation.isPending;
  const resetOthers = () => {
    enabled.mutation.reset();
    shortcut.mutation.reset();
    position.mutation.reset();
    voice.mutation.reset();
  };

  return (
    <Surface compact aria-labelledby="settings-desktop-agent">
      <Subtitle2 id="settings-desktop-agent">{t("desktopAgent.title")}</Subtitle2>
      <Caption1 id="settings-desktop-agent-hint" className={styles.muted}>
        {t("desktopAgent.settingsHint")} {t("desktopAgent.settingsAiNote")}
      </Caption1>
      <Switch
        label={t("desktopAgent.settingsSwitch")}
        aria-describedby="settings-desktop-agent-hint"
        checked={on}
        onChange={(_, data) => {
          if (busy) return;
          resetOthers();
          enabled.mutation.mutate(data.checked);
        }}
      />
      <Field label={t("desktopAgent.shortcut")} className={styles.select}>
        <Select
          value={shortcut.query.data ?? AGENT_SHORTCUTS[0]}
          disabled={!on}
          onChange={(_, data) => {
            if (busy) return;
            resetOthers();
            shortcut.mutation.mutate(data.value as AgentShortcut);
          }}
        >
          {AGENT_SHORTCUTS.map((combo) => (
            <option key={combo} value={combo}>
              {agentShortcutLabel(t, combo)}
            </option>
          ))}
        </Select>
      </Field>
      <Field label={t("desktopAgent.position")} className={styles.select}>
        <Select
          value={position.query.data ?? "bottom_center"}
          disabled={!on}
          onChange={(_, data) => {
            if (busy) return;
            resetOthers();
            position.mutation.mutate(data.value as OverlayPosition);
          }}
        >
          {OVERLAY_POSITIONS.map((place) => (
            <option key={place} value={place}>
              {t(`desktopAgent.positions.${place}`)}
            </option>
          ))}
        </Select>
      </Field>
      <Caption1 id="settings-desktop-agent-voice-hint" className={styles.muted}>
        {t("desktopAgent.settingsVoiceHint")}
      </Caption1>
      <Switch
        label={t("desktopAgent.settingsVoice")}
        aria-describedby="settings-desktop-agent-voice-hint"
        checked={voice.query.data ?? false}
        disabled={!on}
        onChange={(_, data) => {
          if (busy) return;
          resetOthers();
          voice.mutation.mutate(data.checked);
        }}
      />
      {failed && (
        <Text role="alert">
          {isBridgeError(failed) && failed.code === "shortcut_taken"
            ? t("desktopAgent.shortcutTaken")
            : localStoreErrorMessage(t, failed)}
        </Text>
      )}
    </Surface>
  );
}
