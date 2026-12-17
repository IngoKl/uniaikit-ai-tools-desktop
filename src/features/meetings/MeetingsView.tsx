/**
 * Meetings: record the microphone and the PC's sound, keep every recording
 * on this PC, transcribe it with the platform and analyse the transcript
 * with its text tools (contract 1.4.0, tag `meetings`).
 */
import {
  Badge,
  Button,
  Caption1,
  MessageBar,
  MessageBarBody,
  makeStyles,
  mergeClasses,
  Spinner,
  Subtitle2,
  shorthands,
  Text,
  tokens,
} from "@fluentui/react-components";
import { useNavigate } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { useClientConfig } from "@/auth/session";
import { ErrorState } from "@/components/ErrorState";
import { PageHeader } from "@/components/PageHeader";
import { Surface } from "@/components/Surface";
import type { MeetingRecording } from "@/platform/meetings";
import {
  formatDuration,
  recordingTitle,
  useLiveRecording,
  useMeetingEvents,
  useMeetingRecorder,
  useRecordings,
} from "./meetings";
import { RecorderPanel } from "./RecorderPanel";
import { RecordingDetail } from "./RecordingDetail";

const useStyles = makeStyles({
  root: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalL },
  columns: {
    display: "grid",
    gridTemplateColumns: "minmax(240px, 320px) minmax(0, 1fr)",
    gap: tokens.spacingHorizontalXL,
    alignItems: "start",
    "@media (max-width: 900px)": { gridTemplateColumns: "minmax(0, 1fr)" },
  },
  list: {
    listStyleType: "none",
    margin: 0,
    padding: 0,
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalXXS,
  },
  item: {
    width: "100%",
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    textAlign: "start",
    gap: tokens.spacingVerticalXXS,
    paddingTop: tokens.spacingVerticalS,
    paddingBottom: tokens.spacingVerticalS,
    minWidth: 0,
  },
  current: {
    backgroundColor: tokens.colorNeutralBackground1Selected,
    ...shorthands.borderColor(tokens.colorNeutralStroke1),
  },
  itemTitle: { overflowWrap: "anywhere" },
  itemMeta: {
    display: "flex",
    flexWrap: "wrap",
    gap: tokens.spacingHorizontalXS,
    alignItems: "center",
    color: tokens.colorNeutralForeground3,
  },
  muted: { color: tokens.colorNeutralForeground3 },
});

export function MeetingsView({ selectedId }: { selectedId?: string | undefined }) {
  const styles = useStyles();
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const config = useClientConfig();
  const switchedOn = config.data?.features.meeting_recorder === true;
  const recorder = useMeetingRecorder(switchedOn);
  const stopReason = useMeetingEvents();
  const live = useLiveRecording();
  const recordings = useRecordings();

  const select = (id: string | undefined) =>
    void navigate({ to: "/meetings", search: id === undefined ? {} : { r: id } });

  const list = recordings.data ?? [];
  const selected = list.find((recording) => recording.id === selectedId) ?? null;
  // `undefined` while the tools load; `null` when the platform offers none.
  const recorderConfig = !config.isSuccess
    ? undefined
    : !switchedOn || recorder.isError
      ? null
      : recorder.data;

  return (
    <div className={styles.root}>
      <PageHeader title={t("meetings.title")} lead={t("meetings.lead")} />
      {config.isSuccess && !switchedOn && (
        <MessageBar intent="info">
          <MessageBarBody>
            {t("meetings.disabled", { platform: config.data.platform_name })}
          </MessageBarBody>
        </MessageBar>
      )}
      {switchedOn && (
        <RecorderPanel
          live={live}
          stopReason={live === null ? stopReason : null}
          onStarted={(recording) => select(recording.id)}
          onStopped={(recording) => select(recording.id)}
        />
      )}
      <div className={styles.columns}>
        <Surface aria-labelledby="meetings-list">
          <Subtitle2 as="h2" id="meetings-list">
            {t("meetings.list.title")}
          </Subtitle2>
          {recordings.isPending ? (
            <Spinner size="tiny" label={t("app.loading")} labelPosition="after" />
          ) : recordings.isError ? (
            <ErrorState error={recordings.error} onRetry={() => void recordings.refetch()} />
          ) : list.length === 0 ? (
            <Text className={styles.muted}>{t("meetings.list.empty")}</Text>
          ) : (
            <ul className={styles.list}>
              {list.map((recording) => (
                <li key={recording.id}>
                  <RecordingItem
                    recording={recording}
                    current={recording.id === selected?.id}
                    locale={i18n.language}
                    onOpen={() => select(recording.id)}
                  />
                </li>
              ))}
            </ul>
          )}
        </Surface>
        {selected !== null ? (
          <Surface aria-label={recordingTitle(selected, i18n.language)}>
            <RecordingDetail
              key={selected.id}
              recording={selected}
              recorder={recorderConfig}
              onDeleted={() => select(undefined)}
            />
          </Surface>
        ) : (
          list.length > 0 && (
            <Surface>
              <Text className={styles.muted}>{t("meetings.list.choose")}</Text>
            </Surface>
          )
        )}
      </div>
    </div>
  );
}

function RecordingItem({
  recording,
  current,
  locale,
  onOpen,
}: {
  recording: MeetingRecording;
  current: boolean;
  locale: string;
  onOpen: () => void;
}) {
  const styles = useStyles();
  const { t } = useTranslation();
  const when = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(
    new Date(recording.createdAtMs),
  );
  const status = statusBadge(t, recording);
  return (
    <Button
      appearance="subtle"
      className={mergeClasses(styles.item, current && styles.current)}
      aria-current={current ? "true" : undefined}
      onClick={onOpen}
    >
      <Text weight="semibold" className={styles.itemTitle}>
        {recordingTitle(recording, locale)}
      </Text>
      <Caption1 className={styles.itemMeta}>
        {/* An untitled recording is already named by its date. */}
        <span>
          {recording.title.trim() === ""
            ? formatDuration(recording.durationSeconds)
            : `${when} · ${formatDuration(recording.durationSeconds)}`}
        </span>
        {status !== null && (
          <Badge appearance="tint" color={status.color} size="small">
            {status.label}
          </Badge>
        )}
      </Caption1>
    </Button>
  );
}

function statusBadge(
  t: TFunction,
  recording: MeetingRecording,
): { label: string; color: "brand" | "success" | "warning" | "danger" | "informative" } | null {
  if (recording.state === "recording")
    return { label: t("meetings.badge.recording"), color: "danger" };
  if (recording.state === "paused") return { label: t("meetings.badge.paused"), color: "warning" };
  if (recording.state === "interrupted") {
    return { label: t("meetings.badge.interrupted"), color: "warning" };
  }
  switch (recording.transcript.status) {
    case "running":
      return { label: t("meetings.badge.transcribing"), color: "brand" };
    case "done":
      return recording.analyses.length > 0
        ? { label: t("meetings.badge.analysed"), color: "success" }
        : { label: t("meetings.badge.transcribed"), color: "informative" };
    case "partial":
    case "failed":
      return { label: t("meetings.badge.incomplete"), color: "warning" };
    default:
      return null;
  }
}
