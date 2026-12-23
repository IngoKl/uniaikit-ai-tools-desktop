import {
  Button,
  MessageBar,
  MessageBarBody,
  makeStyles,
  Spinner,
  tokens,
} from "@fluentui/react-components";
import { ArrowLeftRegular, OpenRegular } from "@fluentui/react-icons";
import { useNavigate } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Run, Tool } from "@/api/types";
import { useClientConfig } from "@/auth/session";
import { ErrorState } from "@/components/ErrorState";
import { useOpenExternal } from "@/components/OpenLink";
import { PageHeader } from "@/components/PageHeader";
import { RunResultView } from "@/components/RunResultView";
import { ToolIconChip } from "@/components/ToolIcon";
import { type FieldValues, initialDraft } from "@/components/toolForm/model";
import { ToolForm } from "@/components/toolForm/ToolForm";
import { runErrorMessage } from "@/lib/errorMessage";
import { isRunActive } from "@/runs/runState";
import { useToolRun } from "@/runs/useToolRun";

import { formatRunDate, rerunValues, useRun } from "../history/history";
import { useToolCatalog } from "./catalog";
import { FolderPanel } from "./folders/FolderPanel";
import { FolderSummary } from "./folders/FolderSummary";
import { filesPerRun, folderZone, planBatch } from "./folders/plan";
import { combinedState, useFolderRun } from "./folders/useFolderRun";
import { useFolderSelection } from "./folders/useFolderSelection";

const useStyles = makeStyles({
  root: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalL,
    maxWidth: "880px",
  },
  back: { alignSelf: "flex-start", marginLeft: `calc(${tokens.spacingHorizontalS} * -1)` },
  chipPosition: { alignSelf: "flex-start" },
});

export function ToolPage({ toolId, rerunId }: { toolId: string; rerunId?: string | undefined }) {
  const { t } = useTranslation();
  const catalog = useToolCatalog();
  // „Erneut ausführen“ from Verlauf: the earlier run's settings fill the form.
  // If that run cannot be loaded, the form simply starts empty.
  const source = useRun(rerunId);

  if (catalog.isPending || (rerunId !== undefined && source.isPending)) {
    return <Spinner label={t("app.loading")} />;
  }
  if (catalog.isError)
    return <ErrorState error={catalog.error} onRetry={() => void catalog.refetch()} />;

  const tool = catalog.data.tools.find((candidate) => candidate.id === toolId);
  if (tool === undefined) {
    return (
      <MessageBar intent="warning">
        <MessageBarBody>{t("tools.notFound")}</MessageBarBody>
      </MessageBar>
    );
  }
  const rerunFrom = rerunId !== undefined && source.isSuccess ? source.data : null;
  // Keyed so switching tools (or runs to repeat) starts with a fresh draft and run.
  return (
    <ToolRunner
      key={`${tool.id}:${rerunFrom?.id ?? ""}`}
      tool={tool}
      previous={rerunFrom ? rerunValues(tool, rerunFrom) : undefined}
      rerunFrom={rerunFrom}
    />
  );
}

function ToolRunner({
  tool,
  previous,
  rerunFrom,
}: {
  tool: Tool;
  previous: FieldValues | undefined;
  rerunFrom: Run | null;
}) {
  const styles = useStyles();
  const { t, i18n } = useTranslation();
  const openLink = useOpenExternal();
  const navigate = useNavigate();
  const config = useClientConfig();
  const [draft, setDraft] = useState(() => initialDraft(tool, previous));
  const run = useToolRun();
  const zone = folderZone(tool);
  const folderTool = zone !== null;
  const selection = useFolderSelection(tool.id, zone?.extensions ?? [], folderTool);
  const perRun = filesPerRun(tool, config.data?.upload.max_files_per_run);
  const maxFileBytes = config.data?.upload.max_file_bytes;
  const plan = useMemo(
    () => planBatch(selection.listing?.files ?? [], { maxFilesPerRun: perRun, maxFileBytes }),
    [selection.listing, perRun, maxFileBytes],
  );
  const folderRun = useFolderRun(tool, run, selection, plan, maxFileBytes);
  const running = isRunActive(run.state.phase) || folderRun.running;

  // Folder files and added files are alternatives: the last one chosen wins.
  const fromFolder = selection.input !== null;
  const folderSelection = {
    ...selection,
    pick: async (role: "input" | "output", title: string) => {
      const picked = await selection.pick(role, title);
      if (picked && role === "input") setDraft((current) => ({ ...current, files: [] }));
      return picked;
    },
  };
  const changeDraft = (next: typeof draft) => {
    if (next.files.length > 0 && fromFolder) selection.clear("input");
    setDraft(next);
  };
  const usesFolders = folderTool && (fromFolder || selection.output !== null);
  // Several runs need somewhere to put the results of the earlier ones.
  const needsOutput = fromFolder && plan.parts.length > 1 && selection.output === null;
  const runBlocked =
    folderTool &&
    (selection.relation === "same" ||
      needsOutput ||
      (fromFolder && (selection.loading || selection.listing === null || plan.count === 0)));
  // The result view shows the batch's texts once it is done; the files are in the folder.
  const batchState =
    folderRun.outcome !== null && !folderRun.running && selection.output !== null
      ? combinedState(folderRun.outcome)
      : null;

  return (
    <div className={styles.root}>
      <Button
        className={styles.back}
        appearance="subtle"
        icon={<ArrowLeftRegular />}
        onClick={() => void navigate({ to: "/tools" })}
      >
        {t("tools.back")}
      </Button>

      <PageHeader
        title={tool.name}
        lead={tool.description}
        icon={<ToolIconChip icon={tool.icon} className={styles.chipPosition} />}
        actions={
          tool.web_url && (
            <Button
              appearance="subtle"
              icon={<OpenRegular />}
              onClick={() => openLink(tool.web_url ?? "")}
            >
              {t("tools.openInBrowser")}
            </Button>
          )
        }
      />

      {rerunFrom !== null && (
        <MessageBar intent="info">
          <MessageBarBody>
            {t("history.rerunNote", { date: formatRunDate(rerunFrom.created_at, i18n.language) })}
          </MessageBarBody>
        </MessageBar>
      )}

      <ToolForm
        tool={tool}
        draft={draft}
        onDraftChange={changeDraft}
        running={running}
        maxFileBytes={maxFileBytes}
        inputExtras={
          folderTool && (
            <>
              <FolderPanel
                selection={folderSelection}
                plan={plan}
                perRun={perRun}
                maxFileBytes={maxFileBytes}
                extensions={zone.extensions}
                busy={running}
              />
              {needsOutput && (
                <MessageBar intent="warning">
                  <MessageBarBody>{t("toolFolders.needOutput")}</MessageBarBody>
                </MessageBar>
              )}
            </>
          )
        }
        extraFiles={fromFolder ? plan.count : 0}
        runBlocked={runBlocked}
        {...(fromFolder && plan.parts.length > 1
          ? { runLabel: t("toolFolders.runInParts", { count: plan.parts.length }) }
          : {})}
        onRun={(current) => {
          if (usesFolders) {
            void folderRun.start(current);
            return;
          }
          folderRun.reset();
          void run.start({
            toolId: tool.id,
            text: current.text,
            fields: current.values,
            files: current.files,
            source: "tool_page",
          });
        }}
        onCancel={() => {
          if (folderRun.running) folderRun.cancel();
          else void run.cancel();
        }}
      />

      {selection.output !== null && (
        <FolderSummary
          progress={folderRun.progress}
          running={folderRun.running}
          outcome={folderRun.outcome}
          output={selection.output}
        />
      )}

      <RunResultView
        state={batchState ?? run.state}
        errorText={runErrorMessage(t, run.state.error)}
        fileName={tool.name}
        toolId={tool.id}
      />
    </div>
  );
}
