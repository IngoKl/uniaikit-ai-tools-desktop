/**
 * The overlay pill (its own window, `overlay.html`): „Hört zu …“ with a
 * level bar while recording, „Wird erkannt …“ while recognising. The window
 * never takes the focus; for screen readers the phase is a polite live
 * region, the level bar is decoration.
 */
import { makeStyles, mergeClasses, Spinner, shorthands, tokens } from "@fluentui/react-components";
import { MicRegular } from "@fluentui/react-icons";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { OverlayState } from "@/platform/dictation";

const useStyles = makeStyles({
  root: {
    boxSizing: "border-box",
    height: "100%",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    padding: tokens.spacingHorizontalS,
  },
  pill: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
    minWidth: "200px",
    padding: `${tokens.spacingVerticalS} ${tokens.spacingHorizontalL}`,
    borderRadius: tokens.borderRadiusCircular,
    backgroundColor: tokens.colorNeutralBackground1,
    color: tokens.colorNeutralForeground1,
    boxShadow: tokens.shadow8,
    ...shorthands.border(tokens.strokeWidthThin, "solid", tokens.colorNeutralStroke2),
    fontFamily: tokens.fontFamilyBase,
    fontSize: tokens.fontSizeBase300,
  },
  warning: { ...shorthands.borderColor(tokens.colorPaletteMarigoldBorder2) },
  mic: { color: tokens.colorBrandForeground1, fontSize: "20px", flexShrink: 0 },
  text: { flexGrow: 1, whiteSpace: "nowrap" },
  meter: {
    width: "56px",
    height: "6px",
    borderRadius: tokens.borderRadiusCircular,
    backgroundColor: tokens.colorNeutralBackground5,
    overflow: "hidden",
    flexShrink: 0,
  },
  level: {
    height: "100%",
    backgroundColor: tokens.colorBrandBackground,
    transitionProperty: "width",
    transitionDuration: tokens.durationFaster,
    "@media (prefers-reduced-motion: reduce)": { transitionDuration: "0s" },
  },
});

export interface OverlayPillProps {
  state: OverlayState;
}

export function OverlayPill({ state }: OverlayPillProps) {
  const styles = useStyles();
  const { t } = useTranslation();
  if (state.phase === "hidden")
    return <div className={styles.root} role="status" aria-live="polite" />;
  const listening = state.phase === "listening";
  const secondsLeft = listening ? state.secondsLeft : undefined;
  const label = listening
    ? secondsLeft !== undefined
      ? t("dictation.overlay.endsIn", { seconds: secondsLeft })
      : t("dictation.overlay.listening")
    : state.phase === "recognizing_remote"
      ? t("dictation.overlay.recognizingServer")
      : state.phase === "cleaning"
        ? t("dictation.overlay.cleaning")
        : t("dictation.overlay.recognizing");
  const level = listening ? Math.round(Math.min(1, Math.max(0, state.level)) * 100) : 0;
  return (
    <div className={styles.root}>
      <div className={mergeClasses(styles.pill, secondsLeft !== undefined && styles.warning)}>
        {listening ? (
          <MicRegular className={styles.mic} aria-hidden />
        ) : (
          <Spinner size="tiny" aria-hidden />
        )}
        <span className={styles.text} role="status" aria-live="polite">
          {label}
        </span>
        {listening && (
          <div className={styles.meter} aria-hidden>
            <div className={styles.level} style={{ width: `${level}%` }} />
          </div>
        )}
      </div>
    </div>
  );
}

/** Follows the core's overlay events; `listen` comes from the platform layer. */
export function useOverlayState(
  listen: (listener: (state: OverlayState) => void) => () => void,
  onLanguage: (lang: string) => void,
): OverlayState {
  const [state, setState] = useState<OverlayState>({ phase: "listening", level: 0 });
  useEffect(
    () =>
      listen((next) => {
        if (next.lang !== undefined) onLanguage(next.lang);
        setState(next);
      }),
    [listen, onLanguage],
  );
  return state;
}
