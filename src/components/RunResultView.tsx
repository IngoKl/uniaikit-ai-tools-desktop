/**
 * The result of a run while it streams and after it ends.
 *
 * Shared by the tool page and the quick bar. Progress and the arrival of the
 * result are announced politely to screen readers; the streamed text itself
 * is not, so Narrator is not flooded with every chunk.
 */
import {
  Accordion,
  AccordionHeader,
  AccordionItem,
  AccordionPanel,
  Button,
  Caption1,
  MessageBar,
  MessageBarActions,
  MessageBarBody,
  makeStyles,
  Spinner,
  Subtitle2,
  tokens,
} from "@fluentui/react-components";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { RunResult } from "@/api/types";
import { SURFACE_GRAIN } from "@/app/atmosphere";
import { usePrefersReducedMotion } from "@/app/motion";
import { runErrorMessage } from "@/lib/errorMessage";
import { interruptionText } from "@/runs/interruptionText";
import { isRunActive, type RunPhase, type RunState } from "@/runs/runState";
import { isFilesResult, isPictureResult } from "@/runs/saveResult";
import { AiNotice } from "./AiNotice";
import { FilesResult } from "./FilesResult";
import { MarkdownView } from "./MarkdownView";
import { PictureResult } from "./PictureResult";
import { ResultActions } from "./ResultActions";
import { visuallyHidden } from "./visuallyHidden";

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
  // As high as most of the window, so that the page can scroll a result up that has no text yet.
  room: { minHeight: "60vh" },
  header: { display: "flex", alignItems: "center", gap: tokens.spacingHorizontalS },
  grow: { flexGrow: 1 },
  reasoning: { whiteSpace: "pre-wrap" },
  activity: {
    margin: 0,
    paddingLeft: tokens.spacingHorizontalL,
    color: tokens.colorNeutralForeground3,
  },
  srOnly: visuallyHidden,
});

/** What a running run is doing, for the polite status line; `null` once it ended. */
export function useProgressText(state: RunState): string | null {
  const { t } = useTranslation();
  if (!isRunActive(state.phase)) return null;
  const interruption = interruptionText(t, state);
  if (interruption !== null) return interruption;
  const label = state.progress?.label;
  if (label === "extracting")
    return t("result.phase.extracting", { filename: state.progress?.filename ?? "" });
  if (label === "preparing") return t("result.phase.preparing");
  if (label === "thinking") return t("result.phase.thinking");
  return state.phase === "queued" || state.phase === "starting"
    ? t("result.queued")
    : t("result.running");
}

/**
 * Tells a screen reader when the run on the screen has succeeded. It is
 * mounted before the run ends and stands outside of the busy element, whose
 * changes may not be read out. A run opened when it is over says nothing.
 */
export function ReadyAnnouncement({ phase, text }: { phase: RunPhase; text: string }) {
  const styles = useStyles();
  const seenActive = useRef(false);
  const [announced, setAnnounced] = useState("");
  useEffect(() => {
    if (phase !== "succeeded") setAnnounced("");
    else if (seenActive.current) setAnnounced(text);
    seenActive.current = isRunActive(phase);
  }, [phase, text]);
  return (
    <div role="status" className={styles.srOnly}>
      {announced}
    </div>
  );
}

export function RunResultView({
  state,
  errorText,
  fileName,
  toolId,
  onShowRun,
  announceReady = true,
}: {
  state: RunState;
  errorText: string | null;
  /** Name for „Als Datei speichern“ when the server suggests none (the tool's name). */
  fileName?: string | undefined;
  /** The tool that ran, for „Alle speichern …“ of a files result. */
  toolId?: string | undefined;
  /** Opens a run in Verlauf, where a run this view lost ends up; for views that can go there. */
  onShowRun?: ((runId: string) => void) | undefined;
  /** `false` where something else says that the run has succeeded. */
  announceReady?: boolean;
}) {
  const styles = useStyles();
  const { t } = useTranslation();
  const reducedMotion = usePrefersReducedMotion();
  const sectionRef = useRef<HTMLElement>(null);
  const { phase, runId, stillRunning } = state;

  // Bring a new run's result into view; the form above can be long. The room
  // stays afterwards, so nothing jumps; a run opened when it is over has none.
  const [startedHere, setStartedHere] = useState(false);
  if (phase === "starting" && !startedHere) setStartedHere(true);
  useEffect(() => {
    if (phase === "starting") {
      sectionRef.current?.scrollIntoView({
        behavior: reducedMotion ? "auto" : "smooth",
        block: "start",
      });
    }
  }, [phase, reducedMotion]);

  return (
    <>
      {announceReady && <ReadyAnnouncement phase={phase} text={t("result.ready")} />}
      {/* Below the form with its Stop button, and outside of the busy element. */}
      <StopFailed state={state} />
      {phase !== "idle" && (
        <div className={startedHere ? styles.room : undefined}>
          <section
            ref={sectionRef}
            className={styles.root}
            aria-label={t("result.title")}
            aria-busy={isRunActive(phase)}
          >
            <div className={styles.header}>
              <Subtitle2 className={styles.grow}>{t("result.title")}</Subtitle2>
              <ProgressStatus state={state} />
            </div>
            <RunBody
              state={state}
              errorText={stillRunning ? t("result.stillRunning") : errorText}
              errorAction={
                stillRunning &&
                runId !== null &&
                onShowRun !== undefined && (
                  <Button onClick={() => onShowRun(runId)}>{t("result.showInHistory")}</Button>
                )
              }
              fileName={fileName}
              toolId={toolId}
            />
            {phase === "succeeded" && <AiNotice kind="result" />}
          </section>
        </div>
      )}
    </>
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
  errorAction,
  fileName,
  toolId,
  actionsSize = "medium",
}: {
  state: RunState;
  errorText: string | null;
  /** A button beside the error. */
  errorAction?: ReactNode;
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
        <MessageBar
          intent={state.stillRunning ? "warning" : "error"}
          layout="multiline"
          role="alert"
        >
          <MessageBarBody>{errorText}</MessageBarBody>
          {errorAction && <MessageBarActions>{errorAction}</MessageBarActions>}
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

/** Says that a running run could not be stopped; its Stop button is still there. */
export function StopFailed({ state }: { state: RunState }) {
  const { t } = useTranslation();
  if (state.cancelError === null) return null;
  return (
    <MessageBar intent="error" layout="multiline" role="alert">
      <MessageBarBody>
        {t("result.stopFailed", { reason: runErrorMessage(t, state.cancelError) })}
      </MessageBarBody>
    </MessageBar>
  );
}

/** The run's result; a run that ended without a `result` event still has its streamed text. */
export function resultOf(state: RunState): RunResult {
  return state.result ?? { markdown: state.text, files: [] };
}
