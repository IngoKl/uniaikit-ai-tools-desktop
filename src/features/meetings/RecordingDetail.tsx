/**
 * One recording: its details and file actions, the transcript (started,
 * resumed or edited here; the core uploads the audio part by part) and the
 * analyses run on the transcript.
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
  Spinner,
  Subtitle1,
  Subtitle2,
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
import { useServices } from "@/app/services";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { meetingErrorMessage, transcriptErrorMessage } from "@/lib/errorMessage";
import { formatBytes } from "@/lib/format";
import type { MeetingRecording } from "@/platform/meetings";
import { AnalysisPanel } from "./AnalysisPanel";
import { canTranscribe, fileStem, formatDuration, recordingTitle, useTranscript } from "./meetings";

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
  },
  root: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalL, minWidth: 0 },
  header: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalXS },
  row: { display: "flex", flexWrap: "wrap", gap: tokens.spacingHorizontalS, alignItems: "center" },
  meta: { color: tokens.colorNeutralForeground3 },
  grow: { flexGrow: 1, minWidth: "200px" },
  transcript: { minHeight: "240px" },
});

export function RecordingDetail({
  recording,
  recorder,
  onDeleted,
}: {
  recording: MeetingRecording;
  recorder: MeetingRecorderConfig | null | undefined;
  onDeleted: () => void;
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
            disabled={live}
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

      {recording.state === "interrupted" && (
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
        <MessageBar intent="error">
          <MessageBarBody>{meetingErrorMessage(t, error)}</MessageBarBody>
        </MessageBar>
      )}
      <div role="status">{notice}</div>

      {!live && (
        <TranscriptSection
          recording={recording}
          recorder={recorder}
          onError={setError}
          onRestart={() => setConfirmRestart(true)}
        />
      )}

      {!live && recording.transcript.chars > 0 && recorder != null && (
        <AnalysisPanel recording={recording} analyses={recorder.analyses} />
      )}

      <ConfirmDialog
        open={confirmDelete}
        title={t("meetings.detail.deleteTitle")}
        text={t("meetings.detail.deleteText", { title: name })}
        confirmLabel={t("meetings.detail.delete")}
        destructive
        onClose={() => setConfirmDelete(false)}
        onConfirm={() => {
          setConfirmDelete(false);
          void act(async () => {
            await bridge.meetings.remove(recording.id);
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
          if (recorder?.transcription) {
            void act(async () => {
              await bridge.meetings.transcribe(recording.id, transcribeRequest(recorder, true));
            });
          }
        }}
      />
    </div>
  );
}

function transcribeRequest(recorder: MeetingRecorderConfig, restart: boolean) {
  return {
    toolId: recorder.transcription?.id ?? "",
    fields: recorder.transcription_fields,
    maxPartBytes: recorder.max_part_bytes,
    maxPartSeconds: recorder.max_part_seconds,
    restart,
  };
}

function TranscriptSection({
  recording,
  recorder,
  onError,
  onRestart,
}: {
  recording: MeetingRecording;
  recorder: MeetingRecorderConfig | null | undefined;
  onError: (error: unknown) => void;
  onRestart: () => void;
}) {
  const styles = useStyles();
  const { t } = useTranslation();
  const { bridge } = useServices();
  const info = recording.transcript;
  const transcript = useTranscript(recording.id, info.chars);
  const [draft, setDraft] = useState<string | null>(null);
  const running = info.status === "running";
  const text = transcript.data ?? "";
  const dirty = draft !== null && draft !== text;
  const problem = transcriptErrorMessage(t, info);

  // A new transcript (another part done) replaces an unchanged draft.
  useEffect(() => {
    if (draft === text) setDraft(null);
  }, [draft, text]);

  const transcribe = (restart: boolean) => {
    if (!recorder?.transcription) return;
    void bridge.meetings
      .transcribe(recording.id, transcribeRequest(recorder, restart))
      .catch(onError);
  };

  const statusText = (() => {
    switch (info.status) {
      case "running":
        return info.partsTotal > 0
          ? t("meetings.transcript.running", { done: info.partsDone, total: info.partsTotal })
          : t("meetings.transcript.starting");
      case "done":
        return info.edited ? t("meetings.transcript.edited") : t("meetings.transcript.done");
      case "partial":
        return t("meetings.transcript.partial", { done: info.partsDone, total: info.partsTotal });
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
        <MessageBar intent={info.errorCode === "cancelled" ? "info" : "error"}>
          <MessageBarBody>{problem}</MessageBarBody>
        </MessageBar>
      )}

      {recorder === undefined ? (
        <Spinner size="tiny" label={t("app.loading")} labelPosition="after" />
      ) : recorder === null || recorder.transcription === null ? (
        <MessageBar intent="warning">
          <MessageBarBody>{t("meetings.transcript.notAllowed")}</MessageBarBody>
        </MessageBar>
      ) : (
        <>
          <Caption1>{t("meetings.transcript.privacy")}</Caption1>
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
            onChange={(_, data) => setDraft(data.value)}
          />
        </Field>
      )}
      {dirty && !running && (
        <div className={styles.row}>
          <Button
            appearance="primary"
            icon={<SaveRegular />}
            onClick={() =>
              void bridge.meetings
                .setTranscript(recording.id, draft ?? "")
                .then(() => setDraft(null))
                .catch(onError)
            }
          >
            {t("meetings.transcript.saveEdit")}
          </Button>
          <Button onClick={() => setDraft(null)}>{t("meetings.transcript.discardEdit")}</Button>
        </div>
      )}
    </section>
  );
}
