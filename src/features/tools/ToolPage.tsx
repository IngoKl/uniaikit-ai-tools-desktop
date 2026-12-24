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
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Run, Tool } from "@/api/types";
import { KeptView } from "@/app/keptViews";
import { useClientConfig } from "@/auth/session";
import { ErrorState } from "@/components/ErrorState";
import { useOpenExternal } from "@/components/OpenLink";
import { PageHeader } from "@/components/PageHeader";
import { RunResultView } from "@/components/RunResultView";
import { ToolIconChip } from "@/components/ToolIcon";
import { fitDraft, initialDraft } from "@/components/toolForm/model";
import { ToolForm } from "@/components/toolForm/ToolForm";
import { runErrorMessage } from "@/lib/errorMessage";
import { lowestLimit, maxContentBytes, textBytes } from "@/lib/uploadLimits";
import { isRunActive } from "@/runs/runState";
import { useToolRun } from "@/runs/useToolRun";

import { formatRunDate, rerunValues, useRun } from "../history/history";
import { useToolCatalog } from "./catalog";
import { FolderPanel } from "./folders/FolderPanel";
import { FolderSummary } from "./folders/FolderSummary";
import { filesPerRun, folderZone, planBatch } from "./folders/plan";
import { combinedState, useFolderRun } from "./folders/useFolderRun";
import { useFolderSelection } from "./folders/useFolderSelection";
import { RiskNotice } from "./RiskNotice";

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
  // If that run cannot be loaded, the form simply keeps its own.
  const { data: rerunFrom, isPending: rerunPending } = useRun(rerunId);
  // Another one each time the person opens the page.
  const [visit] = useState(() => Symbol("visit"));

  if (catalog.isPending || (rerunId !== undefined && rerunPending)) {
    return <Spinner label={t("app.loading")} />;
  }
  // A failed refetch keeps the open page: the form and the result are the person's.
  if (catalog.data === undefined)
    return <ErrorState error={catalog.error} onRetry={() => void catalog.refetch()} />;

  const tool = catalog.data.tools.find((candidate) => candidate.id === toolId);
  if (tool === undefined) {
    return (
      <MessageBar intent="warning">
        <MessageBarBody>{t("tools.notFound")}</MessageBarBody>
      </MessageBar>
    );
  }
  // One page per tool, kept while the person is elsewhere: the form, the run
  // or folder batch that goes on, and the result.
  return (
    <KeptView id={`tools/${tool.id}`}>
      <ToolRunner tool={tool} rerunFrom={rerunFrom} visit={visit} />
    </KeptView>
  );
}

function ToolRunner({
  tool,
  rerunFrom,
  visit,
}: {
  tool: Tool;
  rerunFrom: Run | undefined;
  visit: symbol;
}) {
  const styles = useStyles();
  const { t, i18n } = useTranslation();
  const openLink = useOpenExternal();
  const navigate = useNavigate();
  const config = useClientConfig();
  const [draft, setDraft] = useState(() => initialDraft(tool));
  // The settings of a run to repeat replace the form's; the text and the files stay.
  const [repeated, setRepeated] = useState<{ run: Run; visit: symbol } | null>(null);
  if (rerunFrom !== undefined && visit !== repeated?.visit) {
    setRepeated({ run: rerunFrom, visit });
    const { values } = initialDraft(tool, rerunValues(tool, rerunFrom));
    setDraft((current) => ({ ...current, values }));
  }
  // The page stays for as long as the person is signed in; the tool's form may change meanwhile.
  const [formOf, setFormOf] = useState(tool);
  if (tool !== formOf) {
    setFormOf(tool);
    setDraft((current) => fitDraft(tool, current));
  }
  // Taken over once: a step back to this page finds the form as the person left it.
  useEffect(() => {
    if (rerunFrom !== undefined)
      void navigate({ to: "/tools/$toolId", params: { toolId: tool.id }, replace: true });
  }, [rerunFrom, tool.id, navigate]);
  const run = useToolRun();
  const zone = folderZone(tool);
  const folderTool = zone !== null;
  const selection = useFolderSelection(tool.id, zone?.extensions ?? [], folderTool, visit);
  const perRun = filesPerRun(tool, config.data?.upload.max_files_per_run);
  const maxFileBytes = config.data?.upload.max_file_bytes;
  const contentBytes = maxContentBytes(config.data?.upload);
  // The text of the form goes along with every part.
  const typedBytes = useMemo(() => textBytes(draft.text), [draft.text]);
  const maxPartBytes = lowestLimit(
    contentBytes === undefined ? undefined : Math.max(0, contentBytes - typedBytes),
    tool.accepts.files.max_total_bytes,
  );
  const maxFolderFileBytes = lowestLimit(maxFileBytes, maxPartBytes);
  const plan = useMemo(
    () =>
      planBatch(selection.listing?.files ?? [], {
        maxFilesPerRun: perRun,
        maxFileBytes,
        maxPartBytes,
      }),
    [selection.listing, perRun, maxFileBytes, maxPartBytes],
  );
  const folderRun = useFolderRun(tool, run, selection, plan, maxFolderFileBytes);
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
  // The folder summary says how the folder's runs went; only the last run speaks here.
  const summarized = selection.output !== null && (folderRun.running || folderRun.outcome !== null);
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

      <RiskNotice risks={tool.risk} />

      {repeated !== null && (
        <MessageBar intent="info">
          <MessageBarBody>
            {t("history.rerunNote", {
              date: formatRunDate(repeated.run.created_at, i18n.language),
            })}
          </MessageBarBody>
        </MessageBar>
      )}

      <ToolForm
        tool={tool}
        draft={draft}
        onDraftChange={changeDraft}
        running={running}
        maxFileBytes={maxFileBytes}
        maxContentBytes={contentBytes}
        inputExtras={
          folderTool && (
            <>
              <FolderPanel
                selection={folderSelection}
                plan={plan}
                perRun={perRun}
                maxFileBytes={maxFolderFileBytes}
                maxPartBytes={maxPartBytes}
                extensions={zone.extensions}
                busy={running}
                blocksRun={runBlocked && !selection.loading}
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
        onShowRun={(runId) => void navigate({ to: "/history/$runId", params: { runId } })}
        announceReady={!summarized}
      />
    </div>
  );
}
