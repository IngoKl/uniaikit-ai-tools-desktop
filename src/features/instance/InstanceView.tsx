/**
 * First start: no instance chosen yet. The person picks one; connecting
 * restarts the app into the sign-in screen of that instance.
 */
import { Body1, makeStyles, tokens } from "@fluentui/react-components";
import { useTranslation } from "react-i18next";
import { fonts } from "@/app/theme";
import { Surface } from "@/components/Surface";
import type { InstanceBridge } from "@/platform";
import { InstancePicker } from "./InstancePicker";

const useStyles = makeStyles({
  root: {
    minHeight: "100vh",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: tokens.spacingVerticalXL,
    padding: tokens.spacingHorizontalXL,
    boxSizing: "border-box",
    backgroundColor: tokens.colorNeutralBackground2,
  },
  wordmark: {
    fontFamily: fonts.logo,
    fontSize: "1.75rem",
    fontWeight: 600,
    letterSpacing: "-0.02em",
    fontVariationSettings: '"opsz" 28, "SOFT" 50',
    color: tokens.colorNeutralForeground1,
  },
  card: { width: "100%", maxWidth: "520px", boxSizing: "border-box" },
  title: {
    margin: 0,
    fontFamily: fonts.display,
    fontWeight: 400,
    fontSize: "2rem",
    lineHeight: 1.15,
    letterSpacing: "-0.015em",
  },
});

export function InstanceView({ instance }: { instance: InstanceBridge }) {
  const styles = useStyles();
  const { t } = useTranslation();
  return (
    <main className={styles.root}>
      <span className={styles.wordmark} aria-hidden>
        {t("app.name")}
      </span>
      <Surface as="div" className={styles.card}>
        <h1 className={styles.title}>{t("instance.title")}</h1>
        <Body1>{t("instance.intro")}</Body1>
        <InstancePicker instance={instance} />
      </Surface>
    </main>
  );
}
