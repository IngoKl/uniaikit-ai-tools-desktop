import {
  Body1,
  Button,
  FluentProvider,
  makeStyles,
  Title2,
  tokens,
} from "@fluentui/react-components";
import type { i18n } from "i18next";
import { useState } from "react";
import { I18nextProvider, useTranslation } from "react-i18next";
import { useAtmosphereStyles } from "./atmosphere";
import { createThemes, fonts, useThemeMode } from "./theme";

const DEFAULT_THEMES = createThemes(null);

const useStyles = makeStyles({
  root: {
    minHeight: "100vh",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: tokens.spacingVerticalM,
    paddingInline: tokens.spacingHorizontalL,
    textAlign: "center",
    color: tokens.colorNeutralForeground1,
  },
  title: { margin: 0, fontFamily: fonts.display },
  text: { maxWidth: "48ch", color: tokens.colorNeutralForeground3, textWrap: "pretty" },
});

/** The window when the app could not get ready: what happened and a way to try again. */
function StartupError({ onRetry }: { onRetry: () => Promise<void> }) {
  const { t } = useTranslation();
  const styles = useStyles();
  const [retrying, setRetrying] = useState(false);
  return (
    <main className={styles.root} aria-labelledby="startup-error-title">
      <div role="alert">
        <Title2 as="h1" id="startup-error-title" className={styles.title}>
          {t("startup.title")}
        </Title2>
        <Body1 as="p" className={styles.text}>
          {t("startup.text")}
        </Body1>
      </div>
      <Button
        appearance="primary"
        disabled={retrying}
        onClick={() => {
          setRetrying(true);
          void onRetry().finally(() => setRetrying(false));
        }}
      >
        {t("errors.retry")}
      </Button>
    </main>
  );
}

/**
 * Shown by `main.tsx` when starting fails (the app info, the services), so
 * the person sees a message and a retry instead of an empty window.
 */
export function StartupErrorApp({ i18n, onRetry }: { i18n: i18n; onRetry: () => Promise<void> }) {
  const mode = useThemeMode();
  const atmosphere = useAtmosphereStyles();
  return (
    <I18nextProvider i18n={i18n}>
      <FluentProvider theme={DEFAULT_THEMES[mode]} className={atmosphere[mode]}>
        <StartupError onRetry={onRetry} />
      </FluentProvider>
    </I18nextProvider>
  );
}
