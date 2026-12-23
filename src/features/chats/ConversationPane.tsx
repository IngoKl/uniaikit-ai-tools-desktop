/**
 * The open conversation: its messages, the answer streaming now and the
 * composer. A new chat (no conversation yet) is created with its first
 * message; the pane stays mounted through that, so the answer keeps
 * streaming while the address changes to the new conversation.
 */
import {
  Body1,
  Button,
  MessageBar,
  MessageBarActions,
  MessageBarBody,
  makeStyles,
  Spinner,
  tokens,
} from "@fluentui/react-components";
import { ArrowLeftRegular, BotRegular, OpenRegular } from "@fluentui/react-icons";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type DragEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { isApiError } from "@/api/errors";
import type { ProposalCard } from "@/api/types";
import { queryKeys } from "@/app/queryClient";
import { useServices } from "@/app/services";
import { fonts } from "@/app/theme";
import { useClientConfig } from "@/auth/session";
import { AiNotice } from "@/components/AiNotice";
import { ErrorState } from "@/components/ErrorState";
import { useOpenExternal } from "@/components/OpenLink";
import { ReadyAnnouncement } from "@/components/RunResultView";
import { ToolIconChip } from "@/components/ToolIcon";
import { screenFiles } from "@/components/toolForm/dropRules";
import { useRefusals } from "@/components/toolForm/FileRefusals";
import { announcementText } from "@/features/assistants/answer";
import { errorMessage, folderGrantErrorMessage, runErrorMessage } from "@/lib/errorMessage";
import type { LocalFolderGrant } from "@/platform/bridge";
import { isRunActive } from "@/runs/runState";
import { ApprovalCard } from "./ApprovalCard";
import { Composer } from "./Composer";
import {
  type AttachmentRules,
  isBeingWritten,
  isMaterialChatbot,
  useChatbots,
  useChatTurn,
  useConversation,
  withoutTurn,
} from "./chats";
import { FolderBar } from "./FolderBar";
import { type FolderMode, KI_CHAT_ID } from "./localFolders";
import { MaterialStart } from "./MaterialStart";
import { MaterialSummary } from "./MaterialSummary";
import {
  LiveAnswerView,
  QuestionView,
  type SentAttachment,
  StoredMessageView,
} from "./MessageView";

const NARROW = "@media (max-width: 900px)";
/** Within this distance of the end, new text keeps the view at the end. */
const STICKY_PX = 80;

const useStyles = makeStyles({
  root: {
    height: "100%",
    minHeight: 0,
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalM,
  },
  header: { display: "flex", alignItems: "center", gap: tokens.spacingHorizontalM },
  back: { display: "none", [NARROW]: { display: "inline-flex" } },
  noShrink: { flexShrink: 0 },
  title: {
    flexGrow: 1,
    minWidth: 0,
    margin: 0,
    fontFamily: fonts.display,
    fontWeight: 400,
    fontSize: "1.75rem",
    lineHeight: 1.2,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    color: tokens.colorNeutralForeground1,
  },
  messages: {
    flexGrow: 1,
    minHeight: 0,
    overflowY: "auto",
    // Room for focus outlines at the edges.
    padding: `${tokens.spacingVerticalXS} ${tokens.spacingHorizontalXS}`,
  },
  list: {
    listStyle: "none",
    margin: 0,
    padding: 0,
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalXL,
    maxWidth: "820px",
  },
  item: { display: "flex", flexDirection: "column" },
  hint: { color: tokens.colorNeutralForeground3 },
});

interface Sent {
  text: string;
  attachments: SentAttachment[];
}

export function ConversationPane({
  conversationId,
  chatbotId,
  onCreated,
}: {
  conversationId: string | null;
  /** For a new chat: the chatbot it starts with. */
  chatbotId: string | null;
  onCreated: (conversationId: string) => void;
}) {
  const styles = useStyles();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { bridge } = useServices();
  const openLink = useOpenExternal();
  const config = useClientConfig();
  const turn = useChatTurn(onCreated);
  const streaming = isRunActive(turn.state.phase);
  const conversation = useConversation(conversationId ?? undefined, streaming);
  const chatbots = useChatbots();

  const [text, setText] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [sent, setSent] = useState<Sent | null>(null);
  const [dragging, setDragging] = useState(false);
  const { refusals, refuse, clear: clearRefusals } = useRefusals();
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickToEnd = useRef(true);
  // Local folders: the ones this chat uses, kept only while the pane lives.
  const queryClient = useQueryClient();
  const [activeFolders, setActiveFolders] = useState<LocalFolderGrant[]>([]);
  const [folderMode, setFolderMode] = useState<FolderMode>("ask");
  const [folderError, setFolderError] = useState<string | null>(null);
  const [grantsReset, setGrantsReset] = useState(false);
  const [decided, setDecided] = useState<ReadonlySet<string>>(new Set());
  const [deciding, setDeciding] = useState(false);
  const [decideFailed, setDecideFailed] = useState<string | null>(null);
  const [focusKey, setFocusKey] = useState(0);

  // The server took the message: the composer is free for the next one.
  useEffect(() => {
    if (turn.state.runId !== null) {
      setText("");
      setFiles([]);
      clearRefusals();
    }
  }, [turn.state.runId, clearRefusals]);

  const stored = conversation.data;
  const botId = stored?.conversation.chatbot.id ?? chatbotId;
  const bot = chatbots.data?.find((candidate) => candidate.id === botId);
  const botName = stored?.conversation.chatbot.name ?? bot?.name ?? "";
  const title = stored?.conversation.title || botName || t("chats.untitled");
  // Refused before the server took it (no credits, a turn still running …):
  // nothing was stored; the draft stays and the reason shows by the composer.
  const refused = turn.state.phase === "failed" && turn.state.runId === null;
  // The stream gave up (or the turn was stopped elsewhere) but the stored
  // answer is complete: show that one instead of the broken live copy.
  const storedAnswer = stored?.messages.find(
    (message) => turn.state.runId !== null && message.run_id === turn.state.runId,
  );
  const settledElsewhere =
    (turn.state.phase === "failed" || turn.state.phase === "canceled") &&
    storedAnswer !== undefined &&
    !isBeingWritten(storedAnswer);
  const showLive = sent !== null && turn.state.phase !== "idle" && !refused && !settledElsewhere;
  const messages = withoutTurn(stored?.messages ?? [], showLive ? turn.state.runId : null);

  const offersFolders = config.data?.features.local_folders === true && botId === KI_CHAT_ID;
  const grants = useQuery({
    queryKey: queryKeys.localFolders,
    queryFn: async () => {
      const list = await bridge.folders.list();
      // The core found its saved grants damaged: say so once.
      if (await bridge.folders.grantsWereReset().catch(() => false)) setGrantsReset(true);
      return list;
    },
    enabled: offersFolders,
  });
  const folderChoice = offersFolders ? { folders: activeFolders, mode: folderMode } : undefined;
  const labelOf = (grant: string | null | undefined) =>
    grant ? activeFolders.find((folder) => folder.grant === grant)?.label : undefined;

  const maxFiles = config.data?.upload.max_files_per_run ?? 0;
  const rules: AttachmentRules | null =
    bot !== undefined && bot.accepts_files.length > 0 && maxFiles > 0
      ? {
          extensions: bot.accepts_files,
          maxCount: maxFiles,
          maxBytes: config.data?.upload.max_file_bytes,
        }
      : null;

  // Follow new text while the person is at the end; leave them where they are otherwise.
  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (element && stickToEnd.current) element.scrollTop = element.scrollHeight;
  });

  if (conversationId !== null && conversation.isPending && !showLive) {
    return <Spinner label={t("app.loading")} />;
  }
  // Only when there is nothing to show; a failed refetch keeps the chat (notice below).
  if (conversation.isError && stored === undefined && !showLive) {
    return isApiError(conversation.error) && conversation.error.status === 404 ? (
      <MessageBar intent="warning">
        <MessageBarBody>{t("chats.notFound")}</MessageBarBody>
      </MessageBar>
    ) : (
      <ErrorState error={conversation.error} onRetry={() => void conversation.refetch()} />
    );
  }
  // A new chat needs its chatbot (name, accepted files) before anything can be written.
  if (conversationId === null && chatbots.isPending) {
    return <Spinner label={t("app.loading")} />;
  }
  if (conversationId === null && chatbots.data === undefined) {
    return <ErrorState error={chatbots.error} onRetry={() => void chatbots.refetch()} />;
  }
  if (conversationId === null && bot === undefined) {
    return (
      <MessageBar intent="warning">
        <MessageBarBody>{t("chats.botGone")}</MessageBarBody>
      </MessageBar>
    );
  }

  // A material chatbot asks for its documents before the chat exists.
  const startsFromMaterial = conversationId === null && isMaterialChatbot(bot);

  const send = () => {
    if (botId === null) return;
    stickToEnd.current = true;
    setSent({ text, attachments: files.map((file) => ({ filename: file.name })) });
    void turn.send({
      conversationId,
      chatbotId: botId,
      text,
      files,
      ...(folderChoice && { folderChoice }),
    });
  };

  const addFolder = async (writable: boolean) => {
    setFolderError(null);
    try {
      const grant = await bridge.folders.add(writable);
      if (grant === null) return;
      setActiveFolders((current) => [
        ...current.filter((folder) => folder.grant !== grant.grant),
        grant,
      ]);
      void queryClient.invalidateQueries({ queryKey: queryKeys.localFolders });
    } catch (error) {
      setFolderError(folderGrantErrorMessage(t, error));
    }
  };

  const markDecided = (id: string) => setDecided((current) => new Set(current).add(id));

  const confirm = (runId: string, proposal: ProposalCard) => {
    markDecided(proposal.id);
    stickToEnd.current = true;
    setSent({
      text: t("chats.folders.approval.confirmed", { summary: proposal.summary }),
      attachments: [],
    });
    void turn.confirm({
      runId,
      proposalId: proposal.id,
      folderChoice: folderChoice ?? { folders: [], mode: "ask" },
    });
  };

  const dismiss = async (runId: string, proposal: ProposalCard, change: boolean) => {
    setDeciding(true);
    setDecideFailed(null);
    try {
      await turn.dismiss(runId, proposal.id);
      markDecided(proposal.id);
      if (change) {
        setText((current) => current || t("chats.folders.approval.changeHint"));
        setFocusKey((key) => key + 1);
      }
    } catch {
      setDecideFailed(proposal.id);
    } finally {
      setDeciding(false);
    }
  };

  const approvalCard = (proposal: ProposalCard, runId: string | null | undefined) =>
    decided.has(proposal.id) ? null : (
      <ApprovalCard
        proposal={proposal}
        folderLabel={labelOf(proposal.grant)}
        decidable={runId != null && !streaming}
        busy={deciding || streaming}
        error={decideFailed === proposal.id}
        onConfirm={() => runId != null && confirm(runId, proposal)}
        onChange={() => runId != null && void dismiss(runId, proposal, true)}
        onDismiss={() => runId != null && void dismiss(runId, proposal, false)}
      />
    );

  // Picked or dropped: what the chatbot cannot take is refused here, by name.
  const addIncoming = (incoming: Iterable<File>) => {
    if (rules === null) return;
    const result = screenFiles(files, incoming, rules);
    refuse(result.refused);
    setFiles(result.files);
  };

  const acceptsDrop = rules !== null && !streaming;
  const dropProps = acceptsDrop
    ? {
        onDragOver: (event: DragEvent) => {
          event.preventDefault();
          setDragging(true);
        },
        onDragLeave: (event: DragEvent) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
        },
        onDrop: (event: DragEvent) => {
          event.preventDefault();
          setDragging(false);
          addIncoming(event.dataTransfer.files);
        },
      }
    : {};

  const webUrl = stored?.conversation.web_url;
  // Empty when neither is known yet; „Als Datei speichern“ then uses its default name.
  const fileName = stored?.conversation.title || botName || undefined;

  return (
    <div className={styles.root} {...dropProps}>
      <div className={styles.header}>
        <Button
          className={styles.back}
          appearance="subtle"
          icon={<ArrowLeftRegular />}
          aria-label={t("chats.back")}
          onClick={() => void navigate({ to: botId === KI_CHAT_ID ? "/ki-chat" : "/chats" })}
        />
        <ToolIconChip icon={bot?.icon} fallback={BotRegular} small />
        <h1 className={styles.title}>{title}</h1>
        {webUrl && (
          <Button
            className={styles.noShrink}
            appearance="subtle"
            icon={<OpenRegular />}
            onClick={() => openLink(webUrl)}
          >
            {t("chats.openInBrowser")}
          </Button>
        )}
      </div>
      <MaterialSummary material={stored?.conversation.material} />
      {/* The transparency line of every AI chat (Art. 50 EU-KI-Verordnung), as on the web. */}
      <AiNotice kind="chat" />
      {/* Here and not at the answer: the stored message takes the place of the live one. */}
      <ReadyAnnouncement
        phase={turn.state.phase}
        text={t("chats.announceAnswer", {
          name: botName,
          text: turn.state.phase === "succeeded" ? announcementText(turn.state.text) : "",
        })}
      />

      {startsFromMaterial && isMaterialChatbot(bot) ? (
        <MaterialStart bot={bot} onCreated={onCreated} />
      ) : (
        <>
          <div
            ref={scrollRef}
            className={styles.messages}
            onScroll={(event) => {
              const element = event.currentTarget;
              stickToEnd.current =
                element.scrollHeight - element.scrollTop - element.clientHeight < STICKY_PX;
            }}
          >
            {messages.length === 0 && !showLive ? (
              <Body1 className={styles.hint}>
                {rules === null ? t("chats.startHint") : t("chats.startHintFiles")}
              </Body1>
            ) : (
              <ol className={styles.list} aria-label={t("chats.messagesLabel")}>
                {messages.map((message) => (
                  <li key={message.id} className={styles.item}>
                    <StoredMessageView message={message} botName={botName} fileName={fileName} />
                    {message.proposal?.status === "pending" &&
                      approvalCard(message.proposal, message.run_id)}
                  </li>
                ))}
                {showLive && (
                  <>
                    <li className={styles.item}>
                      <QuestionView text={sent.text} attachments={sent.attachments} />
                    </li>
                    <li className={styles.item}>
                      <LiveAnswerView state={turn.state} botName={botName} fileName={fileName} />
                      {turn.state.pendingApproval !== null &&
                        !streaming &&
                        approvalCard(turn.state.pendingApproval, turn.state.runId)}
                    </li>
                  </>
                )}
              </ol>
            )}
          </div>

          {refused && (
            <MessageBar intent="error" role="alert">
              <MessageBarBody>{runErrorMessage(t, turn.state.error)}</MessageBarBody>
            </MessageBar>
          )}
          {conversation.isError && (stored !== undefined || showLive) && (
            <MessageBar intent="warning">
              <MessageBarBody>{errorMessage(t, conversation.error)}</MessageBarBody>
            </MessageBar>
          )}

          {offersFolders && (
            <FolderBar
              grants={grants.data ?? []}
              active={activeFolders}
              mode={folderMode}
              busy={streaming}
              onAdd={(writable) => void addFolder(writable)}
              onUse={(grant) => setActiveFolders((current) => [...current, grant])}
              onRemove={(grant) =>
                setActiveFolders((current) => current.filter((folder) => folder.grant !== grant))
              }
              onModeChange={setFolderMode}
              sampleOnly={bridge.kind === "browser" && bridge.folders.pickerAvailable === false}
            />
          )}
          {grantsReset && (
            <MessageBar intent="warning" role="status">
              <MessageBarBody>{t("chats.folders.grantsReset")}</MessageBarBody>
              <MessageBarActions>
                <Button onClick={() => setGrantsReset(false)}>
                  {t("chats.folders.grantsResetDismiss")}
                </Button>
              </MessageBarActions>
            </MessageBar>
          )}
          {folderError !== null && (
            <MessageBar intent="error" role="alert">
              <MessageBarBody>{folderError}</MessageBarBody>
            </MessageBar>
          )}

          <Composer
            focusKey={focusKey}
            botName={botName}
            text={text}
            files={files}
            onTextChange={setText}
            onFilesChange={(next) => {
              clearRefusals();
              setFiles(next);
            }}
            onAddFiles={addIncoming}
            refusals={refusals}
            rules={rules}
            busy={streaming}
            dragging={dragging}
            onSend={send}
          />
        </>
      )}
    </div>
  );
}
