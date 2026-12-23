/**
 * Meetings: record the microphone and the PC's sound, keep every recording
 * on this PC, transcribe it with the platform and analyze the transcript
 * with its text tools (tag `meetings`). Recordings the person
 * shares, and meetings made on the web, are in the platform's „Meetings“
 * (`sync.ts`). The search box filters both lists (`search.ts`).
 */
import {
  Badge,
  Button,
  Caption1,
  MessageBar,
  MessageBarActions,
  MessageBarBody,
  makeStyles,
  mergeClasses,
  SearchBox,
  Spinner,
  Subtitle2,
  shorthands,
  Text,
  tokens,
} from "@fluentui/react-components";
import { ArrowLeftRegular, MicRegular } from "@fluentui/react-icons";
import { useNavigate } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useClientConfig } from "@/auth/session";
import { currentEntryBar } from "@/components/currentEntryBar";
import { ErrorState } from "@/components/ErrorState";
import { PageHeader } from "@/components/PageHeader";
import { rowMark } from "@/components/rowMark";
import { Surface } from "@/components/Surface";
import { errorMessage } from "@/lib/errorMessage";
import type { MeetingRecording } from "@/platform/meetings";
import {
  formatDuration,
  recordingTitle,
  stopReasonText,
  useLiveRecording,
  useMeetingEvents,
  useMeetingRecorder,
  useRecordings,
} from "./meetings";
import { PlatformMeetingView } from "./PlatformMeetingView";
import { RecorderPanel } from "./RecorderPanel";
import { RecordingDetail } from "./RecordingDetail";
import { type MeetingMatch, useMeetingSearch } from "./search";
import { useMeetingSession } from "./session";
import { type MeetingSummary, useMeetingSync, usePlatformMeetings } from "./sync";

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
    ...rowMark,
    backgroundColor: tokens.colorNeutralBackground1Selected,
    ...shorthands.borderColor(tokens.colorNeutralStroke1),
    ...currentEntryBar,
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
  excerpt: {
    color: tokens.colorNeutralForeground2,
    overflowWrap: "anywhere",
    display: "-webkit-box",
    WebkitLineClamp: 3,
    WebkitBoxOrient: "vertical",
    overflow: "hidden",
  },
  searchStatus: { minHeight: tokens.lineHeightBase200, color: tokens.colorNeutralForeground3 },
});

export function MeetingsView({
  selectedId,
  platformId,
  recorderOpen = false,
}: {
  selectedId?: string | undefined;
  /** A meeting that is only on the platform (`?p=`). */
  platformId?: string | undefined;
  /** Shows the recorder on its own (`?view=new`) instead of the list. */
  recorderOpen?: boolean;
}) {
  const styles = useStyles();
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const config = useClientConfig();
  const switchedOn = config.data?.features.meeting_recorder === true;
  const recorder = useMeetingRecorder(switchedOn);
  const stopReason = useMeetingEvents();
  const live = useLiveRecording();
  const recordings = useRecordings();
  const platform = usePlatformMeetings(switchedOn);
  const { edits } = useMeetingSession();
  const sync = useMeetingSync(recordings.data, platform.data, edits);
  const [query, setQuery] = useState("");
  // After a delete the detail and its button are gone; focus goes to the list.
  const [deleted, setDeleted] = useState(false);

  const select = (id: string | undefined) =>
    void navigate({ to: "/meetings", search: id === undefined ? {} : { r: id } });
  const selectPlatform = (id: string) => void navigate({ to: "/meetings", search: { p: id } });
  const openRecorder = () => void navigate({ to: "/meetings", search: { view: "new" } });

  const list = recordings.data ?? [];
  const selected = list.find((recording) => recording.id === selectedId) ?? null;
  const summaries = platform.data ?? [];
  const linked = new Set(list.map((recording) => recording.share.platformId));
  const platformOnly = summaries.filter((meeting) => !linked.has(meeting.id));
  const search = useMeetingSearch(query, list, switchedOn, i18n.language);
  const searching = search.query !== "";
  const shownRecordings = searching
    ? list.flatMap((recording) => {
        const match = search.recording(recording);
        return match === null ? [] : [{ recording, match }];
      })
    : list.map((recording) => ({ recording, match: null }));
  const shownPlatform = searching
    ? platformOnly.flatMap((meeting) => {
        const match = search.platform(meeting.id);
        return match === null ? [] : [{ meeting, match }];
      })
    : platformOnly.map((meeting) => ({ meeting, match: null }));
  const matchCount = shownRecordings.length + shownPlatform.length;
  const selectedPlatform =
    selected === null ? (platformOnly.find((meeting) => meeting.id === platformId) ?? null) : null;
  useEffect(() => {
    if (!deleted || selected !== null) return;
    setDeleted(false);
    document.getElementById("meetings-list")?.focus();
  }, [deleted, selected]);
  // `undefined` while the tools load; `null` when the platform offers none.
  const recorderConfig =
    config.data === undefined
      ? undefined
      : !switchedOn || (recorder.isError && recorder.data === undefined)
        ? null
        : recorder.data;

  const disabledBar = config.data !== undefined && !switchedOn && (
    <MessageBar intent="info">
      <MessageBarBody>
        {t("meetings.disabled", { platform: config.data.platform_name })}
      </MessageBarBody>
    </MessageBar>
  );

  if (recorderOpen && switchedOn) {
    return (
      <div className={styles.root}>
        <PageHeader
          title={t("meetings.newRecording")}
          actions={
            <Button icon={<ArrowLeftRegular />} onClick={() => select(undefined)}>
              {t("meetings.backToList")}
            </Button>
          }
        />
        <RecorderPanel
          live={live}
          stopReason={live === null ? stopReason : null}
          onStarted={() => {}}
          onStopped={(recording) => select(recording.id)}
        />
      </div>
    );
  }

  return (
    <div className={styles.root}>
      <PageHeader
        title={t("meetings.title")}
        lead={t("meetings.lead")}
        actions={
          switchedOn &&
          live === null && (
            <Button appearance="primary" icon={<MicRegular />} onClick={openRecorder}>
              {t("meetings.newRecording")}
            </Button>
          )
        }
      />
      {disabledBar}
      {switchedOn && live !== null && (
        <MessageBar intent="warning">
          <MessageBarBody>
            {t("meetings.liveBanner", { time: formatDuration(live.elapsedSeconds) })}
          </MessageBarBody>
          <MessageBarActions>
            <Button onClick={openRecorder}>{t("meetings.openLive")}</Button>
          </MessageBarActions>
        </MessageBar>
      )}
      {sync.conflicts.length > 0 && (
        <MessageBar intent="warning">
          <MessageBarBody>
            {t("meetings.share.conflicts", { count: sync.conflicts.length })}
          </MessageBarBody>
        </MessageBar>
      )}
      {sync.error !== null && (
        <MessageBar intent="error" role="alert">
          <MessageBarBody>
            {t("meetings.share.syncFailed", { reason: errorMessage(t, sync.error) })}
          </MessageBarBody>
        </MessageBar>
      )}
      {switchedOn && live === null && stopReason !== null && (
        <MessageBar intent="warning">
          <MessageBarBody>{stopReasonText(t, stopReason)}</MessageBarBody>
        </MessageBar>
      )}
      <div className={styles.columns}>
        <Surface aria-labelledby="meetings-list">
          <SearchBox
            value={query}
            onChange={(_, data) => setQuery(data.value)}
            placeholder={t("meetings.search.placeholder")}
            aria-label={t("meetings.search.label")}
            dismiss={{ "aria-label": t("app.clearSearch") }}
          />
          <Caption1 role="status" className={styles.searchStatus}>
            {!searching
              ? null
              : search.pending
                ? t("meetings.search.pending")
                : matchCount === 0
                  ? t("meetings.search.noMatches", { query: search.query })
                  : t("meetings.search.count", { count: matchCount })}
          </Caption1>
          {searching && search.platformError !== null && (
            <MessageBar intent="warning">
              <MessageBarBody>
                {t("meetings.search.platformFailed", {
                  reason: errorMessage(t, search.platformError),
                })}
              </MessageBarBody>
            </MessageBar>
          )}
          <Subtitle2 as="h2" id="meetings-list" tabIndex={-1}>
            {t("meetings.list.title")}
          </Subtitle2>
          {recordings.isPending ? (
            <Spinner size="tiny" label={t("app.loading")} labelPosition="after" />
          ) : recordings.data === undefined ? (
            <ErrorState error={recordings.error} onRetry={() => void recordings.refetch()} />
          ) : list.length === 0 ? (
            <Text className={styles.muted}>{t("meetings.list.empty")}</Text>
          ) : shownRecordings.length === 0 ? null : (
            <ul className={styles.list} aria-labelledby="meetings-list">
              {shownRecordings.map(({ recording, match }) => (
                <li key={recording.id}>
                  <RecordingItem
                    recording={recording}
                    match={match}
                    current={recording.id === selected?.id}
                    locale={i18n.language}
                    onOpen={() => select(recording.id)}
                  />
                </li>
              ))}
            </ul>
          )}
          {platform.isError && platform.data === undefined && (
            <>
              <Subtitle2 as="h2">{t("meetings.platform.title")}</Subtitle2>
              <ErrorState error={platform.error} onRetry={() => void platform.refetch()} />
            </>
          )}
          {shownPlatform.length > 0 && (
            <>
              <Subtitle2 as="h2" id="meetings-platform">
                {t("meetings.platform.title")}
              </Subtitle2>
              <ul className={styles.list} aria-labelledby="meetings-platform">
                {shownPlatform.map(({ meeting, match }) => (
                  <li key={meeting.id}>
                    <PlatformItem
                      meeting={meeting}
                      match={match}
                      current={meeting.id === selectedPlatform?.id}
                      locale={i18n.language}
                      onOpen={() => selectPlatform(meeting.id)}
                    />
                  </li>
                ))}
              </ul>
            </>
          )}
        </Surface>
        {selectedPlatform !== null ? (
          <Surface aria-label={selectedPlatform.title}>
            <PlatformMeetingView key={selectedPlatform.id} summary={selectedPlatform} />
          </Surface>
        ) : selected !== null ? (
          <Surface aria-label={recordingTitle(selected, i18n.language)}>
            <RecordingDetail
              key={selected.id}
              recording={selected}
              recorder={recorderConfig}
              onDeleted={() => {
                setDeleted(true);
                select(undefined);
              }}
              sharing={
                platform.data !== undefined
                  ? {
                      platform: summaries.find((m) => m.id === selected.share.platformId),
                      conflict: sync.conflicts.find((c) => c.recordingId === selected.id),
                      onResolve: (choice) => sync.resolve(selected.id, choice),
                    }
                  : null
              }
            />
          </Surface>
        ) : (
          (list.length > 0 || platformOnly.length > 0) && (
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
  match,
  current,
  locale,
  onOpen,
}: {
  recording: MeetingRecording;
  match: MeetingMatch | null;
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
          <Badge appearance="tint" color={status.color}>
            {status.label}
          </Badge>
        )}
      </Caption1>
      <MatchLine match={match} />
    </Button>
  );
}

function PlatformItem({
  meeting,
  match,
  current,
  locale,
  onOpen,
}: {
  meeting: MeetingSummary;
  match: MeetingMatch | null;
  current: boolean;
  locale: string;
  onOpen: () => void;
}) {
  const styles = useStyles();
  const { t } = useTranslation();
  const when = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(
    new Date(meeting.recorded_at ?? meeting.created_at),
  );
  return (
    <Button
      appearance="subtle"
      className={mergeClasses(styles.item, current && styles.current)}
      aria-current={current ? "true" : undefined}
      onClick={onOpen}
    >
      <Text weight="semibold" className={styles.itemTitle}>
        {meeting.title}
      </Text>
      <Caption1 className={styles.itemMeta}>
        <span>
          {meeting.duration_seconds != null
            ? `${when} · ${formatDuration(meeting.duration_seconds)}`
            : when}
        </span>
        <Badge appearance="tint" color="informative">
          {meeting.origin_app === "web"
            ? t("meetings.platform.badgeWeb")
            : t("meetings.platform.badgePlatform")}
        </Badge>
      </Caption1>
      <MatchLine match={match} />
    </Button>
  );
}

/** Where a search hit lies; a hit in the title needs no line, the title shows it. */
function MatchLine({ match }: { match: MeetingMatch | null }) {
  const styles = useStyles();
  const { t } = useTranslation();
  if (match === null || match.in === "title") return null;
  return (
    <Caption1 className={styles.excerpt}>{`${matchPlace(t, match.in)}: ${match.excerpt}`}</Caption1>
  );
}

function matchPlace(t: TFunction, place: string): string {
  switch (place) {
    case "speaker":
      return t("meetings.search.in.speaker");
    case "transcript":
      return t("meetings.search.in.transcript");
    case "note":
      return t("meetings.search.in.note");
    case "title":
      return t("meetings.search.in.title");
    default:
      return t("meetings.search.in.other");
  }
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
        ? { label: t("meetings.badge.analyzed"), color: "success" }
        : { label: t("meetings.badge.transcribed"), color: "informative" };
    case "partial":
    case "failed":
      return { label: t("meetings.badge.incomplete"), color: "warning" };
    default:
      return null;
  }
}
