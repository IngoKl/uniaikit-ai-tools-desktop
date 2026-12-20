/**
 * Runs one of the platform's text tools on the transcript (minutes, action
 * items, summaries) and keeps each finished result with the recording. The
 * kept results are read and exported under „Ansehen und exportieren“
 * (`MeetingResults`).
 */
import {
  Button,
  Caption1,
  Field,
  MessageBar,
  MessageBarActions,
  MessageBarBody,
  makeStyles,
  Select,
  Spinner,
  Subtitle2,
  tokens,
} from "@fluentui/react-components";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Tool } from "@/api/types";
import { SURFACE_GRAIN } from "@/app/atmosphere";
import { queryKeys } from "@/app/queryClient";
import { useServices } from "@/app/services";
import { RunResultView, resultOf } from "@/components/RunResultView";
import { type FormDraft, initialDraft } from "@/components/toolForm/model";
import { ToolForm } from "@/components/toolForm/ToolForm";
import { meetingErrorMessage, runErrorMessage } from "@/lib/errorMessage";
import type { MeetingRecording } from "@/platform/meetings";
import { isRunActive } from "@/runs/runState";
import { useToolRun } from "@/runs/useToolRun";
import { fileStem, recordingTitle, useTranscript } from "./meetings";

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
});

export function AnalysisPanel({
  recording,
  analyses,
  onShowResults,
}: {
  recording: MeetingRecording;
  analyses: readonly Tool[];
  /** Switches to „Ansehen und exportieren“. */
  onShowResults: () => void;
}) {
  const styles = useStyles();
  const { t } = useTranslation();
  const [toolId, setToolId] = useState(analyses[0]?.id ?? "");
  const tool = analyses.find((candidate) => candidate.id === toolId) ?? analyses[0];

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
          <AnalysisRun
            key={tool.id}
            recording={recording}
            tool={tool}
            onShowResults={onShowResults}
          />
        </>
      )}
    </section>
  );
}

function AnalysisRun({
  recording,
  tool,
  onShowResults,
}: {
  recording: MeetingRecording;
  tool: Tool;
  onShowResults: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { bridge } = useServices();
  const queryClient = useQueryClient();
  const transcript = useTranscript(recording.id, recording.transcript.chars);
  const run = useToolRun();
  const [draft, setDraft] = useState<FormDraft>(() => initialDraft(tool));
  const [saveError, setSaveError] = useState<unknown>(null);
  const [kept, setKept] = useState(false);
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
      .then(() => {
        setKept(true);
        return queryClient.invalidateQueries({ queryKey: queryKeys.meetings });
      })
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
          setKept(false);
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
        <MessageBar intent="error" role="alert">
          <MessageBarBody>{meetingErrorMessage(t, saveError)}</MessageBarBody>
        </MessageBar>
      )}
      {kept && !running && (
        <MessageBar intent="success">
          <MessageBarBody>{t("meetings.analysis.kept")}</MessageBarBody>
          <MessageBarActions>
            <Button onClick={onShowResults}>{t("meetings.analysis.showResults")}</Button>
          </MessageBarActions>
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
