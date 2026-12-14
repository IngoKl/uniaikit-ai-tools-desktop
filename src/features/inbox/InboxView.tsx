import {
  Body1,
  Body1Strong,
  Button,
  Caption1,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  MessageBar,
  MessageBarBody,
  makeStyles,
  mergeClasses,
  Spinner,
  Subtitle1,
  shorthands,
  Text,
  ToggleButton,
  tokens,
} from "@fluentui/react-components";
import {
  ArrowLeftRegular,
  CheckmarkCircleRegular,
  DeleteRegular,
  GlobeRegular,
  MailUnreadRegular,
  OpenRegular,
} from "@fluentui/react-icons";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { InboxKind, InboxMessage } from "@/api/types";
import { useServices } from "@/app/services";
import { useClientConfig } from "@/auth/session";
import { ErrorState } from "@/components/ErrorState";
import { MarkdownView } from "@/components/MarkdownView";
import { PageHeader } from "@/components/PageHeader";
import { visuallyHidden } from "@/components/visuallyHidden";
import { useToolCatalog } from "@/features/tools/catalog";
import { formatShortDate } from "@/lib/dates";
import { errorMessage } from "@/lib/errorMessage";
import {
  type InboxFilter,
  targetRoute,
  useDeleteMessage,
  useInboxList,
  useInboxMessage,
  useMarkAllRead,
  useSetRead,
} from "./inbox";

const useStyles = makeStyles({
  root: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalL },
  filters: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
  },
  list: {
    listStyleType: "none",
    margin: 0,
    padding: 0,
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalXS,
  },
  row: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
    paddingRight: tokens.spacingHorizontalS,
  },
  open: {
    flexGrow: 1,
    minWidth: 0,
    justifyContent: "flex-start",
    textAlign: "start",
    paddingTop: tokens.spacingVerticalS,
    paddingBottom: tokens.spacingVerticalS,
  },
  listRow: {
    ...shorthands.borderBottom(tokens.strokeWidthThin, "solid", tokens.colorNeutralStroke2),
  },
  rowInner: { display: "flex", alignItems: "center", gap: tokens.spacingHorizontalS, minWidth: 0 },
  filterSet: { border: "none", margin: 0, padding: 0, minWidth: 0 },
  legend: visuallyHidden,
  rowText: { display: "flex", flexDirection: "column", minWidth: 0, gap: "2px" },
  subject: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  readSubject: { fontWeight: tokens.fontWeightRegular },
  dot: {
    flexShrink: 0,
    width: "8px",
    height: "8px",
    borderRadius: tokens.borderRadiusCircular,
    backgroundColor: tokens.colorBrandBackground,
  },
  noDot: { backgroundColor: "transparent" },
  muted: { color: tokens.colorNeutralForeground3 },
  date: { flexShrink: 0, color: tokens.colorNeutralForeground3 },
  detail: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalM },
  back: { alignSelf: "flex-start" },
  actions: { display: "flex", flexWrap: "wrap", gap: tokens.spacingHorizontalS },
  more: { alignSelf: "center" },
});

/** Nachrichten: the person's inbox, as on the web (contract 1.2.0, tag `inbox`). */
export function InboxView({ messageId }: { messageId?: string | undefined }) {
  const { t } = useTranslation();
  const config = useClientConfig();
  if (config.isSuccess && config.data.features.inbox !== true) {
    return (
      <MessageBar intent="info">
        <MessageBarBody>
          {t("inbox.disabled", { platform: config.data.platform_name })}
        </MessageBarBody>
      </MessageBar>
    );
  }
  return messageId === undefined ? <InboxList /> : <MessageDetail id={messageId} />;
}

function InboxList() {
  const styles = useStyles();
  const { t } = useTranslation();
  const [filter, setFilter] = useState<InboxFilter>({ kind: null, unread: false });
  const list = useInboxList(filter);
  const markAll = useMarkAllRead();
  const [deleting, setDeleting] = useState<InboxMessage | null>(null);
  const first = list.data?.pages[0];
  const messages = list.data?.pages.flatMap((page) => page.messages) ?? [];
  const unreadCount = first?.unread_count ?? 0;
  const kinds = first?.kinds ?? [];

  return (
    <div className={styles.root}>
      <PageHeader
        title={t("inbox.title")}
        lead={t("inbox.lead")}
        actions={
          <Button
            icon={<CheckmarkCircleRegular />}
            disabled={unreadCount === 0 || markAll.isPending}
            onClick={() => markAll.mutate()}
          >
            {t("inbox.markAllRead")}
          </Button>
        }
      />
      {first && (
        <Caption1 role="status" className={styles.muted}>
          {unreadCount === 0
            ? t("inbox.noneUnread")
            : t("inbox.unreadCount", { count: unreadCount })}
        </Caption1>
      )}
      {markAll.isError && <Text role="alert">{errorMessage(t, markAll.error)}</Text>}
      <KindFilter kinds={kinds} filter={filter} onChange={setFilter} />
      {list.isPending ? (
        <Spinner label={t("app.loading")} />
      ) : list.isError ? (
        <ErrorState error={list.error} onRetry={() => void list.refetch()} />
      ) : messages.length === 0 ? (
        <Body1>
          {filter.kind === null && !filter.unread
            ? t("inbox.empty")
            : filter.unread
              ? t("inbox.emptyUnread")
              : t("inbox.emptyFilter")}
        </Body1>
      ) : (
        <>
          <ul className={styles.list} aria-label={t("inbox.listLabel")}>
            {messages.map((message) => (
              <MessageRow key={message.id} message={message} onDelete={setDeleting} />
            ))}
          </ul>
          {list.hasNextPage && (
            <Button
              className={styles.more}
              disabled={list.isFetchingNextPage}
              onClick={() => void list.fetchNextPage()}
            >
              {list.isFetchingNextPage ? t("app.loading") : t("inbox.more")}
            </Button>
          )}
        </>
      )}
      <DeleteDialog message={deleting} onClose={() => setDeleting(null)} />
    </div>
  );
}

function KindFilter({
  kinds,
  filter,
  onChange,
}: {
  kinds: InboxKind[];
  filter: InboxFilter;
  onChange: (filter: InboxFilter) => void;
}) {
  const styles = useStyles();
  const { t } = useTranslation();
  return (
    <fieldset className={styles.filterSet}>
      <legend className={styles.legend}>{t("inbox.filterLabel")}</legend>
      <div className={styles.filters}>
        <ToggleButton
          shape="circular"
          size="small"
          checked={filter.kind === null}
          onClick={() => onChange({ ...filter, kind: null })}
        >
          {t("inbox.allKinds")}
        </ToggleButton>
        {kinds.map((kind) => (
          <ToggleButton
            key={kind.id}
            shape="circular"
            size="small"
            checked={filter.kind === kind.id}
            onClick={() => onChange({ ...filter, kind: kind.id })}
          >
            {t("inbox.kindChip", { label: kind.label, count: kind.count })}
          </ToggleButton>
        ))}
        <ToggleButton
          shape="circular"
          size="small"
          icon={<MailUnreadRegular />}
          checked={filter.unread}
          onClick={() => onChange({ ...filter, unread: !filter.unread })}
        >
          {t("inbox.unreadOnly")}
        </ToggleButton>
      </div>
    </fieldset>
  );
}

function MessageRow({
  message,
  onDelete,
}: {
  message: InboxMessage;
  onDelete: (message: InboxMessage) => void;
}) {
  const styles = useStyles();
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const date = formatShortDate(message.created_at, i18n.language);
  return (
    <li className={mergeClasses(styles.row, styles.listRow)}>
      <Button
        appearance="transparent"
        className={styles.open}
        onClick={() => void navigate({ to: "/inbox", search: { m: message.id } })}
        aria-label={t(message.is_read ? "inbox.openRead" : "inbox.openUnread", {
          subject: message.subject,
          sender: message.sender.name,
          date,
        })}
      >
        <span className={styles.rowInner}>
          <span className={mergeClasses(styles.dot, message.is_read && styles.noDot)} />
          <span className={styles.rowText}>
            <Body1Strong
              className={mergeClasses(styles.subject, message.is_read && styles.readSubject)}
            >
              {message.subject}
            </Body1Strong>
            <Caption1 className={styles.muted}>{message.sender.name}</Caption1>
          </span>
        </span>
      </Button>
      <Caption1 className={styles.date}>{date}</Caption1>
      <Button
        appearance="subtle"
        icon={<DeleteRegular />}
        aria-label={t("inbox.deleteOne", { subject: message.subject })}
        onClick={() => onDelete(message)}
      />
    </li>
  );
}

function MessageDetail({ id }: { id: string }) {
  const styles = useStyles();
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const router = useRouter();
  const { bridge } = useServices();
  const config = useClientConfig();
  const query = useInboxMessage(id);
  const setRead = useSetRead();
  const [deleting, setDeleting] = useState<InboxMessage | null>(null);
  const [openError, setOpenError] = useState<unknown>(null);
  const message = query.data?.message;
  const wantsTools = message?.target?.type === "tool";
  const catalog = useToolCatalog();
  const toolIds = useMemo(
    () => (catalog.data ? new Set(catalog.data.tools.map((tool) => tool.id)) : null),
    [catalog.data],
  );

  // Opening marks it read (the GET changes nothing); once per message.
  const marked = useRef<string | null>(null);
  const { mutate: markRead } = setRead;
  useEffect(() => {
    if (message && !message.is_read && marked.current !== message.id) {
      marked.current = message.id;
      markRead({ id: message.id, isRead: true });
    }
  }, [message, markRead]);

  const back = () => void navigate({ to: "/inbox" });

  if (query.isPending) return <Spinner label={t("app.loading")} />;
  if (query.isError) {
    return (
      <div className={styles.detail}>
        <Button className={styles.back} icon={<ArrowLeftRegular />} onClick={back}>
          {t("inbox.back")}
        </Button>
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      </div>
    );
  }
  const shown = query.data.message;
  const route = targetRoute(shown.target, { features: config.data?.features, toolIds });
  const waitingForTools = wantsTools && catalog.isPending;
  const canOpen = route !== null || shown.link_url !== null;

  const open = async () => {
    setOpenError(null);
    if (route !== null) {
      router.history.push(route);
      return;
    }
    if (shown.link_url === null) return;
    try {
      await bridge.openExternal(shown.link_url);
    } catch (error) {
      setOpenError(error);
    }
  };

  return (
    <div className={styles.detail}>
      <Button className={styles.back} icon={<ArrowLeftRegular />} onClick={back}>
        {t("inbox.back")}
      </Button>
      <article className={styles.detail} aria-labelledby="inbox-subject">
        <Subtitle1 as="h2" id="inbox-subject">
          {shown.subject}
        </Subtitle1>
        <Caption1 className={styles.muted}>
          {t("inbox.from", {
            sender: shown.sender.name,
            date: formatShortDate(shown.created_at, i18n.language),
          })}
        </Caption1>
        <MarkdownView markdown={shown.body} />
        <div className={styles.actions}>
          {canOpen && (
            <Button
              appearance="primary"
              icon={<OpenRegular />}
              disabled={waitingForTools}
              onClick={() => void open()}
            >
              {t("inbox.open")}
            </Button>
          )}
          <Button
            icon={<MailUnreadRegular />}
            disabled={!shown.is_read || setRead.isPending}
            onClick={() => setRead.mutate({ id: shown.id, isRead: false }, { onSuccess: back })}
          >
            {t("inbox.markUnread")}
          </Button>
          <Button
            icon={<GlobeRegular />}
            onClick={() => void bridge.openExternal(shown.web_url).catch(setOpenError)}
          >
            {t("inbox.openWeb")}
          </Button>
          <Button icon={<DeleteRegular />} onClick={() => setDeleting(shown)}>
            {t("inbox.delete")}
          </Button>
        </div>
        {setRead.isError && <Text role="alert">{errorMessage(t, setRead.error)}</Text>}
        {openError !== null && <Text role="alert">{t("inbox.openFailed")}</Text>}
      </article>
      <DeleteDialog message={deleting} onClose={() => setDeleting(null)} onDeleted={back} />
    </div>
  );
}

function DeleteDialog({
  message,
  onClose,
  onDeleted,
}: {
  message: InboxMessage | null;
  onClose: () => void;
  onDeleted?: () => void;
}) {
  const { t } = useTranslation();
  const remove = useDeleteMessage();
  const close = () => {
    remove.reset();
    onClose();
  };
  return (
    <Dialog
      open={message !== null}
      modalType="alert"
      onOpenChange={(_, data) => (data.open ? undefined : close())}
    >
      <DialogSurface>
        <DialogBody>
          <DialogTitle>{t("inbox.deleteTitle")}</DialogTitle>
          <DialogContent>
            {t("inbox.deleteConfirm", { subject: message?.subject ?? "" })}
            {remove.isError && <Text role="alert">{errorMessage(t, remove.error)}</Text>}
          </DialogContent>
          <DialogActions>
            <Button onClick={close}>{t("inbox.cancel")}</Button>
            <Button
              appearance="primary"
              disabled={remove.isPending}
              onClick={() => {
                if (message === null) return;
                remove.mutate(message.id, {
                  onSuccess: () => {
                    close();
                    onDeleted?.();
                  },
                });
              }}
            >
              {t("inbox.delete")}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
