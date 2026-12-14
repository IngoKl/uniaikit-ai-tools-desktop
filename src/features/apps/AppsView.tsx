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
  MessageBar,
  MessageBarBody,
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
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { BuilderApp } from "@/api/types";
import { useServices } from "@/app/services";
import { useClientConfig } from "@/auth/session";
import { ErrorState } from "@/components/ErrorState";
import { PageHeader } from "@/components/PageHeader";
import { useSurfaceStyles } from "@/components/Surface";
import { APPS_SEARCH_DELAY_MS, useApps, useDebounced } from "./apps";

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
  const nameId = `app-${app.id}-name`;
  const descriptionId = `app-${app.id}-description`;
  const metaId = `app-${app.id}-meta`;
  // The name names the button; description, owner and badges describe it, so
  // each is read once.
  return (
    <li className={styles.item}>
      <button
        type="button"
        className={mergeClasses(surface.surface, surface.compact, styles.card)}
        aria-labelledby={nameId}
        aria-describedby={`${descriptionId} ${metaId}`}
        onClick={() => onOpen(app)}
      >
        <span className={styles.head}>
          <Subtitle2 as="span" id={nameId} className={styles.name}>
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
  const { t } = useTranslation();
  const config = useClientConfig();
  if (config.isSuccess && config.data.features.apps !== true) {
    return (
      <MessageBar intent="info">
        <MessageBarBody>
          {t("apps.disabled", { platform: config.data.platform_name })}
        </MessageBarBody>
      </MessageBar>
    );
  }
  return <AppList />;
}

function AppList() {
  const styles = useStyles();
  const surface = useSurfaceStyles();
  const { t } = useTranslation();
  const { bridge } = useServices();
  const [query, setQuery] = useState("");
  const search = useDebounced(query, APPS_SEARCH_DELAY_MS);
  const list = useApps(search);
  const [openError, setOpenError] = useState<unknown>(null);
  const apps = list.data?.pages.flatMap((page) => page.apps) ?? [];
  // Only the server knows where the App Builder lives; without it, no button.
  const builderUrl = list.data?.pages[0]?.builder_url;
  const searching = search.trim() !== "";
  const gridRef = useRef<HTMLUListElement>(null);
  // After „Weitere Apps laden“, focus moves to the first new card.
  const [focusIndex, setFocusIndex] = useState<number | null>(null);

  useEffect(() => {
    if (focusIndex === null || apps.length <= focusIndex) return;
    gridRef.current
      ?.querySelectorAll<HTMLButtonElement>(":scope > li > button")
      [focusIndex]?.focus();
    setFocusIndex(null);
  }, [focusIndex, apps.length]);

  const open = (url: string) => {
    setOpenError(null);
    bridge.openExternal(url).catch(setOpenError);
  };

  const loadMore = () => {
    if (list.isFetchingNextPage) return;
    const firstNew = apps.length;
    void list.fetchNextPage().then((result) => {
      if (!result.isError) setFocusIndex(firstNew);
    });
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
            {builderUrl !== undefined && (
              <Button appearance="primary" icon={<OpenRegular />} onClick={() => open(builderUrl)}>
                {t("apps.openBuilder")}
              </Button>
            )}
          </section>
        )
      ) : (
        <>
          <Text role="status" className={styles.muted}>
            {t("apps.count", { count: list.data?.pages[0]?.total ?? apps.length })}
          </Text>
          <ul ref={gridRef} className={styles.grid} aria-label={t("apps.listLabel")}>
            {apps.map((app) => (
              <AppCard key={app.id} app={app} onOpen={(chosen) => open(chosen.web_url)} />
            ))}
          </ul>
          {list.isFetchNextPageError && <ErrorState error={list.error} onRetry={loadMore} />}
          {list.hasNextPage && (
            <Button
              disabledFocusable={list.isFetchingNextPage}
              className={styles.more}
              onClick={loadMore}
            >
              {list.isFetchingNextPage ? t("apps.loadingMore") : t("apps.loadMore")}
            </Button>
          )}
        </>
      )}
    </div>
  );
}
