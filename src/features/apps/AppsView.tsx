/**
 * Apps: the person's App Builder apps and those shared with them, as „Meine
 * Apps“ on the web lists them. Name, description and owner are written by
 * people or a model, so they are shown as plain text. A click opens the
 * app's `web_url` in the system browser; nothing of it runs here.
 */
import {
  Badge,
  Body1,
  Button,
  Caption1,
  makeStyles,
  mergeClasses,
  SearchBox,
  Spinner,
  Subtitle2,
  shorthands,
  Text,
  tokens,
} from "@fluentui/react-components";
import { AppsRegular, OpenRegular } from "@fluentui/react-icons";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useServices } from "@/app/services";
import { useClientConfig } from "@/auth/session";
import { ErrorState } from "@/components/ErrorState";
import { PageHeader } from "@/components/PageHeader";
import { useSurfaceStyles } from "@/components/Surface";
import {
  APPS_SEARCH_DELAY_MS,
  appBuilderUrl,
  type BuilderApp,
  useApps,
  useDebounced,
} from "./apps";

const useStyles = makeStyles({
  root: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalL },
  search: { maxWidth: "420px", width: "100%" },
  grid: {
    listStyleType: "none",
    margin: 0,
    padding: 0,
    display: "grid",
    gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))",
    gap: tokens.spacingHorizontalL,
  },
  item: { display: "flex" },
  card: {
    flexGrow: 1,
    textAlign: "start",
    cursor: "pointer",
    font: "inherit",
    color: tokens.colorNeutralForeground1,
    gap: tokens.spacingVerticalS,
    ":hover": { ...shorthands.borderColor(tokens.colorBrandStroke1) },
    ":focus-visible": {
      outlineStyle: "solid",
      outlineWidth: tokens.strokeWidthThick,
      outlineColor: tokens.colorStrokeFocus2,
    },
  },
  head: { display: "flex", alignItems: "flex-start", gap: tokens.spacingHorizontalS },
  name: { flexGrow: 1, minWidth: 0, overflowWrap: "anywhere" },
  open: { color: tokens.colorNeutralForeground3, flexShrink: 0, fontSize: "16px" },
  description: {
    color: tokens.colorNeutralForeground2,
    overflowWrap: "anywhere",
    display: "-webkit-box",
    WebkitLineClamp: 3,
    WebkitBoxOrient: "vertical",
    overflow: "hidden",
  },
  meta: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
    marginTop: "auto",
  },
  muted: { color: tokens.colorNeutralForeground3 },
  more: { alignSelf: "flex-start" },
  empty: { alignItems: "flex-start" },
  emptyIcon: { fontSize: "32px", color: tokens.colorBrandForeground1 },
});

function AppCard({ app, onOpen }: { app: BuilderApp; onOpen: (app: BuilderApp) => void }) {
  const styles = useStyles();
  const surface = useSurfaceStyles();
  const { t } = useTranslation();
  const descriptionId = `app-${app.id}-description`;
  const metaId = `app-${app.id}-meta`;
  return (
    <li className={styles.item}>
      <button
        type="button"
        className={mergeClasses(surface.surface, surface.compact, styles.card)}
        aria-describedby={`${descriptionId} ${metaId}`}
        onClick={() => onOpen(app)}
      >
        <span className={styles.head}>
          <Subtitle2 as="span" className={styles.name}>
            {app.name}
          </Subtitle2>
          <OpenRegular className={styles.open} aria-hidden />
        </span>
        <Body1 as="span" id={descriptionId} className={styles.description}>
          {app.description.trim() !== "" ? app.description : t("apps.noDescription")}
        </Body1>
        <span className={styles.meta} id={metaId}>
          <Caption1 className={styles.muted}>{t("apps.owner", { name: app.owner_name })}</Caption1>
          {app.shared && (
            <Badge appearance="tint" color="brand">
              {t("apps.shared")}
            </Badge>
          )}
          {!app.published && (
            <Badge appearance="tint" color="informative">
              {t("apps.draft")}
            </Badge>
          )}
        </span>
      </button>
    </li>
  );
}

export function AppsView() {
  const styles = useStyles();
  const surface = useSurfaceStyles();
  const { t } = useTranslation();
  const { bridge, appInfo } = useServices();
  const config = useClientConfig();
  const [query, setQuery] = useState("");
  const search = useDebounced(query, APPS_SEARCH_DELAY_MS);
  const list = useApps(search);
  const [openError, setOpenError] = useState<unknown>(null);
  const apps = list.data?.pages.flatMap((page) => page.apps) ?? [];
  const webUrl = config.data?.web_url ?? appInfo.platformUrl;
  const searching = search.trim() !== "";

  const open = (url: string) => {
    setOpenError(null);
    bridge.openExternal(url).catch(setOpenError);
  };

  return (
    <div className={styles.root}>
      <PageHeader title={t("apps.title")} lead={t("apps.lead")} />
      <SearchBox
        className={styles.search}
        value={query}
        onChange={(_, data) => setQuery(data.value)}
        placeholder={t("apps.search")}
        aria-label={t("apps.searchLabel")}
        dismiss={{ "aria-label": t("app.clearSearch") }}
      />
      {openError !== null && <ErrorState error={openError} />}
      {list.isPending ? (
        <Spinner label={t("apps.loading")} />
      ) : list.isError && list.data === undefined ? (
        <ErrorState error={list.error} onRetry={() => void list.refetch()} />
      ) : apps.length === 0 ? (
        searching ? (
          <Body1 role="status">{t("apps.noMatches", { query: search.trim() })}</Body1>
        ) : (
          <section
            className={mergeClasses(surface.surface, styles.empty)}
            aria-labelledby="apps-empty"
          >
            <AppsRegular className={styles.emptyIcon} aria-hidden />
            <Subtitle2 id="apps-empty">{t("apps.emptyTitle")}</Subtitle2>
            <Body1>{t("apps.emptyText")}</Body1>
            <Button
              appearance="primary"
              icon={<OpenRegular />}
              onClick={() => open(appBuilderUrl(webUrl))}
            >
              {t("apps.openBuilder")}
            </Button>
          </section>
        )
      ) : (
        <>
          <Text role="status" className={styles.muted}>
            {t("apps.count", { count: list.data?.pages[0]?.total ?? apps.length })}
          </Text>
          <ul className={styles.grid} aria-label={t("apps.listLabel")}>
            {apps.map((app) => (
              <AppCard key={app.id} app={app} onOpen={(chosen) => open(chosen.web_url)} />
            ))}
          </ul>
          {list.hasNextPage && (
            <Button
              disabled={list.isFetchingNextPage}
              className={styles.more}
              onClick={() => void list.fetchNextPage()}
            >
              {list.isFetchingNextPage ? t("apps.loadingMore") : t("apps.loadMore")}
            </Button>
          )}
        </>
      )}
    </div>
  );
}
