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
import type { Tool } from "@/api/types";
import { useServices } from "@/app/services";
import { useClientConfig } from "@/auth/session";
import { ErrorState } from "@/components/ErrorState";
import { PageHeader } from "@/components/PageHeader";
import { RunResultView } from "@/components/RunResultView";
import { ToolIconChip } from "@/components/ToolIcon";
import { initialDraft } from "@/components/toolForm/model";
import { ToolForm } from "@/components/toolForm/ToolForm";
import { runErrorMessage } from "@/lib/errorMessage";
import { isRunActive } from "@/runs/runState";
import { useToolRun } from "@/runs/useToolRun";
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

export function ToolPage({ toolId }: { toolId: string }) {
  const { t } = useTranslation();
  const catalog = useToolCatalog();

  if (catalog.isPending) return <Spinner label={t("app.loading")} />;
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
  // Keyed so switching tools starts with a fresh draft and run.
  return <ToolRunner key={tool.id} tool={tool} />;
}

function ToolRunner({ tool }: { tool: Tool }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const { bridge } = useServices();
  const navigate = useNavigate();
  const config = useClientConfig();
  const [draft, setDraft] = useState(() => initialDraft(tool));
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
              onClick={() => void bridge.openExternal(tool.web_url ?? "")}
            >
              {t("tools.openInBrowser")}
            </Button>
          )
        }
      />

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

      <RunResultView state={run.state} errorText={runErrorMessage(t, run.state.error)} />
    </div>
  );
}
