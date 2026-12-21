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
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { Run, Tool } from "@/api/types";
import { useServices } from "@/app/services";
import { useClientConfig } from "@/auth/session";
import { ErrorState } from "@/components/ErrorState";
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
  const { bridge } = useServices();
  const navigate = useNavigate();
  const config = useClientConfig();
  const [draft, setDraft] = useState(() => initialDraft(tool, previous));
  const run = useToolRun();
  const running = isRunActive(run.state.phase);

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
              onClick={() => void bridge.openExternal(tool.web_url ?? "").catch(() => {})}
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
        onDraftChange={setDraft}
        running={running}
        maxFileBytes={config.data?.upload.max_file_bytes}
        onRun={(current) =>
          void run.start({
            toolId: tool.id,
            text: current.text,
            fields: current.values,
            files: current.files,
            source: "tool_page",
          })
        }
        onCancel={() => void run.cancel()}
      />

      <RunResultView
        state={run.state}
        errorText={runErrorMessage(t, run.state.error)}
        fileName={tool.name}
      />
    </div>
  );
}
