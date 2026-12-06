/**
 * The result of a run while it streams and after it ends.
 *
 * Shared by the tool page and (milestone 4) the quick bar. Progress is
 * announced politely to screen readers; the streamed text itself is not, so
 * Narrator is not flooded with every chunk.
 */
import {
  Accordion,
  AccordionHeader,
  AccordionItem,
  AccordionPanel,
  Button,
  Caption1,
  MessageBar,
  MessageBarBody,
  makeStyles,
  Spinner,
  Subtitle2,
  tokens,
} from "@fluentui/react-components";
import { CheckmarkRegular, CopyRegular } from "@fluentui/react-icons";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { isRunActive, type RunState } from "@/runs/runState";
import { MarkdownView } from "./MarkdownView";
import { SaveButton, SaveStatusMessage, useSaveAction } from "./SaveResult";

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
    scrollMarginTop: tokens.spacingVerticalL,
  },
  header: { display: "flex", alignItems: "center", gap: tokens.spacingHorizontalS },
  grow: { flexGrow: 1 },
  footer: { display: "flex", alignItems: "center", gap: tokens.spacingHorizontalS },
});

function useProgressText(state: RunState): string | null {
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
}: {
  state: RunState;
  errorText: string | null;
  /** Name for „Als Datei speichern“ when the server suggests none (the tool's name). */
  fileName?: string | undefined;
}) {
  const styles = useStyles();
  const { t } = useTranslation();
  const sectionRef = useRef<HTMLElement>(null);
  const progress = useProgressText(state);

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
        <div role="status" aria-live="polite">
          {progress !== null && <Spinner size="tiny" label={progress} labelPosition="after" />}
        </div>
      </div>

      {state.notices.map((notice) => (
        <MessageBar key={notice} intent="warning">
          <MessageBarBody>{notice}</MessageBarBody>
        </MessageBar>
      ))}

      {state.reasoning !== "" && (
        <Accordion collapsible>
          <AccordionItem value="reasoning">
            <AccordionHeader size="small">{t("result.reasoning")}</AccordionHeader>
            <AccordionPanel>
              <Caption1 style={{ whiteSpace: "pre-wrap" }}>{state.reasoning}</Caption1>
            </AccordionPanel>
          </AccordionItem>
        </Accordion>
      )}

      {state.text !== "" && <MarkdownView markdown={state.text} />}

      {state.phase === "cancelled" && (
        <MessageBar intent="info">
          <MessageBarBody>{state.error?.message || t("result.cancelled")}</MessageBarBody>
        </MessageBar>
      )}
      {state.phase === "failed" && errorText !== null && (
        <MessageBar intent="error" role="alert">
          <MessageBarBody>{errorText}</MessageBarBody>
        </MessageBar>
      )}

      {state.phase === "succeeded" && (
        // Keyed by run: „Kopiert“ and „Gespeichert als …“ belong to one result.
        <ResultActions key={state.runId ?? ""} state={state} fileName={fileName} />
      )}
    </section>
  );
}

function ResultActions({ state, fileName }: { state: RunState; fileName: string | undefined }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  // A run that ended without a `result` event still has its streamed text.
  const result = state.result ?? { markdown: state.text, files: [] };
  const saving = useSaveAction(result, fileName ?? t("save.defaultName"));

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  const copy = async () => {
    await navigator.clipboard.writeText(state.text);
    setCopied(true);
  };

  return (
    <>
      <div className={styles.footer}>
        <Button icon={copied ? <CheckmarkRegular /> : <CopyRegular />} onClick={() => void copy()}>
          {copied ? t("result.copied") : t("result.copy")}
        </Button>
        <SaveButton saving={saving.status.kind === "saving"} onSave={() => void saving.save()} />
        <span className={styles.grow} />
        {state.creditsCharged !== null && (
          <Caption1>{t("result.credits", { credits: state.creditsCharged })}</Caption1>
        )}
      </div>
      <SaveStatusMessage status={saving.status} />
    </>
  );
}
