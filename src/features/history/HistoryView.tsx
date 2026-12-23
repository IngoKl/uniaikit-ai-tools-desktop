import {
  Button,
  Caption1,
  makeStyles,
  Spinner,
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow,
  tokens,
} from "@fluentui/react-components";
import { ChevronLeftRegular, ChevronRightRegular } from "@fluentui/react-icons";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { Run } from "@/api/types";
import { EmptyState } from "@/components/EmptyState";
import { ErrorState } from "@/components/ErrorState";
import { PageHeader } from "@/components/PageHeader";
import { ToolIcon } from "@/components/ToolIcon";
import { formatCredits } from "@/lib/format";
import { formatRunDate, HISTORY_PAGE_SIZE, useRunPage } from "./history";
import { RunStatusBadge } from "./RunStatusBadge";

const useStyles = makeStyles({
  root: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalL },
  // Narrow windows scroll the table sideways instead of squeezing it.
  scroller: { overflowX: "auto" },
  // Columns size to their content; Fluent's default fixed layout cuts names off.
  table: { minWidth: "640px", tableLayout: "auto" },
  noWrap: { whiteSpace: "nowrap" },
  toolCell: { display: "flex", alignItems: "center", gap: tokens.spacingHorizontalS },
  link: {
    color: tokens.colorBrandForegroundLink,
    fontWeight: tokens.fontWeightSemibold,
    textDecorationLine: "none",
    ":hover": { textDecorationLine: "underline", color: tokens.colorBrandForegroundLinkHover },
  },
  muted: { color: tokens.colorNeutralForeground3 },
  pager: {
    display: "flex",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: tokens.spacingHorizontalS,
  },
});

export function HistoryView() {
  const styles = useStyles();
  const { t } = useTranslation();
  const [offset, setOffset] = useState(0);
  const page = useRunPage(offset);
  const range = page.data
    ? t("history.range", {
        from: page.data.total === 0 ? 0 : offset + 1,
        to: offset + page.data.runs.length,
        total: page.data.total,
      })
    : "";

  return (
    <div className={styles.root}>
      <PageHeader title={t("history.title")} lead={t("history.lead")} />
      {page.isPending ? (
        <Spinner label={t("app.loading")} />
      ) : page.data === undefined ? (
        <ErrorState error={page.error} onRetry={() => void page.refetch()} />
      ) : page.data.runs.length === 0 && offset === 0 ? (
        <EmptyState sketch="blank-page" title={t("history.emptyTitle")} text={t("history.empty")} />
      ) : (
        <>
          <div className={styles.scroller}>
            <Table className={styles.table} aria-label={t("history.tableLabel")}>
              <TableHeader>
                <TableRow>
                  <TableHeaderCell>{t("history.columns.tool")}</TableHeaderCell>
                  <TableHeaderCell>{t("history.columns.input")}</TableHeaderCell>
                  <TableHeaderCell>{t("history.columns.status")}</TableHeaderCell>
                  <TableHeaderCell>{t("history.columns.credits")}</TableHeaderCell>
                  <TableHeaderCell>{t("history.columns.started")}</TableHeaderCell>
                </TableRow>
              </TableHeader>
              <TableBody>
                {page.data.runs.map((run) => (
                  <RunRow key={run.id} run={run} />
                ))}
              </TableBody>
            </Table>
          </div>
          {offset === 0 && page.data.total <= HISTORY_PAGE_SIZE ? (
            <div className={styles.pager}>
              <Caption1>{range}</Caption1>
            </div>
          ) : (
            <nav className={styles.pager} aria-label={t("history.pagination")}>
              <Caption1 aria-live="polite">{range}</Caption1>
              <Button
                icon={<ChevronLeftRegular />}
                disabled={offset === 0 || page.isPlaceholderData}
                onClick={() => setOffset(Math.max(0, offset - HISTORY_PAGE_SIZE))}
              >
                {t("history.newer")}
              </Button>
              <Button
                icon={<ChevronRightRegular />}
                iconPosition="after"
                disabled={offset + HISTORY_PAGE_SIZE >= page.data.total || page.isPlaceholderData}
                onClick={() => setOffset(offset + HISTORY_PAGE_SIZE)}
              >
                {t("history.older")}
              </Button>
            </nav>
          )}
        </>
      )}
    </div>
  );
}

function RunRow({ run }: { run: Run }) {
  const styles = useStyles();
  const { t, i18n } = useTranslation();
  const input = run.input_filenames?.length ? run.input_filenames.join(", ") : null;
  return (
    <TableRow>
      <TableCell>
        <span className={styles.toolCell}>
          {run.tool?.icon && <ToolIcon icon={run.tool.icon} size={20} />}
          <Link className={styles.link} to="/history/$runId" params={{ runId: run.id }}>
            {run.tool?.name ?? t("history.unknownTool")}
          </Link>
        </span>
      </TableCell>
      <TableCell>
        {input ?? <span className={styles.muted}>{t("history.textInput")}</span>}
      </TableCell>
      <TableCell className={styles.noWrap}>
        <RunStatusBadge status={run.status} />
      </TableCell>
      <TableCell>
        {run.credits_charged != null ? (
          formatCredits(run.credits_charged, i18n.language)
        ) : (
          <span className={styles.muted}>{t("history.none")}</span>
        )}
      </TableCell>
      <TableCell>{formatRunDate(run.created_at, i18n.language)}</TableCell>
    </TableRow>
  );
}
