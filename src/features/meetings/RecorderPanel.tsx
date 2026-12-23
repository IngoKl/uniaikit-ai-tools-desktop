/**
 * Starts, pauses and stops the recording. While one runs it shows the time,
 * a level per source and the core's warnings; the recording is on disk from
 * the first second and goes on with the window closed.
 */
import {
  Button,
  Field,
  Input,
  MessageBar,
  MessageBarBody,
  makeStyles,
  ProgressBar,
  Select,
  Subtitle2,
  Switch,
  Text,
  tokens,
} from "@fluentui/react-components";
import { MicRegular, PauseRegular, PlayRegular, StopRegular } from "@fluentui/react-icons";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useServices } from "@/app/services";
import { Surface } from "@/components/Surface";
import { meetingErrorMessage } from "@/lib/errorMessage";
import type { MeetingLive, MeetingRecording, MeetingStopReason } from "@/platform/meetings";
import { AUDIO_KEPT_DAYS, audioDeletionDay, formatDuration, stopReasonText } from "./meetings";
import { useShareDefault } from "./sync";

const useStyles = makeStyles({
  row: { display: "flex", flexWrap: "wrap", gap: tokens.spacingHorizontalS, alignItems: "center" },
  sources: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 220px), 1fr))",
    gap: tokens.spacingHorizontalL,
    border: "none",
    margin: 0,
    padding: 0,
    minWidth: 0,
  },
  legend: { padding: 0, marginBottom: tokens.spacingVerticalS },
  source: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalXS },
  time: {
    fontSize: tokens.fontSizeHero800,
    lineHeight: tokens.lineHeightHero800,
    fontVariantNumeric: "tabular-nums",
  },
  hint: { color: tokens.colorNeutralForeground3 },
});

export function RecorderPanel({
  live,
  stopReason,
  onStarted,
  onStopped,
}: {
  live: MeetingLive | null;
  stopReason: MeetingStopReason | null;
  onStarted: (recording: MeetingRecording) => void;
  onStopped: (recording: MeetingRecording) => void;
}) {
  const styles = useStyles();
  const { t, i18n } = useTranslation();
  const { bridge } = useServices();
  const devices = useQuery({
    queryKey: ["meetings", "devices"],
    queryFn: () => bridge.meetings.devices(),
    enabled: live === null,
  });
  const [title, setTitle] = useState("");
  const [microphone, setMicrophone] = useState(true);
  const [microphoneId, setMicrophoneId] = useState("");
  const [system, setSystem] = useState(true);
  const [systemId, setSystemId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  // The last choice is the default for the next recording.
  const shareDefault = useShareDefault();
  const [chosenShare, setChosenShare] = useState<boolean | null>(null);
  const share = chosenShare ?? shareDefault.query.data ?? false;

  const act = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (caught) {
      setError(caught);
    } finally {
      setBusy(false);
    }
  };

  const start = () =>
    act(async () => {
      const recording = await bridge.meetings.start({
        title: title.trim(),
        microphone,
        microphoneId: microphoneId === "" ? null : microphoneId,
        system,
        systemId: systemId === "" ? null : systemId,
        share,
      });
      setTitle("");
      onStarted(recording);
    });
  const stop = () =>
    act(async () => {
      const recording = await bridge.meetings.stop();
      if (recording) onStopped(recording);
    });

  const audioRule = (
    <Text size={200} className={styles.hint}>
      {t("meetings.recorder.audioKept", {
        // A running recording began at least its recorded time ago.
        date: audioDeletionDay(Date.now() - (live?.elapsedSeconds ?? 0) * 1000, i18n.language),
        days: AUDIO_KEPT_DAYS,
      })}
    </Text>
  );

  const errorBar = error !== null && (
    <MessageBar intent="error" role="alert">
      <MessageBarBody>{meetingErrorMessage(t, error)}</MessageBarBody>
    </MessageBar>
  );

  if (live !== null) {
    const paused = live.state === "paused";
    return (
      <Surface aria-label={t("meetings.recorder.title")}>
        <Subtitle2 as="h2">
          {paused ? t("meetings.recorder.paused") : t("meetings.recorder.recording")}
        </Subtitle2>
        <span className={styles.time} role="timer" aria-live="off">
          {formatDuration(live.elapsedSeconds)}
        </span>
        {live.microphoneLevel !== null && (
          <Field label={t("meetings.recorder.microphoneLevel")}>
            <ProgressBar value={live.microphoneLevel} max={1} thickness="large" />
          </Field>
        )}
        {live.systemLevel !== null && (
          <Field label={t("meetings.recorder.systemLevel")}>
            <ProgressBar value={live.systemLevel} max={1} thickness="large" />
          </Field>
        )}
        {live.deviceLost && (
          <MessageBar intent="warning">
            <MessageBarBody>{t("meetings.recorder.deviceLost")}</MessageBarBody>
          </MessageBar>
        )}
        {live.lowDisk && (
          <MessageBar intent="warning">
            <MessageBarBody>{t("meetings.recorder.lowDisk")}</MessageBarBody>
          </MessageBar>
        )}
        {errorBar}
        <div className={styles.row}>
          {paused ? (
            <Button
              icon={<PlayRegular />}
              disabled={busy}
              onClick={() => void act(() => bridge.meetings.resume())}
            >
              {t("meetings.recorder.resume")}
            </Button>
          ) : (
            <Button
              icon={<PauseRegular />}
              disabled={busy}
              onClick={() => void act(() => bridge.meetings.pause())}
            >
              {t("meetings.recorder.pause")}
            </Button>
          )}
          <Button
            appearance="primary"
            icon={<StopRegular />}
            disabled={busy}
            onClick={() => void stop()}
          >
            {t("meetings.recorder.stop")}
          </Button>
        </div>
        <Text size={200} className={styles.hint}>
          {t("meetings.recorder.keepsRunning")}
        </Text>
        {audioRule}
      </Surface>
    );
  }

  const microphones = devices.data?.microphones ?? [];
  const outputs = devices.data?.outputs ?? [];
  return (
    <Surface aria-label={t("meetings.recorder.title")}>
      {stopReason !== null && (
        <MessageBar intent="warning">
          <MessageBarBody>{stopReasonText(t, stopReason)}</MessageBarBody>
        </MessageBar>
      )}
      <Field label={t("meetings.recorder.titleLabel")} hint={t("meetings.recorder.titleHint")}>
        <Input value={title} maxLength={120} onChange={(_, data) => setTitle(data.value)} />
      </Field>
      <fieldset className={styles.sources}>
        <legend className={styles.legend}>{t("meetings.recorder.sources")}</legend>
        <div className={styles.source}>
          <Switch
            label={t("meetings.recorder.microphone")}
            checked={microphone}
            onChange={(_, data) => setMicrophone(data.checked)}
          />
          <Field label={t("meetings.recorder.microphoneDevice")}>
            <Select
              value={microphoneId}
              disabled={!microphone}
              onChange={(_, data) => setMicrophoneId(data.value)}
            >
              <option value="">{t("meetings.recorder.defaultDevice")}</option>
              {microphones.map((device) => (
                <option key={device.id} value={device.id}>
                  {device.name}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <div className={styles.source}>
          <Switch
            label={t("meetings.recorder.system")}
            checked={system}
            onChange={(_, data) => setSystem(data.checked)}
          />
          <Field label={t("meetings.recorder.systemDevice")}>
            <Select
              value={systemId}
              disabled={!system}
              onChange={(_, data) => setSystemId(data.value)}
            >
              <option value="">{t("meetings.recorder.defaultDevice")}</option>
              {outputs.map((device) => (
                <option key={device.id} value={device.id}>
                  {device.name}
                </option>
              ))}
            </Select>
          </Field>
        </div>
      </fieldset>
      <Field hint={t("meetings.share.recorderHint")}>
        <Switch
          label={t("meetings.share.label")}
          checked={share}
          onChange={(_, data) => {
            setChosenShare(data.checked);
            shareDefault.mutation.mutate(data.checked);
          }}
        />
      </Field>
      <Text size={200} className={styles.hint}>
        {t("meetings.recorder.consent")}
      </Text>
      {audioRule}
      {errorBar}
      <div className={styles.row}>
        <Button
          appearance="primary"
          icon={<MicRegular />}
          disabled={busy || (!microphone && !system)}
          onClick={() => void start()}
        >
          {t("meetings.recorder.start")}
        </Button>
      </div>
    </Surface>
  );
}
