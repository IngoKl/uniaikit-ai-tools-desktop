/**
 * The third step of a meeting: read and export what came of it. The saved
 * analyses (newest first, the newest open), the transcript as it is saved,
 * and the whole meeting as one document. Nothing here changes the
 * recording except deleting an analysis; transcribing, correcting and
 * analyzing happen under „Bearbeiten“ (`RecordingDetail`).
 */
import {
  Button,
  Caption1,
  MessageBar,
  MessageBarBody,
  makeStyles,
  Spinner,
  Subtitle2,
  Text,
  tokens,
} from "@fluentui/react-components";
import { DeleteRegular, EditRegular } from "@fluentui/react-icons";
import { useQueries } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { SURFACE_GRAIN } from "@/app/atmosphere";
import { queryKeys } from "@/app/queryClient";
import { useServices } from "@/app/services";
import { AiNotice } from "@/components/AiNotice";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { MarkdownView } from "@/components/MarkdownView";
import { ResultActions } from "@/components/ResultActions";
import { meetingErrorMessage } from "@/lib/errorMessage";
import type { MeetingRecording, SavedAnalysis } from "@/platform/meetings";
import { fileStem, recordingTitle, useAnalysis, useTranscript } from "./meetings";

const useStyles = makeStyles({
  root: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalL },
  inset: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalM,
    padding: tokens.spacingHorizontalL,
    borderRadius: tokens.borderRadiusXLarge,
    backgroundColor: tokens.colorNeutralBackground3,
    backgroundImage: SURFACE_GRAIN,
  },
  list: {
    listStyle: "none",
    margin: 0,
    padding: 0,
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalS,
  },
  saved: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalS,
    padding: tokens.spacingHorizontalM,
    borderRadius: tokens.borderRadiusLarge,
    backgroundColor: tokens.colorNeutralBackground1,
  },
  savedHeader: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
  },
  grow: { flexGrow: 1, display: "flex", flexDirection: "column" },
  meta: { color: tokens.colorNeutralForeground3 },
  transcript: {
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
    padding: tokens.spacingHorizontalM,
    borderRadius: tokens.borderRadiusLarge,
    backgroundColor: tokens.colorNeutralBackground1,
  },
});

export function MeetingResults({
  recording,
  onEdit,
}: {
  recording: MeetingRecording;
  /** Switches to „Bearbeiten“. */
  onEdit: () => void;
}) {
  const styles = useStyles();
  const { t, i18n } = useTranslation();
  const transcript = useTranscript(recording.id, recording.transcript.chars);
  const saved = [...recording.analyses].sort((a, b) => b.createdAtMs - a.createdAtMs);
  const name = recordingTitle(recording, i18n.language);
  const hasTranscript = recording.transcript.chars > 0;

  if (!hasTranscript && saved.length === 0) {
    return (
      <section className={styles.inset} aria-label={t("meetings.steps.view")}>
        <Text>{t("meetings.results.empty")}</Text>
        <div>
          <Button icon={<EditRegular />} onClick={onEdit}>
            {t("meetings.results.toEdit")}
          </Button>
        </div>
      </section>
    );
  }

  return (
    <div className={styles.root}>
      <WholeMeeting
        recording={recording}
        analyses={saved}
        transcript={transcript.data ?? ""}
        transcriptReady={!hasTranscript || transcript.data !== undefined}
        transcriptError={hasTranscript && transcript.isError ? transcript.error : null}
      />

      <section className={styles.inset} aria-labelledby={`results-analyses-${recording.id}`}>
        <Subtitle2 as="h3" id={`results-analyses-${recording.id}`}>
          {t("meetings.analysis.title")}
        </Subtitle2>
        {saved.length === 0 ? (
          <Text>{t("meetings.results.noAnalyses")}</Text>
        ) : (
          <ul className={styles.list}>
            {saved.map((analysis, index) => (
              <li key={analysis.id}>
                <SavedAnalysisItem
                  recording={recording}
                  analysis={analysis}
                  initiallyOpen={index === 0}
                />
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className={styles.inset} aria-labelledby={`results-transcript-${recording.id}`}>
        <Subtitle2 as="h3" id={`results-transcript-${recording.id}`}>
          {t("meetings.transcript.title")}
        </Subtitle2>
        {!hasTranscript ? (
          <Text>{t("meetings.results.noTranscript")}</Text>
        ) : transcript.isPending ? (
          <Spinner size="tiny" label={t("app.loading")} labelPosition="after" />
        ) : transcript.data === undefined ? (
          <MessageBar intent="error" role="alert">
            <MessageBarBody>{meetingErrorMessage(t, transcript.error)}</MessageBarBody>
          </MessageBar>
        ) : (
          <>
            <div className={styles.transcript}>
              <Text>{transcript.data}</Text>
            </div>
            <ResultActions
              result={{ markdown: transcript.data ?? "", files: [] }}
              fileName={`${fileStem(name)} – ${t("meetings.transcript.title")}`}
              size="small"
            />
          </>
        )}
      </section>
    </div>
  );
}

/** The whole meeting as one Markdown document: the analyses, then the transcript. */
function WholeMeeting({
  recording,
  analyses,
  transcript,
  transcriptReady,
  transcriptError,
}: {
  recording: MeetingRecording;
  analyses: readonly SavedAnalysis[];
  transcript: string;
  transcriptReady: boolean;
  /** The transcript could not be read; the export would miss it. */
  transcriptError: unknown;
}) {
  const styles = useStyles();
  const { t, i18n } = useTranslation();
  const { bridge } = useServices();
  const bodies = useQueries({
    queries: analyses.map((analysis) => ({
      queryKey: queryKeys.meetingAnalysis(recording.id, analysis.id),
      queryFn: () => bridge.meetings.analysis(recording.id, analysis.id),
    })),
  });
  const name = recordingTitle(recording, i18n.language);
  const ready = transcriptReady && bodies.every((body) => body.data !== undefined);
  // A part that cannot be read would otherwise leave the spinner forever.
  const failed = bodies.find((body) => body.isError)?.error ?? transcriptError;
  const markdown = [
    `# ${name}`,
    ...analyses.map((analysis, index) => `## ${analysis.toolName}\n\n${bodies[index]?.data ?? ""}`),
    ...(transcript.trim() !== "" ? [`## ${t("meetings.transcript.title")}\n\n${transcript}`] : []),
  ].join("\n\n");

  return (
    <section className={styles.inset} aria-labelledby={`results-all-${recording.id}`}>
      <Subtitle2 as="h3" id={`results-all-${recording.id}`}>
        {t("meetings.results.all")}
      </Subtitle2>
      <Caption1>{t("meetings.results.allHint")}</Caption1>
      {ready ? (
        <ResultActions result={{ markdown, files: [] }} fileName={fileStem(name)} size="small" />
      ) : failed != null ? (
        <MessageBar intent="error" role="alert">
          <MessageBarBody>{meetingErrorMessage(t, failed)}</MessageBarBody>
        </MessageBar>
      ) : (
        <Spinner size="tiny" label={t("app.loading")} labelPosition="after" />
      )}
    </section>
  );
}

function SavedAnalysisItem({
  recording,
  analysis,
  initiallyOpen,
}: {
  recording: MeetingRecording;
  analysis: SavedAnalysis;
  initiallyOpen: boolean;
}) {
  const styles = useStyles();
  const { t, i18n } = useTranslation();
  const { bridge } = useServices();
  const [open, setOpen] = useState(initiallyOpen);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const body = useAnalysis(recording.id, open ? analysis.id : null);
  const when = new Intl.DateTimeFormat(i18n.language, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(analysis.createdAtMs));
  const name = `${fileStem(recordingTitle(recording, i18n.language))} – ${analysis.toolName}`;

  return (
    <article className={styles.saved} aria-label={analysis.toolName}>
      <div className={styles.savedHeader}>
        <div className={styles.grow}>
          <Subtitle2 as="h4">{analysis.toolName}</Subtitle2>
          <Caption1 className={styles.meta}>{when}</Caption1>
        </div>
        <Button aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? t("meetings.analysis.hide") : t("meetings.analysis.show")}
        </Button>
        <Button
          icon={<DeleteRegular />}
          aria-label={t("meetings.analysis.delete", { name: analysis.toolName })}
          onClick={() => setConfirm(true)}
        />
      </div>
      {open &&
        (body.isPending ? (
          <Spinner size="tiny" label={t("app.loading")} labelPosition="after" />
        ) : body.data === undefined ? (
          <MessageBar intent="error" role="alert">
            <MessageBarBody>{meetingErrorMessage(t, body.error)}</MessageBarBody>
          </MessageBar>
        ) : (
          <>
            <MarkdownView markdown={body.data} />
            {/* A typed note taken from the platform names no tool. */}
            {analysis.toolId !== "" && <AiNotice kind="result" />}
            <ResultActions
              result={{ markdown: body.data, files: [] }}
              fileName={name}
              size="small"
            />
          </>
        ))}
      {error !== null && (
        <MessageBar intent="error" role="alert">
          <MessageBarBody>{meetingErrorMessage(t, error)}</MessageBarBody>
        </MessageBar>
      )}
      <ConfirmDialog
        open={confirm}
        title={t("meetings.analysis.deleteTitle")}
        text={t("meetings.analysis.deleteText", { name: analysis.toolName })}
        confirmLabel={t("meetings.analysis.deleteConfirm")}
        destructive
        onClose={() => setConfirm(false)}
        onConfirm={() => {
          setConfirm(false);
          void bridge.meetings.removeAnalysis(recording.id, analysis.id).catch(setError);
        }}
      />
    </article>
  );
}
