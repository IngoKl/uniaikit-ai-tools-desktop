/**
 * Nib's section in Einstellungen: a link to its settings pane. It shows
 * whenever the server answers Nib's profile, also while the person has
 * switched Nib off (the rail's entry is gone then), so it can be switched
 * on again; a site that does not offer Nib (`403`) shows nothing.
 */
import { Button, Caption1, makeStyles, Subtitle2, tokens } from "@fluentui/react-components";
import { BotSparkleRegular } from "@fluentui/react-icons";
import { useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { Surface } from "@/components/Surface";
import { useNibProfile } from "./nib";

const useStyles = makeStyles({
  muted: { color: tokens.colorNeutralForeground3 },
  action: { alignSelf: "flex-start" },
});

export function NibSettingsLink() {
  const styles = useStyles();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const profile = useNibProfile();
  if (profile.data === undefined) return null;
  const name = profile.data.display_name || "Nib";
  return (
    <Surface compact aria-labelledby="settings-nib">
      <Subtitle2 id="settings-nib">{name}</Subtitle2>
      <Caption1 id="settings-nib-hint" className={styles.muted}>
        {t("nib.settingsHint", { name })}
      </Caption1>
      <Button
        className={styles.action}
        icon={<BotSparkleRegular />}
        aria-describedby="settings-nib-hint"
        onClick={() => void navigate({ to: "/nib", search: { pane: "settings" } })}
      >
        {t("nib.settings.title", { name })}
      </Button>
    </Surface>
  );
}
