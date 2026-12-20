/**
 * The tool catalog: search, category pills and a grid of tool cards in the
 * style of the web app's tool tiles (icon chip, name, short description).
 */
import {
  Body1,
  Caption1,
  makeStyles,
  mergeClasses,
  SearchBox,
  Spinner,
  Text,
  ToggleButton,
  tokens,
} from "@fluentui/react-components";
import { Link } from "@tanstack/react-router";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Tool } from "@/api/types";
import { SURFACE_GRAIN } from "@/app/atmosphere";
import { staggerClass, useMotionStyles } from "@/app/motion";
import { EmptyState } from "@/components/EmptyState";
import { ErrorState } from "@/components/ErrorState";
import { PageHeader } from "@/components/PageHeader";
import { ToolIconChip } from "@/components/ToolIcon";
import { visuallyHidden } from "@/components/visuallyHidden";
import { filterTools, useToolCatalog } from "./catalog";

const ALL = "__all__";

const useStyles = makeStyles({
  root: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalXL },
  search: { width: "280px", maxWidth: "100%" },
  pills: {
    display: "flex",
    flexWrap: "wrap",
    gap: tokens.spacingHorizontalS,
    border: "none",
    margin: 0,
    padding: 0,
    minWidth: 0,
  },
  legend: visuallyHidden,
  grid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fill, minmax(232px, 1fr))",
    gap: tokens.spacingHorizontalL,
    listStyle: "none",
    margin: 0,
    padding: 0,
  },
  card: {
    boxSizing: "border-box",
    height: "100%",
    minHeight: "200px",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: tokens.spacingVerticalS,
    padding: tokens.spacingHorizontalXL,
    textAlign: "center",
    textDecoration: "none",
    color: tokens.colorNeutralForeground1,
    backgroundColor: tokens.colorNeutralBackground1,
    backgroundImage: SURFACE_GRAIN,
    border: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusXLarge,
    boxShadow: tokens.shadow4,
    ":focus-visible": {
      outline: `${tokens.strokeWidthThick} solid ${tokens.colorStrokeFocus2}`,
      outlineOffset: "2px",
    },
  },
  chipPosition: { marginBottom: tokens.spacingVerticalXS },
  name: { fontSize: tokens.fontSizeBase400, lineHeight: tokens.lineHeightBase400 },
  description: {
    color: tokens.colorNeutralForeground3,
    display: "-webkit-box",
    WebkitLineClamp: 3,
    WebkitBoxOrient: "vertical",
    overflow: "hidden",
  },
  accepts: {
    marginTop: "auto",
    paddingTop: tokens.spacingVerticalS,
    color: tokens.colorNeutralForeground3,
  },
});

function acceptsLabel(tool: Tool, textLabel: string): string {
  const types = tool.accepts.files.extensions.map((ext) => ext.slice(1).toUpperCase());
  return (tool.accepts.text ? [textLabel, ...types] : types).join(" · ");
}

export function ToolsView() {
  const styles = useStyles();
  const motionStyles = useMotionStyles();
  const { t } = useTranslation();
  const catalog = useToolCatalog();
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<string>(ALL);

  if (catalog.isPending) return <Spinner label={t("app.loading")} />;
  if (catalog.isError)
    return <ErrorState error={catalog.error} onRetry={() => void catalog.refetch()} />;

  const visible = filterTools(catalog.data.tools, {
    query,
    category: category === ALL ? null : category,
  });
  const pills = [{ id: ALL, label: t("tools.all") }, ...catalog.data.categories];

  return (
    <div className={styles.root}>
      <PageHeader
        title={t("tools.title")}
        actions={
          <SearchBox
            className={styles.search}
            value={query}
            onChange={(_, data) => setQuery(data.value)}
            placeholder={t("tools.search")}
            aria-label={t("tools.searchLabel")}
            dismiss={{ "aria-label": t("app.clearSearch") }}
          />
        }
      />

      <fieldset className={styles.pills}>
        <legend className={styles.legend}>{t("tools.filterLabel")}</legend>
        {pills.map((pill) => (
          <ToggleButton
            key={pill.id}
            shape="circular"
            size="small"
            appearance={category === pill.id ? "primary" : "outline"}
            checked={category === pill.id}
            onClick={() => setCategory(pill.id)}
          >
            {pill.label}
          </ToggleButton>
        ))}
      </fieldset>

      {visible.length === 0 ? (
        query.trim() === "" && category === ALL ? (
          <EmptyState sketch="seedling" title={t("tools.noneTitle")} text={t("tools.none")} />
        ) : (
          <EmptyState
            sketch="nothing-found"
            title={t("tools.emptyTitle")}
            text={t("tools.empty")}
          />
        )
      ) : (
        <ul className={styles.grid}>
          {visible.map((tool, index) => (
            <li
              key={tool.id}
              className={mergeClasses(motionStyles.enter, staggerClass(motionStyles, index))}
            >
              <ToolCard tool={tool} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ToolCard({ tool }: { tool: Tool }) {
  const styles = useStyles();
  const motionStyles = useMotionStyles();
  const { t } = useTranslation();
  const id = useId();
  return (
    <Link
      to="/tools/$toolId"
      params={{ toolId: tool.id }}
      className={mergeClasses(styles.card, motionStyles.lift)}
      aria-labelledby={`${id}-name`}
      aria-describedby={`${id}-description`}
    >
      <ToolIconChip icon={tool.icon} className={styles.chipPosition} />
      <Text id={`${id}-name`} weight="semibold" className={styles.name}>
        {tool.name}
      </Text>
      <Body1 id={`${id}-description`} className={styles.description}>
        {tool.description}
      </Body1>
      <Caption1 className={styles.accepts}>{acceptsLabel(tool, t("tools.acceptsText"))}</Caption1>
    </Link>
  );
}
