/**
 * Einstellungen → Schnellleiste: the shortcut on or off, which combo, and
 * whether the clipboard's text is offered. Kept in the local store
 * (`settings.quick_bar`, `settings.quick_bar_shortcut`,
 * `settings.quick_bar_clipboard`, which the core reads before it reads the
 * clipboard);
 * the core registers the combo at once and says when another app holds it.
 * Shown only while the platform offers the quick bar.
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
import {
  parseShortcut,
  QUICK_BAR_SHORTCUTS,
  type QuickBarShortcut,
  shortcutLabel,
} from "./shortcuts";

const useStyles = makeStyles({
  muted: { color: tokens.colorNeutralForeground3 },
  select: { maxWidth: "320px" },
});

const parseOn = (raw: unknown) => raw !== false;

export function QuickBarSettings() {
  const styles = useStyles();
  const { t } = useTranslation();
  const config = useClientConfig();
  const enabled = useLocalSetting(STORE_KEYS.quickBar, parseOn);
  const shortcut = useLocalSetting(STORE_KEYS.quickBarShortcut, parseShortcut);
  const clipboard = useLocalSetting(STORE_KEYS.quickBarClipboard, parseOn);
  if (config.data?.features.quick_bar !== true) return null;

  const on = enabled.query.data ?? true;
  const failed = enabled.mutation.error ?? shortcut.mutation.error ?? clipboard.mutation.error;
  const busy =
    enabled.query.isPending ||
    enabled.mutation.isPending ||
    shortcut.query.isPending ||
    shortcut.mutation.isPending ||
    clipboard.query.isPending ||
    clipboard.mutation.isPending;
  const resetOthers = () => {
    enabled.mutation.reset();
    shortcut.mutation.reset();
    clipboard.mutation.reset();
  };

  return (
    <Surface compact aria-labelledby="settings-quick-bar">
      <Subtitle2 id="settings-quick-bar">{t("quickBar.title")}</Subtitle2>
      <Caption1 id="settings-quick-bar-hint" className={styles.muted}>
        {t("quickBar.settingsHint")}
      </Caption1>
      <Switch
        label={t("quickBar.settingsSwitch")}
        aria-describedby="settings-quick-bar-hint"
        checked={on}
        // Stays focusable while loading or saving; input is ignored meanwhile.
        onChange={(_, data) => {
          if (busy) return;
          resetOthers();
          enabled.mutation.mutate(data.checked);
        }}
      />
      <Field label={t("quickBar.shortcut")} className={styles.select}>
        <Select
          value={shortcut.query.data ?? QUICK_BAR_SHORTCUTS[0]}
          disabled={!on}
          onChange={(_, data) => {
            if (busy) return;
            resetOthers();
            shortcut.mutation.mutate(data.value as QuickBarShortcut);
          }}
        >
          {QUICK_BAR_SHORTCUTS.map((combo) => (
            <option key={combo} value={combo}>
              {shortcutLabel(t, combo)}
            </option>
          ))}
        </Select>
      </Field>
      <Switch
        label={t("quickBar.clipboardSwitch")}
        aria-describedby="settings-quick-bar-clipboard-hint"
        checked={clipboard.query.data ?? true}
        disabled={!on}
        onChange={(_, data) => {
          if (busy) return;
          resetOthers();
          clipboard.mutation.mutate(data.checked);
        }}
      />
      <Caption1 id="settings-quick-bar-clipboard-hint" className={styles.muted}>
        {t("quickBar.clipboardSettingsHint")}
      </Caption1>
      {failed && (
        <Text role="alert">
          {isBridgeError(failed) && failed.code === "shortcut_taken"
            ? t("quickBar.shortcutTaken")
            : localStoreErrorMessage(t, failed)}
        </Text>
      )}
    </Surface>
  );
}
