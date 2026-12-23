/**
 * The left column of Chats and of the KI-Chat: „Neuer Chat“, search and the
 * person's conversations of that view (`scope`).
 */
import {
  Body1,
  Button,
  Caption1,
  makeStyles,
  mergeClasses,
  SearchBox,
  Spinner,
  Text,
  tokens,
} from "@fluentui/react-components";
import { ComposeRegular } from "@fluentui/react-icons";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { currentEntryBar } from "@/components/currentEntryBar";
import { ErrorState } from "@/components/ErrorState";
import { formatShortDate } from "@/lib/dates";
import { type ConversationScope, useConversationList } from "./chats";

/** Typing pauses this long before the list is searched. */
const SEARCH_DELAY_MS = 300;

const useStyles = makeStyles({
  root: {
    minHeight: 0,
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalM,
  },
  scroller: {
    flexGrow: 1,
    minHeight: 0,
    overflowY: "auto",
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalS,
    // Room for focus outlines at the edges.
    padding: tokens.spacingHorizontalXXS,
  },
  list: {
    listStyle: "none",
    margin: 0,
    padding: 0,
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalXXS,
  },
  item: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalXXS,
    padding: `${tokens.spacingVerticalS} ${tokens.spacingHorizontalM}`,
    borderRadius: tokens.borderRadiusLarge,
    textDecoration: "none",
    color: tokens.colorNeutralForeground1,
    ":hover": { backgroundColor: tokens.colorNeutralBackground1Hover },
    ":focus-visible": {
      outline: `${tokens.strokeWidthThick} solid ${tokens.colorStrokeFocus2}`,
      outlineOffset: "-2px",
    },
  },
  selected: {
    backgroundColor: tokens.colorBrandBackground2,
    ":hover": { backgroundColor: tokens.colorBrandBackground2Hover },
    ...currentEntryBar,
  },
  title: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  meta: {
    color: tokens.colorNeutralForeground3,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  note: { color: tokens.colorNeutralForeground3, padding: `0 ${tokens.spacingHorizontalM}` },
});

function useDebounced<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

export function ConversationList({
  selectedId,
  className,
  scope = "chats",
}: {
  selectedId: string | null;
  className?: string;
  scope?: ConversationScope;
}) {
  const styles = useStyles();
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const search = useDebounced(query, SEARCH_DELAY_MS);
  const list = useConversationList(search, scope);
  const kiChat = scope === "ki-chat";
  const path = kiChat ? "/ki-chat" : "/chats";
  // Pages are offsets into a list that re-sorts with every message, so one
  // conversation can show up on two pages; keep its first (newest) place.
  const seen = new Set<string>();
  const conversations = (list.data?.pages.flatMap((page) => page.conversations) ?? []).filter(
    (conversation) => {
      if (seen.has(conversation.id)) return false;
      seen.add(conversation.id);
      return true;
    },
  );

  return (
    <div className={mergeClasses(styles.root, className)}>
      <Button icon={<ComposeRegular />} onClick={() => void navigate({ to: path })}>
        {kiChat ? t("kiChat.newChat") : t("chats.newChat")}
      </Button>
      <SearchBox
        value={query}
        onChange={(_, data) => setQuery(data.value)}
        placeholder={t("chats.search")}
        aria-label={t("chats.searchLabel")}
        dismiss={{ "aria-label": t("app.clearSearch") }}
      />
      <div className={styles.scroller}>
        {list.isPending ? (
          <Spinner size="small" label={t("app.loading")} />
        ) : list.isError && list.data === undefined ? (
          <ErrorState error={list.error} onRetry={() => void list.refetch()} />
        ) : conversations.length === 0 ? (
          <Body1 className={styles.note}>
            {search.trim() !== ""
              ? t("chats.noMatches")
              : kiChat
                ? t("kiChat.empty")
                : t("chats.empty")}
          </Body1>
        ) : (
          <nav aria-label={kiChat ? t("kiChat.listLabel") : t("chats.listLabel")}>
            <ul className={styles.list}>
              {conversations.map((conversation) => {
                const selected = conversation.id === selectedId;
                return (
                  <li key={conversation.id}>
                    <Link
                      to={path}
                      search={{ c: conversation.id }}
                      className={mergeClasses(styles.item, selected && styles.selected)}
                      aria-current={selected ? "page" : undefined}
                    >
                      <Text weight="semibold" className={styles.title}>
                        {conversation.title || t("chats.untitled")}
                      </Text>
                      <Caption1 className={styles.meta}>
                        {conversation.chatbot.name} ·{" "}
                        {formatShortDate(conversation.updated_at, i18n.language)}
                      </Caption1>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </nav>
        )}
        {list.isFetchNextPageError && (
          <ErrorState error={list.error} onRetry={() => void list.fetchNextPage()} />
        )}
        {list.hasNextPage && (
          <Button
            appearance="subtle"
            disabled={list.isFetchingNextPage}
            onClick={() => void list.fetchNextPage()}
          >
            {t("chats.more")}
          </Button>
        )}
      </div>
    </div>
  );
}
