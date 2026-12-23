import {
  Button,
  Caption1,
  Field,
  makeStyles,
  Select,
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
import { Link, useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import type { Run } from "@/api/types";
import { EmptyState } from "@/components/EmptyState";
import { ErrorState } from "@/components/ErrorState";
import { PageHeader } from "@/components/PageHeader";
import { ToolIcon } from "@/components/ToolIcon";
import { formatCredits } from "@/lib/format";
import { useToolCatalog } from "../tools/catalog";
import { formatRunDate, HISTORY_PAGE_SIZE, type HistoryFilter, useRunPage } from "./history";
import { RunStatusBadge } from "./RunStatusBadge";

const useStyles = makeStyles({
  root: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalL },
  filter: { maxWidth: "320px" },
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

export function HistoryView({ filter }: { filter: HistoryFilter }) {
  const styles = useStyles();
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const catalog = useToolCatalog();
  const { tool, offset = 0 } = filter;
  const page = useRunPage(filter);
  const total = page.data?.total ?? 0;
  const show = (next: HistoryFilter) =>
    void navigate({ to: "/history", search: next, replace: true });
  // Nothing to filter before the first run.
  const offered = tool !== undefined || page.data?.total !== 0 ? catalog.data?.tools : undefined;

  return (
    <div className={styles.root}>
      <PageHeader title={t("history.title")} lead={t("history.lead")} />
      {offered && (
        <Field label={t("history.columns.tool")} className={styles.filter}>
          <Select
            value={tool ?? ""}
            onChange={(_, { value }) => show(value === "" ? {} : { tool: value })}
          >
            <option value="">{t("history.allTools")}</option>
            {[...offered]
              .sort((a, b) => a.name.localeCompare(b.name, i18n.language))
              .map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
          </Select>
        </Field>
      )}
      {page.isPending ? (
        <Spinner label={t("app.loading")} />
      ) : page.data === undefined ? (
        <ErrorState error={page.error} onRetry={() => void page.refetch()} />
      ) : total > 0 ? (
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
                <RunRow key={run.id} run={run} list={filter} />
              ))}
            </TableBody>
          </Table>
        </div>
      ) : tool === undefined ? (
        <EmptyState sketch="blank-page" title={t("history.emptyTitle")} text={t("history.empty")} />
      ) : (
        <EmptyState sketch="nothing-found" title={t("history.emptyFilter")} />
      )}
      {/* Always mounted, so a screen reader hears how many runs a filter or a page shows. */}
      <div className={styles.pager}>
        <Caption1 aria-live="polite">
          {page.data && total > 0
            ? t("history.range", { from: offset + 1, to: offset + page.data.runs.length, total })
            : ""}
        </Caption1>
        {total > 0 && (offset > 0 || total > HISTORY_PAGE_SIZE) && (
          <nav className={styles.pager} aria-label={t("history.pagination")}>
            {/* Focusable while disabled: the focus stays while a page loads and on the last one. */}
            <Button
              icon={<ChevronLeftRegular />}
              disabledFocusable={offset === 0 || page.isPlaceholderData}
              onClick={() => show({ ...filter, offset: Math.max(0, offset - HISTORY_PAGE_SIZE) })}
            >
              {t("history.newer")}
            </Button>
            <Button
              icon={<ChevronRightRegular />}
              iconPosition="after"
              disabledFocusable={offset + HISTORY_PAGE_SIZE >= total || page.isPlaceholderData}
              onClick={() => show({ ...filter, offset: offset + HISTORY_PAGE_SIZE })}
            >
              {t("history.older")}
            </Button>
          </nav>
        )}
      </div>
    </div>
  );
}

function RunRow({ run, list }: { run: Run; list: HistoryFilter }) {
  const styles = useStyles();
  const { t, i18n } = useTranslation();
  const input = run.input_filenames?.length ? run.input_filenames.join(", ") : null;
  return (
    <TableRow>
      <TableCell>
        <span className={styles.toolCell}>
          {run.tool?.icon && <ToolIcon icon={run.tool.icon} size={20} />}
          <Link
            className={styles.link}
            to="/history/$runId"
            params={{ runId: run.id }}
            search={list}
          >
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
