/**
 * Runs one of the platform's text tools on the transcript (minutes, action
 * items, summaries) and keeps each finished result with the recording, so it
 * can be read again without another run.
 */
import {
  Button,
  Caption1,
  Field,
  MessageBar,
  MessageBarBody,
  makeStyles,
  Select,
  Spinner,
  Subtitle2,
  tokens,
} from "@fluentui/react-components";
import { DeleteRegular } from "@fluentui/react-icons";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Tool } from "@/api/types";
import { queryKeys } from "@/app/queryClient";
import { useServices } from "@/app/services";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { MarkdownView } from "@/components/MarkdownView";
import { ResultActions } from "@/components/ResultActions";
import { RunResultView, resultOf } from "@/components/RunResultView";
import { type FormDraft, initialDraft } from "@/components/toolForm/model";
import { ToolForm } from "@/components/toolForm/ToolForm";
import { meetingErrorMessage, runErrorMessage } from "@/lib/errorMessage";
import type { MeetingRecording, SavedAnalysis } from "@/platform/meetings";
import { isRunActive } from "@/runs/runState";
import { useToolRun } from "@/runs/useToolRun";
import { fileStem, recordingTitle, useAnalysis, useTranscript } from "./meetings";

const useStyles = makeStyles({
  inset: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalM,
    padding: tokens.spacingHorizontalL,
    borderRadius: tokens.borderRadiusXLarge,
    backgroundColor: tokens.colorNeutralBackground3,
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
});

export function AnalysisPanel({
  recording,
  analyses,
}: {
  recording: MeetingRecording;
  analyses: readonly Tool[];
}) {
  const styles = useStyles();
  const { t } = useTranslation();
  const [toolId, setToolId] = useState(analyses[0]?.id ?? "");
  const tool = analyses.find((candidate) => candidate.id === toolId) ?? analyses[0];
  const saved = [...recording.analyses].sort((a, b) => b.createdAtMs - a.createdAtMs);

  return (
    <section className={styles.inset} aria-labelledby={`analyses-${recording.id}`}>
      <Subtitle2 as="h3" id={`analyses-${recording.id}`}>
        {t("meetings.analysis.title")}
      </Subtitle2>
      {tool === undefined ? (
        <MessageBar intent="warning">
          <MessageBarBody>{t("meetings.analysis.none")}</MessageBarBody>
        </MessageBar>
      ) : (
        <>
          <Field label={t("meetings.analysis.tool")}>
            <Select value={tool.id} onChange={(_, data) => setToolId(data.value)}>
              {analyses.map((candidate) => (
                <option key={candidate.id} value={candidate.id}>
                  {candidate.name}
                </option>
              ))}
            </Select>
          </Field>
          {/* A new key per tool resets the form and the run. */}
          <AnalysisRun key={tool.id} recording={recording} tool={tool} />
        </>
      )}
      {saved.length > 0 && (
        <section aria-label={t("meetings.analysis.saved")}>
          <ul className={styles.list}>
            {saved.map((analysis) => (
              <li key={analysis.id}>
                <SavedAnalysisItem recording={recording} analysis={analysis} />
              </li>
            ))}
          </ul>
        </section>
      )}
    </section>
  );
}

function AnalysisRun({ recording, tool }: { recording: MeetingRecording; tool: Tool }) {
  const { t, i18n } = useTranslation();
  const { bridge } = useServices();
  const queryClient = useQueryClient();
  const transcript = useTranscript(recording.id, recording.transcript.chars);
  const run = useToolRun();
  const [draft, setDraft] = useState<FormDraft>(() => initialDraft(tool));
  const [saveError, setSaveError] = useState<unknown>(null);
  const savedRun = useRef<string | null>(null);
  const running = isRunActive(run.state.phase);
  const text = transcript.data ?? "";

  // Keep each finished result with the recording, once per run.
  useEffect(() => {
    const { phase, runId } = run.state;
    if (phase !== "succeeded" || runId === null || savedRun.current === runId) return;
    savedRun.current = runId;
    bridge.meetings
      .saveAnalysis(recording.id, {
        toolId: tool.id,
        toolName: tool.name,
        runId,
        markdown: resultOf(run.state).markdown,
      })
      .then(() => queryClient.invalidateQueries({ queryKey: queryKeys.meetings }))
      .catch(setSaveError);
  }, [run.state, bridge, recording.id, tool, queryClient]);

  if (transcript.isPending) {
    return <Spinner size="tiny" label={t("app.loading")} labelPosition="after" />;
  }

  return (
    <>
      {tool.description !== "" && <Caption1>{tool.description}</Caption1>}
      <ToolForm
        tool={tool}
        draft={{ ...draft, text }}
        onDraftChange={setDraft}
        fieldsOnly
        runLabel={t("meetings.analysis.run")}
        running={running}
        onCancel={() => void run.cancel()}
        onRun={(current) => {
          setSaveError(null);
          void run.start({
            toolId: tool.id,
            text,
            fields: current.values,
            files: [],
            source: "meeting_recorder",
          });
        }}
      />
      {saveError !== null && (
        <MessageBar intent="error">
          <MessageBarBody>{meetingErrorMessage(t, saveError)}</MessageBarBody>
        </MessageBar>
      )}
      <RunResultView
        state={run.state}
        errorText={runErrorMessage(t, run.state.error)}
        fileName={`${fileStem(recordingTitle(recording, i18n.language))} – ${tool.name}`}
      />
    </>
  );
}

function SavedAnalysisItem({
  recording,
  analysis,
}: {
  recording: MeetingRecording;
  analysis: SavedAnalysis;
}) {
  const styles = useStyles();
  const { t, i18n } = useTranslation();
  const { bridge } = useServices();
  const [open, setOpen] = useState(false);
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
        ) : body.isError ? (
          <MessageBar intent="error">
            <MessageBarBody>{meetingErrorMessage(t, body.error)}</MessageBarBody>
          </MessageBar>
        ) : (
          <>
            <MarkdownView markdown={body.data} />
            <ResultActions
              result={{ markdown: body.data, files: [] }}
              fileName={name}
              size="small"
            />
          </>
        ))}
      {error !== null && (
        <MessageBar intent="error">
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
