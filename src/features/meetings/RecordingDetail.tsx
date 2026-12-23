/**
 * One recording: its details, file actions and sharing, then two steps.
 * „Bearbeiten“: the transcript (started, resumed or corrected here; the core
 * uploads the audio part by part, or recognizes it on this PC with
 * dictation's model) and the analyses run on it. „Ansehen und exportieren“:
 * what came of it (`MeetingResults`). Both panels stay mounted, so a running
 * transcription or analysis goes on while the other step is shown. Unsaved
 * corrections and analysis runs live in the meetings session (`session.tsx`),
 * so they survive leaving the recording.
 */
import {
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
  Spinner,
  Subtitle1,
  Subtitle2,
  Tab,
  TabList,
  Text,
  Textarea,
  tokens,
} from "@fluentui/react-components";
import {
  ArrowDownloadRegular,
  ArrowSyncRegular,
  DeleteRegular,
  DismissRegular,
  FolderOpenRegular,
  RenameRegular,
  SaveRegular,
  TextBulletListSquareRegular,
} from "@fluentui/react-icons";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { MeetingRecorder } from "@/api/types";
import { SURFACE_GRAIN } from "@/app/atmosphere";
import { useServices } from "@/app/services";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { useDictationState } from "@/features/dictation/useDictation";
import { meetingErrorMessage, transcriptErrorMessage } from "@/lib/errorMessage";
import { formatBytes } from "@/lib/format";
import type { MeetingRecording, TranscribeMeeting } from "@/platform/meetings";
import { AnalysisPanel } from "./AnalysisPanel";
import { MeetingResults } from "./MeetingResults";
import {
  AUDIO_KEPT_DAYS,
  audioDeletionDay,
  canTranscribe,
  fileStem,
  formatDuration,
  LOCAL_PART_BYTES,
  LOCAL_PART_SECONDS,
  localTranscriptionModel,
  recordingTitle,
  type TranscriptionPlace,
  useTranscript,
} from "./meetings";
import { SharePanel } from "./SharePanel";
import { useMeetingSession } from "./session";
import type { Conflict, ConflictChoice, MeetingSummary } from "./sync";

/** `undefined` while it loads, `null` when the platform offers none. */
type MeetingRecorderConfig = MeetingRecorder;

const useStyles = makeStyles({
  inset: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalM,
    padding: tokens.spacingHorizontalL,
    borderRadius: tokens.borderRadiusXLarge,
    backgroundColor: tokens.colorNeutralBackground3,
    backgroundImage: SURFACE_GRAIN,
  },
  root: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalL, minWidth: 0 },
  header: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalXS },
  row: { display: "flex", flexWrap: "wrap", gap: tokens.spacingHorizontalS, alignItems: "center" },
  meta: { color: tokens.colorNeutralForeground3 },
  grow: { flexGrow: 1, minWidth: "min(100%, 200px)" },
  transcript: { minHeight: "240px" },
  // `display: flex` would beat the browser's `[hidden] { display: none }`.
  panel: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalL,
    "&[hidden]": { display: "none" },
  },
});

type Step = "edit" | "view";

export function RecordingDetail({
  recording,
  recorder,
  onDeleted,
  sharing,
}: {
  recording: MeetingRecording;
  recorder: MeetingRecorderConfig | null | undefined;
  onDeleted: () => void;
  /** Offered while the platform keeps meetings; `null` hides sharing. */
  sharing: {
    platform: MeetingSummary | undefined;
    conflict: Conflict | undefined;
    onResolve: (choice: ConflictChoice) => Promise<void>;
  } | null;
}) {
  const styles = useStyles();
  const { t, i18n } = useTranslation();
  const { bridge } = useServices();
  const [renaming, setRenaming] = useState(false);
  const [title, setTitle] = useState(recording.title);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmRestart, setConfirmRestart] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const session = useMeetingSession();
  // A recording with analyses opens on what came of it; otherwise, or while
  // a draft or an unsettled run waits there, on the work.
  const [step, setStep] = useState<Step>(() =>
    recording.analyses.length > 0 &&
    !session.drafts.has(recording.id) &&
    !session.unsettled(recording.id)
      ? "view"
      : "edit",
  );
  // The platform has a copy once a sync went through; deleting here leaves it.
  const onPlatform = recording.share.revision !== null || sharing?.platform !== undefined;
  const dictation = useDictationState();
  const localModel = localTranscriptionModel(dictation.data);
  const platformOffered = recorder?.transcription != null;
  const [chosenPlace, setChosenPlace] = useState<TranscriptionPlace>("local");
  // This PC by default when a model is installed; the audio then stays here.
  const place: TranscriptionPlace | null =
    localModel !== null && (chosenPlace === "local" || !platformOffered)
      ? "local"
      : platformOffered
        ? "platform"
        : null;
  const live = recording.state === "recording" || recording.state === "paused";
  const name = recordingTitle(recording, i18n.language);

  const act = async (action: () => Promise<void>) => {
    setError(null);
    setNotice(null);
    try {
      await action();
    } catch (caught) {
      setError(caught);
    }
  };

  const created = new Intl.DateTimeFormat(i18n.language, {
    dateStyle: "full",
    timeStyle: "short",
  }).format(new Date(recording.createdAtMs));
  const sources = [
    recording.sources.microphone && t("meetings.detail.sourceMicrophone"),
    recording.sources.system && t("meetings.detail.sourceSystem"),
  ]
    .filter(Boolean)
    .join(" + ");

  return (
    <div className={styles.root}>
      <header className={styles.header}>
        {renaming ? (
          <form
            className={styles.row}
            onSubmit={(event) => {
              event.preventDefault();
              void act(async () => {
                await bridge.meetings.rename(recording.id, title);
                setRenaming(false);
              });
            }}
          >
            <Field label={t("meetings.detail.titleLabel")} className={styles.grow}>
              <Input
                value={title}
                maxLength={120}
                autoFocus
                onChange={(_, data) => setTitle(data.value)}
              />
            </Field>
            <Button type="submit" appearance="primary" icon={<SaveRegular />}>
              {t("meetings.detail.saveTitle")}
            </Button>
            <Button icon={<DismissRegular />} onClick={() => setRenaming(false)}>
              {t("meetings.detail.cancel")}
            </Button>
          </form>
        ) : (
          <Subtitle1 as="h2">{name}</Subtitle1>
        )}
        <Caption1 className={styles.meta}>
          {t("meetings.detail.meta", {
            date: created,
            duration: formatDuration(recording.durationSeconds),
            size: formatBytes(recording.bytes, i18n.language),
            sources,
          })}
        </Caption1>
        <Caption1 className={styles.meta}>
          {recording.audioRemoved
            ? t("meetings.detail.audioRemoved", { days: AUDIO_KEPT_DAYS })
            : t("meetings.detail.audioUntil", {
                date: audioDeletionDay(recording.createdAtMs, i18n.language),
                days: AUDIO_KEPT_DAYS,
              })}
        </Caption1>
      </header>

      {!renaming && (
        <div className={styles.row}>
          <Button
            icon={<RenameRegular />}
            onClick={() => {
              setTitle(recording.title);
              setRenaming(true);
            }}
          >
            {t("meetings.detail.rename")}
          </Button>
          <Button
            icon={<ArrowDownloadRegular />}
            disabled={live || recording.audioRemoved === true}
            onClick={() =>
              void act(async () => {
                const saved = await bridge.meetings.exportAudio(recording.id, fileStem(name));
                if (saved) setNotice(t("meetings.detail.exported", { file: saved.fileName }));
              })
            }
          >
            {t("meetings.detail.export")}
          </Button>
          <Button
            icon={<FolderOpenRegular />}
            onClick={() => void act(() => bridge.meetings.reveal(recording.id))}
          >
            {t("meetings.detail.reveal")}
          </Button>
          <Button icon={<DeleteRegular />} disabled={live} onClick={() => setConfirmDelete(true)}>
            {t("meetings.detail.delete")}
          </Button>
        </div>
      )}

      {recording.state === "interrupted" && !recording.audioRemoved && (
        <MessageBar intent="info">
          <MessageBarBody>{t("meetings.detail.interrupted")}</MessageBarBody>
        </MessageBar>
      )}
      {live && (
        <MessageBar intent="info">
          <MessageBarBody>{t("meetings.detail.stillRecording")}</MessageBarBody>
        </MessageBar>
      )}
      {error !== null && (
        <MessageBar intent="error" role="alert">
          <MessageBarBody>{meetingErrorMessage(t, error)}</MessageBarBody>
        </MessageBar>
      )}
      <div role="status">{notice}</div>

      {!live && sharing !== null && (
        <SharePanel
          recording={recording}
          platform={sharing.platform}
          conflict={sharing.conflict}
          onResolve={sharing.onResolve}
        />
      )}

      {!live && (
        <>
          <TabList
            selectedValue={step}
            onTabSelect={(_, data) => setStep(data.value === "view" ? "view" : "edit")}
            aria-label={t("meetings.steps.label")}
          >
            <Tab value="edit" id={`step-edit-${recording.id}`}>
              {t("meetings.steps.edit")}
            </Tab>
            <Tab value="view" id={`step-view-${recording.id}`}>
              {t("meetings.steps.view")}
            </Tab>
          </TabList>
          <div
            role="tabpanel"
            aria-labelledby={`step-edit-${recording.id}`}
            className={styles.panel}
            hidden={step !== "edit"}
          >
            <TranscriptSection
              recording={recording}
              recorder={recorder}
              localModel={localModel}
              loading={recorder === undefined || dictation.isPending}
              place={place}
              onPlace={platformOffered && localModel !== null ? setChosenPlace : null}
              onError={setError}
              onRestart={() => setConfirmRestart(true)}
            />
            {recording.transcript.chars > 0 && recorder != null && (
              <AnalysisPanel
                recording={recording}
                analyses={recorder.analyses}
                onShowResults={() => setStep("view")}
              />
            )}
          </div>
          <div
            role="tabpanel"
            aria-labelledby={`step-view-${recording.id}`}
            className={styles.panel}
            hidden={step !== "view"}
          >
            <MeetingResults recording={recording} onEdit={() => setStep("edit")} />
          </div>
        </>
      )}

      <ConfirmDialog
        open={confirmDelete}
        title={t("meetings.detail.deleteTitle")}
        text={t(onPlatform ? "meetings.detail.deleteSyncedText" : "meetings.detail.deleteText", {
          title: name,
        })}
        confirmLabel={t("meetings.detail.delete")}
        destructive
        onClose={() => setConfirmDelete(false)}
        onConfirm={() => {
          setConfirmDelete(false);
          void act(async () => {
            await bridge.meetings.remove(recording.id);
            session.forget(recording.id);
            onDeleted();
          });
        }}
      />
      <ConfirmDialog
        open={confirmRestart}
        title={t("meetings.transcript.restartTitle")}
        text={t("meetings.transcript.restartText")}
        confirmLabel={t("meetings.transcript.restart")}
        onClose={() => setConfirmRestart(false)}
        onConfirm={() => {
          setConfirmRestart(false);
          if (place !== null) {
            void act(async () => {
              await bridge.meetings.transcribe(
                recording.id,
                transcribeRequest(recorder, place, true),
              );
              // The new transcript replaces the corrections, as the dialog says.
              session.dropDraft(recording.id);
            });
          }
        }}
      />
    </div>
  );
}

function transcribeRequest(
  recorder: MeetingRecorderConfig | null | undefined,
  place: TranscriptionPlace,
  restart: boolean,
): TranscribeMeeting {
  const local = place === "local";
  return {
    toolId: local ? "" : (recorder?.transcription?.id ?? ""),
    fields: local ? {} : (recorder?.transcription_fields ?? {}),
    // The platform's limits whenever known, so the plan (and parts done) carry over.
    maxPartBytes: recorder?.max_part_bytes ?? LOCAL_PART_BYTES,
    maxPartSeconds: recorder?.max_part_seconds ?? LOCAL_PART_SECONDS,
    restart,
    local,
  };
}

function TranscriptSection({
  recording,
  recorder,
  localModel,
  loading,
  place,
  onPlace,
  onError,
  onRestart,
}: {
  recording: MeetingRecording;
  recorder: MeetingRecorderConfig | null | undefined;
  /** The installed dictation model's label; `null`: none. */
  localModel: string | null;
  loading: boolean;
  /** `null`: neither this PC nor the platform can transcribe. */
  place: TranscriptionPlace | null;
  /** Offered while both places can; `null` hides the choice. */
  onPlace: ((place: TranscriptionPlace) => void) | null;
  onError: (error: unknown) => void;
  onRestart: () => void;
}) {
  const styles = useStyles();
  const { t } = useTranslation();
  const { bridge } = useServices();
  const info = recording.transcript;
  const transcript = useTranscript(recording.id, info.chars);
  const { drafts, setDraft, dropDraft, draftSaved } = useMeetingSession();
  const entry = drafts.get(recording.id);
  const draft = entry?.text ?? null;
  const running = info.status === "running";
  const text = transcript.data ?? "";
  const dirty = draft !== null && draft !== text;
  // Another writer (the web's version, further parts) since the typing began.
  const overtaken = dirty && transcript.isSuccess && entry?.base !== text;
  const problem = transcriptErrorMessage(t, info);

  // A new transcript (another part done) replaces an unchanged draft.
  useEffect(() => {
    if (transcript.isSuccess && draft === text) dropDraft(recording.id);
  }, [transcript.isSuccess, draft, text, dropDraft, recording.id]);

  const transcribe = (restart: boolean) => {
    if (place === null) return;
    void bridge.meetings
      .transcribe(recording.id, transcribeRequest(recorder, place, restart))
      .catch(onError);
  };

  const statusText = (() => {
    switch (info.status) {
      case "running":
        return info.partsTotal > 0
          ? t("meetings.transcript.running", { done: info.partsDone, total: info.partsTotal })
          : t("meetings.transcript.starting");
      case "done":
        // An error on a finished transcript: a new run failed and the old text stayed.
        if (info.errorCode !== undefined) return t("meetings.transcript.kept");
        return info.edited ? t("meetings.transcript.edited") : t("meetings.transcript.done");
      case "partial":
        return t(
          info.previousKept ? "meetings.transcript.partialKept" : "meetings.transcript.partial",
          { done: info.partsDone, total: info.partsTotal },
        );
      case "failed":
        return t("meetings.transcript.failed");
      case "none":
        return t("meetings.transcript.none");
      default:
        return t("meetings.transcript.unknown");
    }
  })();

  return (
    <section className={styles.inset} aria-labelledby={`transcript-${recording.id}`}>
      <Subtitle2 as="h3" id={`transcript-${recording.id}`}>
        {t("meetings.transcript.title")}
      </Subtitle2>
      <div role="status" aria-live="polite">
        <Text>{statusText}</Text>
      </div>
      {running && info.partsTotal > 0 && (
        <ProgressBar
          value={info.partsDone}
          max={info.partsTotal}
          aria-label={t("meetings.transcript.progress")}
        />
      )}
      {problem !== null && !running && (
        <MessageBar
          intent={info.errorCode === "canceled" ? "info" : "error"}
          role={info.errorCode === "canceled" ? "status" : "alert"}
        >
          <MessageBarBody>{problem}</MessageBarBody>
        </MessageBar>
      )}

      {place === null && loading ? (
        <Spinner size="tiny" label={t("app.loading")} labelPosition="after" />
      ) : place === null ? (
        <MessageBar intent="warning">
          <MessageBarBody>{t("meetings.transcript.notAllowed")}</MessageBarBody>
        </MessageBar>
      ) : (
        <>
          {onPlace !== null && !running && (
            <Field label={t("meetings.transcript.place")}>
              <RadioGroup
                value={place}
                onChange={(_, data) => onPlace(data.value === "platform" ? "platform" : "local")}
              >
                <Radio
                  value="local"
                  label={t("meetings.transcript.placeLocal", { model: localModel ?? "" })}
                />
                <Radio value="platform" label={t("meetings.transcript.placePlatform")} />
              </RadioGroup>
            </Field>
          )}
          <Caption1>
            {place === "local"
              ? t("meetings.transcript.privacyLocal", { model: localModel ?? "" })
              : t("meetings.transcript.privacy")}
          </Caption1>
          <div className={styles.row}>
            {running ? (
              <Button
                icon={<DismissRegular />}
                onClick={() =>
                  void bridge.meetings.cancelTranscription(recording.id).catch(onError)
                }
              >
                {t("meetings.transcript.cancel")}
              </Button>
            ) : info.status === "partial" || info.status === "failed" ? (
              <>
                <Button
                  appearance="primary"
                  icon={<ArrowSyncRegular />}
                  disabled={!canTranscribe(recording)}
                  onClick={() => transcribe(false)}
                >
                  {t("meetings.transcript.resume")}
                </Button>
                <Button disabled={!canTranscribe(recording)} onClick={onRestart}>
                  {t("meetings.transcript.restart")}
                </Button>
              </>
            ) : info.status === "done" ? (
              <Button disabled={!canTranscribe(recording)} onClick={onRestart}>
                {t("meetings.transcript.again")}
              </Button>
            ) : (
              <Button
                appearance="primary"
                icon={<TextBulletListSquareRegular />}
                disabled={!canTranscribe(recording)}
                onClick={() => transcribe(false)}
              >
                {t("meetings.transcript.start")}
              </Button>
            )}
          </div>
        </>
      )}

      {info.chars > 0 && (
        <Field label={t("meetings.transcript.textLabel")} hint={t("meetings.transcript.textHint")}>
          <Textarea
            className={styles.transcript}
            value={draft ?? text}
            readOnly={running}
            resize="vertical"
            onChange={(_, data) => setDraft(recording.id, data.value, text)}
          />
        </Field>
      )}
      {overtaken && !running && (
        <MessageBar intent="warning" layout="multiline">
          <MessageBarBody>{t("meetings.transcript.overtaken")}</MessageBarBody>
        </MessageBar>
      )}
      {dirty && !running && (
        <div className={styles.row}>
          <Button
            appearance="primary"
            icon={<SaveRegular />}
            onClick={() => {
              const saved = draft ?? "";
              void bridge.meetings
                .setTranscript(recording.id, saved)
                .then(() => draftSaved(recording.id, saved))
                .catch(onError);
            }}
          >
            {t("meetings.transcript.saveEdit")}
          </Button>
          <Button onClick={() => dropDraft(recording.id)}>
            {t("meetings.transcript.discardEdit")}
          </Button>
        </div>
      )}
    </section>
  );
}
