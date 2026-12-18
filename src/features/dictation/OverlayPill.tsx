/**
 * The overlay pill (its own window, `overlay.html`): „Hört zu …“ with the
 * elapsed time, a level bar and Stopp/Abbrechen while recording, „Wird
 * erkannt …“ while recognizing. The window never takes the focus, so the
 * buttons are for the mouse; the dictation button stays the keyboard way to
 * stop. For screen readers the phase is a polite live region; the time and
 * the level bar are decoration.
 */
import {
  Button,
  makeStyles,
  mergeClasses,
  Spinner,
  shorthands,
  tokens,
} from "@fluentui/react-components";
import { DismissRegular, MicRegular, StopRegular } from "@fluentui/react-icons";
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
    padding: tokens.spacingHorizontalXS,
  },
  pill: {
    boxSizing: "border-box",
    width: "100%",
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
    padding: `${tokens.spacingVerticalXS} ${tokens.spacingHorizontalS} ${tokens.spacingVerticalXS} ${tokens.spacingHorizontalL}`,
    borderRadius: tokens.borderRadiusCircular,
    backgroundColor: tokens.colorNeutralBackground1,
    color: tokens.colorNeutralForeground1,
    boxShadow: tokens.shadow8,
    ...shorthands.border(tokens.strokeWidthThin, "solid", tokens.colorNeutralStroke2),
    fontFamily: tokens.fontFamilyBase,
    fontSize: tokens.fontSizeBase300,
    userSelect: "none",
  },
  quiet: { paddingRight: tokens.spacingHorizontalL, justifyContent: "center" },
  warning: { ...shorthands.borderColor(tokens.colorPaletteMarigoldBorder2) },
  mic: { color: tokens.colorPaletteRedForeground1, fontSize: "20px", flexShrink: 0 },
  text: { flexGrow: 1, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" },
  quietText: { flexGrow: 0 },
  time: {
    fontVariantNumeric: "tabular-nums",
    color: tokens.colorNeutralForeground2,
    flexShrink: 0,
  },
  meter: {
    width: "48px",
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
  actions: { display: "flex", gap: tokens.spacingHorizontalXXS, flexShrink: 0 },
});

/** `m:ss`, the elapsed recording time. */
export function formatElapsed(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

export interface OverlayPillProps {
  state: OverlayState;
  onStop?: () => void;
  onCancel?: () => void;
}

export function OverlayPill({ state, onStop, onCancel }: OverlayPillProps) {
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
      <div
        className={mergeClasses(
          styles.pill,
          !listening && styles.quiet,
          secondsLeft !== undefined && styles.warning,
        )}
      >
        {listening ? (
          <MicRegular className={styles.mic} aria-hidden />
        ) : (
          <Spinner size="tiny" aria-hidden />
        )}
        <span
          className={mergeClasses(styles.text, !listening && styles.quietText)}
          role="status"
          aria-live="polite"
        >
          {label}
        </span>
        {listening && (
          <>
            <span className={styles.time} aria-hidden>
              {formatElapsed(state.elapsed ?? 0)}
            </span>
            <div className={styles.meter} aria-hidden>
              <div className={styles.level} style={{ width: `${level}%` }} />
            </div>
            <div className={styles.actions}>
              {/* Native tooltips: a Fluent one would be clipped by the small window. */}
              <Button
                size="small"
                shape="circular"
                appearance="subtle"
                icon={<StopRegular />}
                aria-label={t("dictation.overlay.stop")}
                title={t("dictation.overlay.stop")}
                onClick={onStop}
              />
              <Button
                size="small"
                shape="circular"
                appearance="subtle"
                icon={<DismissRegular />}
                aria-label={t("dictation.overlay.cancel")}
                title={t("dictation.overlay.cancel")}
                onClick={onCancel}
              />
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/**
 * Follows the core's overlay events; `listen` comes from the platform layer.
 * Starts hidden: the window shows only once the core says what to show.
 */
export function useOverlayState(
  listen: (listener: (state: OverlayState) => void) => () => void,
  onLanguage: (lang: string) => void,
): OverlayState {
  const [state, setState] = useState<OverlayState>({ phase: "hidden" });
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
