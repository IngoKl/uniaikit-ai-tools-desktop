/**
 * The Lerneinheit card: start a timer with one of the server's minute
 * choices (`timer_minute_choices`), then see the time left, pause, resume
 * or end it; at the end the wrap-up asks for the key points. The timer
 * itself runs in the native core, so it keeps going with the window closed.
 *
 * Screen readers: the clock is a `timer` (not live); a separate status
 * region says only start, pause, resume, five minutes left and the end.
 */
import {
  Body1,
  Button,
  Caption1,
  Field,
  Input,
  MessageBar,
  MessageBarBody,
  makeStyles,
  ProgressBar,
  Radio,
  RadioGroup,
  tokens,
} from "@fluentui/react-components";
import { PauseRegular, PlayRegular, StopRegular } from "@fluentui/react-icons";
import { type ReactNode, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Surface } from "@/components/Surface";
import { visuallyHidden } from "@/components/visuallyHidden";
import type { StartTimer } from "@/platform/bridge";
import { SessionWrapUp } from "./SessionWrapUp";
import { formatClock, type SessionLogEntry } from "./timerTurn";
import type { LearningTimerControls } from "./useLearningTimer";

/** The platform's `TIMER_LABEL_MAX_CHARS`. */
const LABEL_MAX_CHARS = 80;
/** Picked first when the server offers it, as on the web. */
const PREFERRED_MINUTES = 25;

const useStyles = makeStyles({
  title: { margin: 0, fontSize: tokens.fontSizeBase400, fontWeight: tokens.fontWeightSemibold },
  fieldset: {
    border: "none",
    margin: 0,
    padding: 0,
    minWidth: 0,
  },
  legend: { padding: 0, marginBottom: tokens.spacingVerticalXS },
  choices: { display: "flex", flexWrap: "wrap" },
  clockRow: { display: "flex", alignItems: "baseline", gap: tokens.spacingHorizontalM },
  clock: {
    fontSize: tokens.fontSizeHero800,
    lineHeight: tokens.lineHeightHero800,
    fontWeight: tokens.fontWeightSemibold,
    fontVariantNumeric: "tabular-nums",
  },
  meta: { color: tokens.colorNeutralForeground3 },
  actions: { display: "flex", flexWrap: "wrap", gap: tokens.spacingHorizontalS },
  srOnly: visuallyHidden,
});

export interface TimerCardProps {
  controls: LearningTimerControls;
  /** The server's `timer_minute_choices`. */
  minuteChoices: readonly number[];
  /** Started in a project conversation. */
  project?: string;
  /** Keeps a finished Lerneinheit; see `SessionWrapUp`. */
  onLog: (entry: SessionLogEntry) => Promise<void>;
  /** After „Lerneinheit starten“ started the timer (the view sends the session's opener). */
  onStarted?: (request: StartTimer) => void;
}

export function TimerCard({ controls, minuteChoices, project, onLog, onStarted }: TimerCardProps) {
  const { t } = useTranslation();
  const styles = useStyles();
  const titleId = useId();
  const legendId = useId();
  const { timer, announcement } = controls;
  const fallback = minuteChoices.includes(PREFERRED_MINUTES) ? PREFERRED_MINUTES : minuteChoices[0];
  const [minutes, setMinutes] = useState<number | undefined>(fallback);
  const [label, setLabel] = useState("");
  const [failed, setFailed] = useState(false);
  const chosen = minutes !== undefined && minuteChoices.includes(minutes) ? minutes : fallback;

  const start = async () => {
    if (chosen === undefined) return;
    setFailed(false);
    const request: StartTimer = { label, minutes: chosen, ...(project && { project }) };
    try {
      await controls.start(request);
    } catch {
      setFailed(true);
      return;
    }
    onStarted?.(request);
  };

  let body: ReactNode;
  if (timer === null) {
    body = (
      <>
        <Field label={t("learningTimer.labelField")}>
          <Input
            value={label}
            maxLength={LABEL_MAX_CHARS}
            placeholder={t("learningTimer.labelPlaceholder")}
            onChange={(_, data) => setLabel(data.value)}
          />
        </Field>
        <fieldset className={styles.fieldset}>
          <legend id={legendId} className={styles.legend}>
            {t("learningTimer.duration")}
          </legend>
          <RadioGroup
            aria-labelledby={legendId}
            layout="horizontal"
            className={styles.choices}
            value={chosen === undefined ? "" : String(chosen)}
            onChange={(_, data) => setMinutes(Number(data.value))}
          >
            {minuteChoices.map((choice) => (
              <Radio
                key={choice}
                value={String(choice)}
                label={t("learningTimer.minutes", { minutes: choice })}
              />
            ))}
          </RadioGroup>
        </fieldset>
        {failed && (
          <MessageBar intent="error" role="alert">
            <MessageBarBody>{t("learningTimer.startFailed")}</MessageBarBody>
          </MessageBar>
        )}
        <div className={styles.actions}>
          <Button
            appearance="primary"
            icon={<PlayRegular />}
            disabled={chosen === undefined}
            onClick={() => void start()}
          >
            {t("learningTimer.start")}
          </Button>
        </div>
      </>
    );
  } else if (timer.state === "done") {
    body = <SessionWrapUp timer={timer} onLog={onLog} onClose={controls.stop} />;
  } else {
    const total = timer.totalMinutes * 60;
    const paused = timer.state === "paused";
    body = (
      <>
        {timer.label !== "" && <Body1>{timer.label}</Body1>}
        <div className={styles.clockRow}>
          <span
            role="timer"
            className={styles.clock}
            aria-label={t("learningTimer.remaining", {
              clock: formatClock(timer.remainingSeconds),
            })}
          >
            {formatClock(timer.remainingSeconds)}
          </span>
          <Caption1 className={styles.meta}>
            {paused ? t("learningTimer.statePaused") : t("learningTimer.stateRunning")}
            {" · "}
            {t("learningTimer.minutes", { minutes: timer.totalMinutes })}
          </Caption1>
        </div>
        <ProgressBar
          aria-label={t("learningTimer.progress")}
          value={total > 0 ? Math.min(1, timer.workedSeconds / total) : 0}
          thickness="large"
        />
        <div className={styles.actions}>
          <Button
            icon={paused ? <PlayRegular /> : <PauseRegular />}
            onClick={() => void (paused ? controls.resume() : controls.pause())}
          >
            {paused ? t("learningTimer.resume") : t("learningTimer.pause")}
          </Button>
          <Button icon={<StopRegular />} onClick={() => void controls.stop()}>
            {t("learningTimer.stop")}
          </Button>
        </div>
      </>
    );
  }

  return (
    <Surface compact aria-labelledby={titleId}>
      <h2 id={titleId} className={styles.title}>
        {t("learningTimer.title")}
      </h2>
      {body}
      <div role="status" className={styles.srOnly}>
        {announcement !== null && <span key={announcement.id}>{announcement.text}</span>}
      </div>
    </Surface>
  );
}
