/**
 * The mini timer window's content: the Lerneinheit's countdown with pause,
 * resume and stop, which go through the core like the card's buttons. The
 * core opens the window only while a timer runs or is paused (and the
 * person turned it on), so the idle line is rarely seen.
 *
 * Screen readers: the clock is a `timer` (not live); the status region
 * says only start, pause, resume, five minutes left and the end.
 */
import { Button, Caption1, makeStyles, Tooltip, tokens } from "@fluentui/react-components";
import { PauseRegular, PlayRegular, StopRegular } from "@fluentui/react-icons";
import { useTranslation } from "react-i18next";
import { visuallyHidden } from "@/components/visuallyHidden";
import type { TimerBridge } from "@/platform/bridge";
import { formatClock } from "./timerTurn";
import { useLearningTimer } from "./useLearningTimer";

const useStyles = makeStyles({
  root: {
    boxSizing: "border-box",
    height: "100%",
    display: "flex",
    flexDirection: "column",
    justifyContent: "center",
    gap: tokens.spacingVerticalXS,
    padding: `${tokens.spacingVerticalS} ${tokens.spacingHorizontalM}`,
    backgroundColor: tokens.colorNeutralBackground1,
    border: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
  },
  label: {
    color: tokens.colorNeutralForeground3,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  row: { display: "flex", alignItems: "center", gap: tokens.spacingHorizontalS },
  clock: {
    flexGrow: 1,
    fontSize: tokens.fontSizeHero700,
    lineHeight: tokens.lineHeightHero700,
    fontWeight: tokens.fontWeightSemibold,
    fontVariantNumeric: "tabular-nums",
  },
  srOnly: visuallyHidden,
});

export function MiniTimer({ bridge }: { bridge: TimerBridge }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const controls = useLearningTimer(bridge);
  const { timer, announcement } = controls;
  const live = timer !== null && timer.state !== "done";
  const paused = timer?.state === "paused";

  return (
    <main className={styles.root} aria-label={t("learning.mini.label")}>
      {live ? (
        <>
          <Caption1 className={styles.label}>
            {timer.label !== "" ? timer.label : t("learning.mini.label")}
            {paused && ` · ${t("learningTimer.statePaused")}`}
          </Caption1>
          <div className={styles.row}>
            <span
              role="timer"
              className={styles.clock}
              aria-label={t("learningTimer.remaining", {
                clock: formatClock(timer.remainingSeconds),
              })}
            >
              {formatClock(timer.remainingSeconds)}
            </span>
            <Tooltip
              content={paused ? t("learningTimer.resume") : t("learningTimer.pause")}
              relationship="label"
            >
              <Button
                appearance="subtle"
                icon={paused ? <PlayRegular /> : <PauseRegular />}
                onClick={() => void (paused ? controls.resume() : controls.pause())}
              />
            </Tooltip>
            <Tooltip content={t("learningTimer.stop")} relationship="label">
              <Button
                appearance="subtle"
                icon={<StopRegular />}
                onClick={() => void controls.stop()}
              />
            </Tooltip>
          </div>
        </>
      ) : (
        <Caption1>{t("learning.mini.idle")}</Caption1>
      )}
      <div role="status" className={styles.srOnly}>
        {announcement !== null && <span key={announcement.id}>{announcement.text}</span>}
      </div>
    </main>
  );
}
