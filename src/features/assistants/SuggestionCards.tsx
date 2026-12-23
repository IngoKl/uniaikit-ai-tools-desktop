/**
 * Tools an answer suggests (`AssistantResult.suggestions`). A tool the
 * person may run on the desktop opens its page in the app; any other entry
 * (a chatbot, a web-only tool) opens its page on the web, in the browser.
 */
import { Body1, Button, Caption1, makeStyles, tokens } from "@fluentui/react-components";
import { OpenRegular, WrenchRegular } from "@fluentui/react-icons";
import { useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import type { Tool } from "@/api/types";
import { SURFACE_GRAIN } from "@/app/atmosphere";
import { useServices } from "@/app/services";
import { useOpenExternal } from "@/components/OpenLink";
import { ToolIconChip } from "@/components/ToolIcon";
import { useToolCatalog } from "@/features/tools/catalog";
import { instancePageUrl, type Suggestion } from "./answer";

const useStyles = makeStyles({
  list: {
    listStyle: "none",
    margin: 0,
    padding: 0,
    display: "grid",
    gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 220px), 1fr))",
    gap: tokens.spacingHorizontalS,
    maxWidth: "820px",
  },
  card: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
    padding: tokens.spacingHorizontalS,
    borderRadius: tokens.borderRadiusLarge,
    border: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
    backgroundColor: tokens.colorNeutralBackground1,
    backgroundImage: SURFACE_GRAIN,
  },
  text: { flexGrow: 1, minWidth: 0, display: "flex", flexDirection: "column" },
  name: { overflowWrap: "anywhere" },
  description: {
    color: tokens.colorNeutralForeground3,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
});

export function SuggestionCards({ suggestions }: { suggestions: readonly Suggestion[] }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { appInfo } = useServices();
  const openLink = useOpenExternal();
  const catalog = useToolCatalog();
  if (suggestions.length === 0) return null;

  const toolOf = (suggestion: Suggestion): Tool | undefined =>
    suggestion.id === null
      ? undefined
      : catalog.data?.tools.find((tool) => tool.id === suggestion.id);

  return (
    <ul className={styles.list} aria-label={t("assistants.suggestions")}>
      {suggestions.map((suggestion) => {
        const tool = toolOf(suggestion);
        const webUrl =
          suggestion.webPath === null
            ? null
            : instancePageUrl(suggestion.webPath, appInfo.platformUrl);
        if (tool === undefined && webUrl === null) return null;
        const icon =
          tool?.icon ??
          (suggestion.icon ? { kind: "emoji" as const, value: suggestion.icon } : null);
        return (
          <li key={suggestion.id ?? suggestion.name} className={styles.card}>
            <ToolIconChip icon={icon} fallback={WrenchRegular} small />
            <div className={styles.text}>
              <Body1 className={styles.name}>{suggestion.name}</Body1>
              {suggestion.description !== "" && (
                <Caption1 className={styles.description}>{suggestion.description}</Caption1>
              )}
            </div>
            {tool !== undefined ? (
              <Button
                size="small"
                aria-label={t("assistants.openTool", { name: suggestion.name })}
                onClick={() => void navigate({ to: "/tools/$toolId", params: { toolId: tool.id } })}
              >
                {t("assistants.open")}
              </Button>
            ) : (
              <Button
                size="small"
                icon={<OpenRegular />}
                aria-label={t("assistants.openToolWeb", { name: suggestion.name })}
                onClick={() => webUrl !== null && openLink(webUrl)}
              >
                {t("assistants.openWeb")}
              </Button>
            )}
          </li>
        );
      })}
    </ul>
  );
}
