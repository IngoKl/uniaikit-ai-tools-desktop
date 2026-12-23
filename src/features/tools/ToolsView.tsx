/**
 * The tool catalog: search, the web catalog's activities as pills, and a grid
 * of tool cards per activity in the style of the web app's tool tiles (icon
 * chip, name, short description).
 */
import {
  Body1,
  Caption1,
  makeStyles,
  mergeClasses,
  SearchBox,
  Spinner,
  Subtitle2,
  Text,
  ToggleButton,
  tokens,
} from "@fluentui/react-components";
import { CheckmarkRegular } from "@fluentui/react-icons";
import { Link } from "@tanstack/react-router";
import { useId } from "react";
import { useTranslation } from "react-i18next";
import type { Tool } from "@/api/types";
import { SURFACE_GRAIN } from "@/app/atmosphere";
import { useKeptState } from "@/app/keptViews";
import { staggerClass, useMotionStyles } from "@/app/motion";
import { EmptyState } from "@/components/EmptyState";
import { ErrorState } from "@/components/ErrorState";
import { PageHeader } from "@/components/PageHeader";
import { ToolIconChip } from "@/components/ToolIcon";
import { visuallyHidden } from "@/components/visuallyHidden";
import { filterTools, sectionTools, type ToolSection, useToolCatalog } from "./catalog";

const ALL = "__all__";
const OTHER = "__other__";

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
  sections: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalXXL },
  section: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalM },
  heading: { margin: 0 },
  grid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 232px), 1fr))",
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
  const { t } = useTranslation();
  const catalog = useToolCatalog();
  const [query, setQuery] = useKeptState("tools/query", "");
  const [chosenGroup, setGroup] = useKeptState<string>("tools/group", ALL);

  if (catalog.isPending) return <Spinner label={t("app.loading")} />;
  // A failed refetch keeps the list, the search and the filter.
  if (catalog.data === undefined)
    return <ErrorState error={catalog.error} onRetry={() => void catalog.refetch()} />;

  const { tools, groups, groupBy } = catalog.data;
  // The catalog may have lost the group since the person chose it.
  const group = groups.some(({ id }) => id === chosenGroup) ? chosenGroup : ALL;
  const visible = filterTools(tools, { query, group: group === ALL ? null : group, groupBy });
  const sections = sectionTools(visible, groups, groupBy);
  const headed = sections.some((section) => section.chip !== null);
  const pills = [{ id: ALL, label: t("tools.all") }, ...groups];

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
            appearance="outline"
            icon={group === pill.id ? <CheckmarkRegular /> : null}
            checked={group === pill.id}
            onClick={() => setGroup(pill.id)}
          >
            {pill.label}
          </ToggleButton>
        ))}
      </fieldset>

      {visible.length === 0 ? (
        query.trim() === "" && group === ALL ? (
          <EmptyState sketch="seedling" title={t("tools.noneTitle")} text={t("tools.none")} />
        ) : (
          <EmptyState
            sketch="nothing-found"
            title={t("tools.emptyTitle")}
            text={t("tools.empty")}
          />
        )
      ) : headed ? (
        <div className={styles.sections}>
          {sections.map((section, index) => (
            <CatalogSection
              key={section.chip?.id ?? OTHER}
              section={section}
              title={section.chip?.label ?? t("tools.otherTools")}
              firstIndex={sections
                .slice(0, index)
                .reduce((count, before) => count + before.tools.length, 0)}
            />
          ))}
        </div>
      ) : (
        <ToolGrid tools={visible} firstIndex={0} />
      )}
    </div>
  );
}

function CatalogSection({
  section,
  title,
  firstIndex,
}: {
  section: ToolSection;
  title: string;
  firstIndex: number;
}) {
  const styles = useStyles();
  const id = useId();
  return (
    <section className={styles.section} aria-labelledby={id}>
      <Subtitle2 as="h2" id={id} className={styles.heading}>
        {title}
      </Subtitle2>
      <ToolGrid tools={section.tools} firstIndex={firstIndex} />
    </section>
  );
}

/** Cards of *tools*; *firstIndex* continues the entrance stagger across sections. */
function ToolGrid({ tools, firstIndex }: { tools: readonly Tool[]; firstIndex: number }) {
  const styles = useStyles();
  const motionStyles = useMotionStyles();
  return (
    <ul className={styles.grid}>
      {tools.map((tool, index) => (
        <li
          key={tool.id}
          className={mergeClasses(
            motionStyles.enter,
            staggerClass(motionStyles, firstIndex + index),
          )}
        >
          <ToolCard tool={tool} />
        </li>
      ))}
    </ul>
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
