/**
 * Start: the tools used most, the latest results and the latest chats; one
 * click continues any of them.
 */
import {
  Body1,
  Button,
  Caption1,
  makeStyles,
  mergeClasses,
  Spinner,
  Subtitle2,
  shorthands,
  Text,
  tokens,
} from "@fluentui/react-components";
import { ArrowRightRegular, BotRegular } from "@fluentui/react-icons";
import { Link, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useId } from "react";
import { useTranslation } from "react-i18next";
import { SURFACE_GRAIN } from "@/app/atmosphere";
import { useClientConfig, useMe } from "@/auth/session";
import { ErrorState } from "@/components/ErrorState";
import { PageHeader } from "@/components/PageHeader";
import { ToolIconChip } from "@/components/ToolIcon";
import { formatShortDate } from "@/lib/dates";
import { phaseOfStatus } from "@/runs/runState";
import { chatPathFor } from "../chats/chats";
import { RunStatusBadge } from "../history/RunStatusBadge";
import { useToolCatalog } from "../tools/catalog";
import {
  MOST_USED_COUNT,
  mostUsedTools,
  RECENT_RESULT_COUNT,
  useRecentConversations,
  useRecentRuns,
} from "./start";

const useStyles = makeStyles({
  root: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalXXL,
    maxWidth: "1080px",
  },
  columns: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 320px), 1fr))",
    gap: tokens.spacingHorizontalXXL,
    alignItems: "start",
  },
  section: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalM,
    padding: tokens.spacingHorizontalXL,
    borderRadius: tokens.borderRadiusLarge,
    border: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
    backgroundColor: tokens.colorNeutralBackground3,
    backgroundImage: SURFACE_GRAIN,
  },
  heading: { margin: 0 },
  more: { alignSelf: "flex-start" },
  tiles: {
    listStyle: "none",
    margin: 0,
    padding: 0,
    display: "grid",
    gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 200px), 1fr))",
    gap: tokens.spacingHorizontalM,
  },
  rows: {
    listStyle: "none",
    margin: 0,
    padding: 0,
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalXS,
  },
  card: {
    boxSizing: "border-box",
    height: "100%",
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalM,
    padding: `${tokens.spacingVerticalS} ${tokens.spacingHorizontalM}`,
    textDecoration: "none",
    color: tokens.colorNeutralForeground1,
    backgroundColor: tokens.colorNeutralBackground1,
    backgroundImage: SURFACE_GRAIN,
    border: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusLarge,
    transitionProperty: "box-shadow, border-color",
    transitionDuration: tokens.durationNormal,
    ":hover": { boxShadow: tokens.shadow4, ...shorthands.borderColor(tokens.colorBrandStroke2) },
    ":focus-visible": {
      outline: `${tokens.strokeWidthThick} solid ${tokens.colorStrokeFocus2}`,
      outlineOffset: "2px",
    },
    "@media (prefers-reduced-motion: reduce)": { transitionDuration: "0s" },
  },
  text: {
    flexGrow: 1,
    minWidth: 0,
    display: "flex",
    flexDirection: "column",
  },
  ellipsis: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  meta: { color: tokens.colorNeutralForeground3 },
  note: { color: tokens.colorNeutralForeground3 },
});

export function StartView() {
  const styles = useStyles();
  const { t } = useTranslation();
  const me = useMe();
  const config = useClientConfig();
  const chats = config.data?.features?.chats === true;
  const name = me.data?.user.display_name;

  return (
    <div className={styles.root}>
      <PageHeader
        title={name ? t("start.greeting", { name }) : t("nav.start")}
        lead={t("start.lead")}
      />
      <MostUsed />
      <div className={styles.columns}>
        <RecentResults />
        {chats && <RecentChats />}
      </div>
    </div>
  );
}

function Section({
  title,
  more,
  children,
}: {
  title: string;
  more: { label: string; to: "/tools" | "/history" | "/chats" };
  children: ReactNode;
}) {
  const styles = useStyles();
  const id = useId();
  const navigate = useNavigate();
  return (
    <section className={styles.section} aria-labelledby={id}>
      <Subtitle2 as="h2" id={id} className={styles.heading}>
        {title}
      </Subtitle2>
      {children}
      <Button
        className={styles.more}
        appearance="secondary"
        icon={<ArrowRightRegular />}
        iconPosition="after"
        onClick={() => void navigate({ to: more.to })}
      >
        {more.label}
      </Button>
    </section>
  );
}

/** Loading, error and empty states shared by the sections. A failed refetch keeps the list. */
function SectionBody({
  query,
  empty,
  children,
}: {
  query: { isPending: boolean; data: unknown; error: unknown; refetch: () => unknown };
  empty: string | null;
  children: ReactNode;
}): ReactNode {
  const styles = useStyles();
  const { t } = useTranslation();
  if (query.isPending) return <Spinner size="small" label={t("app.loading")} />;
  if (query.data === undefined)
    return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  if (empty !== null) return <Body1 className={styles.note}>{empty}</Body1>;
  return children;
}

function MostUsed() {
  const styles = useStyles();
  const { t } = useTranslation();
  const runs = useRecentRuns();
  const catalog = useToolCatalog();
  const tools =
    runs.data && catalog.data ? mostUsedTools(runs.data, catalog.data.tools, MOST_USED_COUNT) : [];
  const state = {
    isPending: runs.isPending || catalog.isPending,
    data: runs.data && catalog.data,
    error: runs.error ?? catalog.error,
    refetch: () => Promise.all([runs.refetch(), catalog.refetch()]),
  };

  return (
    <Section title={t("start.mostUsed")} more={{ label: t("start.allTools"), to: "/tools" }}>
      <SectionBody query={state} empty={tools.length === 0 ? t("start.mostUsedEmpty") : null}>
        <ul className={styles.tiles}>
          {tools.map((tool) => (
            <li key={tool.id}>
              <Link to="/tools/$toolId" params={{ toolId: tool.id }} className={styles.card}>
                <ToolIconChip icon={tool.icon} small />
                <Text weight="semibold" className={mergeClasses(styles.text, styles.ellipsis)}>
                  {tool.name}
                </Text>
              </Link>
            </li>
          ))}
        </ul>
      </SectionBody>
    </Section>
  );
}

function RecentResults() {
  const styles = useStyles();
  const { t, i18n } = useTranslation();
  const runs = useRecentRuns();
  const recent = runs.data?.slice(0, RECENT_RESULT_COUNT) ?? [];

  return (
    <Section
      title={t("start.recentResults")}
      more={{ label: t("start.allResults"), to: "/history" }}
    >
      <SectionBody query={runs} empty={recent.length === 0 ? t("start.recentResultsEmpty") : null}>
        <ul className={styles.rows}>
          {recent.map((run) => (
            <li key={run.id}>
              <Link to="/history/$runId" params={{ runId: run.id }} className={styles.card}>
                <ToolIconChip icon={run.tool?.icon} small />
                <span className={styles.text}>
                  <Text weight="semibold" className={styles.ellipsis}>
                    {run.tool?.name ?? t("history.unknownTool")}
                  </Text>
                  <Caption1 className={mergeClasses(styles.meta, styles.ellipsis)}>
                    {[
                      run.input_filenames?.join(", ") || t("history.textInput"),
                      formatShortDate(run.created_at, i18n.language),
                    ].join(" · ")}
                  </Caption1>
                </span>
                {phaseOfStatus(run.status) !== "succeeded" && (
                  <RunStatusBadge status={run.status} />
                )}
              </Link>
            </li>
          ))}
        </ul>
      </SectionBody>
    </Section>
  );
}

function RecentChats() {
  const styles = useStyles();
  const { t, i18n } = useTranslation();
  const conversations = useRecentConversations();
  const recent = conversations.data ?? [];

  return (
    <Section title={t("start.recentChats")} more={{ label: t("start.allChats"), to: "/chats" }}>
      <SectionBody
        query={conversations}
        empty={recent.length === 0 ? t("start.recentChatsEmpty") : null}
      >
        <ul className={styles.rows}>
          {recent.map((conversation) => (
            <li key={conversation.id}>
              <Link
                to={chatPathFor(conversation.chatbot.id)}
                search={{ c: conversation.id }}
                className={styles.card}
              >
                <ToolIconChip icon={null} fallback={BotRegular} small />
                <span className={styles.text}>
                  <Text weight="semibold" className={styles.ellipsis}>
                    {conversation.title || t("chats.untitled")}
                  </Text>
                  <Caption1 className={mergeClasses(styles.meta, styles.ellipsis)}>
                    {conversation.chatbot.name} ·{" "}
                    {formatShortDate(conversation.updated_at, i18n.language)}
                  </Caption1>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </SectionBody>
    </Section>
  );
}
