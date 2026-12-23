import {
  Button,
  Caption1,
  MessageBar,
  MessageBarBody,
  makeStyles,
  Spinner,
  tokens,
} from "@fluentui/react-components";
import { ArrowClockwiseRegular, ArrowLeftRegular } from "@fluentui/react-icons";
import { useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { isApiError } from "@/api/errors";
import type { Run } from "@/api/types";
import { ErrorState } from "@/components/ErrorState";
import { PageHeader } from "@/components/PageHeader";
import { ReadyAnnouncement, RunResultView } from "@/components/RunResultView";
import { ToolIconChip } from "@/components/ToolIcon";
import { runErrorMessage } from "@/lib/errorMessage";
import { isRunActive, runStateFromRun } from "@/runs/runState";
import { useToolCatalog } from "../tools/catalog";
import { formatRunDate, type HistoryFilter, useRun } from "./history";
import { RunStatusBadge } from "./RunStatusBadge";

const useStyles = makeStyles({
  root: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalL,
    maxWidth: "880px",
  },
  back: { alignSelf: "flex-start", marginLeft: `calc(${tokens.spacingHorizontalS} * -1)` },
  chipPosition: { alignSelf: "flex-start" },
  meta: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: tokens.spacingHorizontalM,
    color: tokens.colorNeutralForeground3,
  },
});

export function RunDetailView({ runId, list }: { runId: string; list: HistoryFilter }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const run = useRun(runId);
  const gone = isApiError(run.error) && run.error.status === 404;

  return (
    <div className={styles.root}>
      <Button
        className={styles.back}
        appearance="subtle"
        icon={<ArrowLeftRegular />}
        onClick={() => void navigate({ to: "/history", search: list })}
      >
        {t("history.back")}
      </Button>
      {gone ? (
        <MessageBar intent="warning">
          <MessageBarBody>{t("history.notFound")}</MessageBarBody>
        </MessageBar>
      ) : run.data !== undefined ? (
        // Any other failed refetch keeps the result on the screen.
        <RunDetail run={run.data} />
      ) : run.isPending ? (
        <Spinner label={t("app.loading")} />
      ) : (
        <ErrorState error={run.error} onRetry={() => void run.refetch()} />
      )}
    </div>
  );
}

function RunDetail({ run }: { run: Run }) {
  const styles = useStyles();
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const catalog = useToolCatalog();
  const state = runStateFromRun(run);
  const toolId = run.tool?.id;
  // Run it again only while the tool is still offered on the desktop.
  const canRerun =
    toolId !== undefined && (catalog.data?.tools.some((tool) => tool.id === toolId) ?? false);
  const input = run.input_filenames?.length ? run.input_filenames.join(", ") : null;

  return (
    <>
      <PageHeader
        title={run.tool?.name ?? t("history.unknownTool")}
        icon={<ToolIconChip icon={run.tool?.icon} className={styles.chipPosition} />}
        actions={
          toolId !== undefined && (
            <Button
              icon={<ArrowClockwiseRegular />}
              disabled={!canRerun}
              onClick={() =>
                void navigate({
                  to: "/tools/$toolId",
                  params: { toolId },
                  search: { rerun: run.id },
                })
              }
            >
              {t("history.rerun")}
            </Button>
          )
        }
      />
      <div className={styles.meta}>
        <RunStatusBadge status={run.status} />
        <Caption1>{formatRunDate(run.created_at, i18n.language)}</Caption1>
        <Caption1>{t("history.inputLabel", { input: input ?? t("history.textInput") })}</Caption1>
      </div>
      {toolId !== undefined && catalog.isSuccess && !canRerun && (
        <MessageBar intent="info">
          <MessageBarBody>{t("history.toolGone")}</MessageBarBody>
        </MessageBar>
      )}
      {/* Here, because the result only takes the place of the notice when the run has ended. */}
      <ReadyAnnouncement phase={state.phase} text={t("result.ready")} />
      {isRunActive(state.phase) ? (
        <MessageBar intent="info">
          <MessageBarBody>{t("history.stillRunning")}</MessageBarBody>
        </MessageBar>
      ) : (
        <RunResultView
          state={state}
          errorText={runErrorMessage(t, state.error)}
          fileName={run.tool?.name}
          toolId={run.tool?.id}
          announceReady={false}
        />
      )}
    </>
  );
}
