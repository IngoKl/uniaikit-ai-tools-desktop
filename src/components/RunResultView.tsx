/**
 * The result of a run while it streams and after it ends.
 *
 * Shared by the tool page and the quick bar. Progress is
 * announced politely to screen readers; the streamed text itself is not, so
 * Narrator is not flooded with every chunk.
 */
import {
  Accordion,
  AccordionHeader,
  AccordionItem,
  AccordionPanel,
  Caption1,
  MessageBar,
  MessageBarBody,
  makeStyles,
  Spinner,
  Subtitle2,
  tokens,
} from "@fluentui/react-components";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import type { RunResult } from "@/api/types";
import { SURFACE_GRAIN } from "@/app/atmosphere";
import { isRunActive, type RunState } from "@/runs/runState";
import { isFilesResult, isPictureResult } from "@/runs/saveResult";
import { AiNotice } from "./AiNotice";
import { FilesResult } from "./FilesResult";
import { MarkdownView } from "./MarkdownView";
import { PictureResult } from "./PictureResult";
import { ResultActions } from "./ResultActions";

const useStyles = makeStyles({
  root: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalM,
    padding: tokens.spacingHorizontalXL,
    // An inset panel inside the page surface, as nested surfaces on the web.
    borderRadius: tokens.borderRadiusLarge,
    border: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
    backgroundColor: tokens.colorNeutralBackground3,
    backgroundImage: SURFACE_GRAIN,
    scrollMarginTop: tokens.spacingVerticalL,
  },
  header: { display: "flex", alignItems: "center", gap: tokens.spacingHorizontalS },
  grow: { flexGrow: 1 },
  reasoning: { whiteSpace: "pre-wrap" },
  activity: {
    margin: 0,
    paddingLeft: tokens.spacingHorizontalL,
    color: tokens.colorNeutralForeground3,
  },
});

/** What a running run is doing, for the polite status line; `null` once it ended. */
export function useProgressText(state: RunState): string | null {
  const { t } = useTranslation();
  if (!isRunActive(state.phase)) return null;
  const label = state.progress?.label;
  if (label === "extracting")
    return t("result.phase.extracting", { filename: state.progress?.filename ?? "" });
  if (label === "preparing") return t("result.phase.preparing");
  if (label === "thinking") return t("result.phase.thinking");
  return state.phase === "queued" || state.phase === "starting"
    ? t("result.queued")
    : t("result.running");
}

export function RunResultView({
  state,
  errorText,
  fileName,
  toolId,
}: {
  state: RunState;
  errorText: string | null;
  /** Name for „Als Datei speichern“ when the server suggests none (the tool's name). */
  fileName?: string | undefined;
  /** The tool that ran, for „Alle speichern …“ of a files result. */
  toolId?: string | undefined;
}) {
  const styles = useStyles();
  const { t } = useTranslation();
  const sectionRef = useRef<HTMLElement>(null);

  // Bring a new run's result into view; the form above can be long.
  useEffect(() => {
    if (state.phase === "starting") {
      sectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, [state.phase]);

  if (state.phase === "idle") return null;

  return (
    <section
      ref={sectionRef}
      className={styles.root}
      aria-label={t("result.title")}
      aria-busy={isRunActive(state.phase)}
    >
      <div className={styles.header}>
        <Subtitle2 className={styles.grow}>{t("result.title")}</Subtitle2>
        <ProgressStatus state={state} />
      </div>
      <RunBody state={state} errorText={errorText} fileName={fileName} toolId={toolId} />
      {state.phase === "succeeded" && <AiNotice kind="result" />}
    </section>
  );
}

/** The polite status line: what a running run is doing; empty once it ended. */
export function ProgressStatus({ state }: { state: RunState }) {
  const progress = useProgressText(state);
  return (
    <div role="status" aria-live="polite">
      {progress !== null && <Spinner size="tiny" label={progress} labelPosition="after" />}
    </div>
  );
}

/**
 * Everything a run shows below its heading: notices, steps, reasoning, the
 * text, how it ended, and Kopieren / Als Datei speichern once it succeeded.
 * Shared by tool results and chat answers.
 */
export function RunBody({
  state,
  errorText,
  fileName,
  toolId,
  actionsSize = "medium",
}: {
  state: RunState;
  errorText: string | null;
  fileName: string | undefined;
  toolId?: string | undefined;
  actionsSize?: "small" | "medium";
}) {
  const styles = useStyles();
  const { t } = useTranslation();
  return (
    <>
      {state.notices.map((notice) => (
        <MessageBar key={notice} intent="warning">
          <MessageBarBody>{notice}</MessageBarBody>
        </MessageBar>
      ))}

      {state.activity.length > 0 && (
        <ul className={styles.activity}>
          {state.activity.map((step, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: steps only ever append
            <li key={index}>
              <Caption1>{step}</Caption1>
            </li>
          ))}
        </ul>
      )}

      {state.reasoning !== "" && (
        <Accordion collapsible>
          <AccordionItem value="reasoning">
            <AccordionHeader size="small">{t("result.reasoning")}</AccordionHeader>
            <AccordionPanel>
              <Caption1 className={styles.reasoning}>{state.reasoning}</Caption1>
            </AccordionPanel>
          </AccordionItem>
        </Accordion>
      )}

      {state.text !== "" && <MarkdownView markdown={state.text} />}

      {state.phase === "canceled" && (
        <MessageBar intent="info">
          <MessageBarBody>{state.error?.message || t("result.canceled")}</MessageBarBody>
        </MessageBar>
      )}
      {state.phase === "failed" && errorText !== null && (
        <MessageBar intent="error" role="alert">
          <MessageBarBody>{errorText}</MessageBarBody>
        </MessageBar>
      )}

      {state.phase === "succeeded" &&
        (isPictureResult(resultOf(state)) ? (
          <PictureResult
            key={state.runId ?? ""}
            size={actionsSize}
            result={resultOf(state)}
            credits={state.creditsCharged}
          />
        ) : isFilesResult(resultOf(state)) ? (
          <FilesResult
            key={state.runId ?? ""}
            size={actionsSize}
            result={resultOf(state)}
            fileName={fileName}
            toolId={toolId}
            credits={state.creditsCharged}
          />
        ) : (
          <ResultActions
            key={state.runId ?? ""}
            size={actionsSize}
            result={resultOf(state)}
            fileName={fileName}
            credits={state.creditsCharged}
          />
        ))}
    </>
  );
}

/** The run's result; a run that ended without a `result` event still has its streamed text. */
export function resultOf(state: RunState): RunResult {
  return state.result ?? { markdown: state.text, files: [] };
}
