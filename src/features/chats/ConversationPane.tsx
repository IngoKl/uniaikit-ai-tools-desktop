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
import { viewTitle } from "@/app/viewFocus";
import { useClientConfig } from "@/auth/session";
import { AiNotice } from "@/components/AiNotice";
import { ErrorState } from "@/components/ErrorState";
import { useOpenExternal } from "@/components/OpenLink";
import { ReadyAnnouncement } from "@/components/RunResultView";
import { ToolIconChip } from "@/components/ToolIcon";
import { screenFiles } from "@/components/toolForm/dropRules";
import { useRefusals } from "@/components/toolForm/FileRefusals";
import { visuallyHidden } from "@/components/visuallyHidden";
import { announcementText } from "@/features/assistants/answer";
import { errorMessage, folderGrantErrorMessage, runErrorMessage } from "@/lib/errorMessage";
import { maxContentBytes } from "@/lib/uploadLimits";
import { isRunActive } from "@/runs/runState";
import { ApprovalCard } from "./ApprovalCard";
import { Composer } from "./Composer";
import {
  type AttachmentRules,
  type FolderChoice,
  isBeingWritten,
  isMaterialChatbot,
  useChatbots,
  useChatTurn,
  useConversation,
  withoutTurn,
} from "./chats";
import { FolderBar } from "./FolderBar";
import { KI_CHAT_ID } from "./localFolders";
import { MaterialStart } from "./MaterialStart";
import { MaterialSummary } from "./MaterialSummary";
import {
  LiveAnswerView,
  QuestionView,
  type SentAttachment,
  StoredMessageView,
} from "./MessageView";
import { NO_FOLDERS, useChatSession, withoutFolder } from "./session";

const NARROW = "@media (max-width: 900px)";
/** Within this distance of the end, new text keeps the view at the end. */
const STICKY_PX = 80;
/** The server's code for a proposal that is not open any more (decided elsewhere, or expired). */
const ALREADY_DECIDED = "proposal_not_pending";

const useStyles = makeStyles({
  root: {
    height: "100%",
    minHeight: 0,
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalM,
  },
  header: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: tokens.spacingHorizontalM,
  },
  back: { display: "none", [NARROW]: { display: "inline-flex" } },
  noShrink: { flexShrink: 0 },
  title: {
    flex: "1 1 96px",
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
    // The hidden labels in it are placed here, so that they scroll along.
    position: "relative",
    flexGrow: 1,
    // In a short window the view scrolls instead of squeezing the messages away.
    minHeight: "88px",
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
  srOnly: visuallyHidden,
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
  // Local folders: the ones this chat uses. The session keeps them for a
  // stored chat; a new one has them here until its first message.
  const queryClient = useQueryClient();
  const session = useChatSession();
  const [newChatFolders, setNewChatFolders] = useState(NO_FOLDERS);
  const chosen =
    conversationId === null ? newChatFolders : (session.folders.get(conversationId) ?? NO_FOLDERS);
  const choose = (change: (current: FolderChoice) => FolderChoice) =>
    conversationId === null
      ? setNewChatFolders(change)
      : session.chooseFolders(conversationId, change);
  const [folderError, setFolderError] = useState<string | null>(null);
  const [grantsReset, setGrantsReset] = useState(false);
  const [decided, setDecided] = useState<ReadonlySet<string>>(new Set());
  const [deciding, setDeciding] = useState(false);
  const [decideFailed, setDecideFailed] = useState<string | null>(null);
  const [focusKey, setFocusKey] = useState(0);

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
  const liveProposal = showLive && !streaming ? turn.state.pendingApproval : null;
  // The newest change that waits for the person, for the status region: its
  // card appears without a sound while they are still in the message box.
  const waiting = [
    ...messages.map((message) =>
      message.proposal?.status === "pending" ? message.proposal : null,
    ),
    liveProposal,
  ].findLast((proposal) => proposal !== null && !decided.has(proposal.id));
  const question = waiting
    ? t("chats.folders.approval.announcement", { summary: waiting.summary })
    : "";
  // One step behind: a region that arrives with its text is not read out.
  const [announced, setAnnounced] = useState("");
  useEffect(() => setAnnounced(question), [question]);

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
  const folderChoice = offersFolders ? chosen : undefined;
  const labelOf = (grant: string | null | undefined) =>
    grant ? chosen.folders.find((folder) => folder.grant === grant)?.label : undefined;

  const upload = config.data?.upload;
  // An older platform names no limit for chats; the one for runs applies there.
  const maxFiles = upload?.max_chat_attachments ?? upload?.max_files_per_run ?? 0;
  const rules: AttachmentRules | null =
    bot !== undefined && bot.accepts_files.length > 0 && maxFiles > 0
      ? {
          extensions: bot.accepts_files,
          maxCount: maxFiles,
          maxBytes: upload?.max_file_bytes,
          maxContentBytes: maxContentBytes(upload),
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
      // The composer is free for the next message. What the person wrote or
      // attached while this one was on its way belongs to that.
      onAccepted: () => {
        setText((current) => (current === text ? "" : current));
        setFiles((current) => current.filter((file) => !files.includes(file)));
        clearRefusals();
      },
    });
  };

  const addFolder = async (writable: boolean) => {
    setFolderError(null);
    try {
      const grant = await bridge.folders.add(writable);
      if (grant === null) return;
      choose((current) => ({
        ...current,
        folders: [...current.folders.filter((folder) => folder.grant !== grant.grant), grant],
      }));
      void queryClient.invalidateQueries({ queryKey: queryKeys.localFolders });
    } catch (error) {
      setFolderError(folderGrantErrorMessage(t, error));
    }
  };

  const revokeFolder = async (grant: string) => {
    setFolderError(null);
    try {
      await bridge.folders.remove(grant);
      setNewChatFolders((current) => withoutFolder(current, grant));
      session.forgetFolder(grant);
      void queryClient.invalidateQueries({ queryKey: queryKeys.localFolders });
    } catch {
      setFolderError(t("chats.folders.revokeFailed"));
    }
  };

  // The card goes once the server has the decision. Refused (another answer
  // still running, no credits, no connection), it stays and can be pressed again.
  const markDecided = (id: string) => setDecided((current) => new Set(current).add(id));

  const confirm = async (runId: string, proposal: ProposalCard) => {
    stickToEnd.current = true;
    setSent({
      text: t("chats.folders.approval.confirmed", { summary: proposal.summary }),
      attachments: [],
    });
    const { error } = await turn.confirm({
      runId,
      proposalId: proposal.id,
      folderChoice: chosen,
      onAccepted: () => markDecided(proposal.id),
    });
    if (error?.code === ALREADY_DECIDED) markDecided(proposal.id);
  };

  const dismiss = async (runId: string, proposal: ProposalCard, change: boolean) => {
    setDeciding(true);
    setDecideFailed(null);
    try {
      await turn.dismiss(runId, proposal.id);
      markDecided(proposal.id);
      if (change) setText((current) => current || t("chats.folders.approval.changeHint"));
    } catch (error) {
      if (isApiError(error) && error.code === ALREADY_DECIDED) markDecided(proposal.id);
      else setDecideFailed(proposal.id);
    } finally {
      setDeciding(false);
    }
  };

  const approvalCard = (proposal: ProposalCard, runId: string | null | undefined) =>
    decided.has(proposal.id) ? null : (
      <ApprovalCard
        proposal={proposal}
        folderLabel={labelOf(proposal.grant)}
        decidable={runId != null}
        busy={deciding || streaming}
        error={decideFailed === proposal.id}
        onConfirm={() => runId != null && void confirm(runId, proposal)}
        onChange={() => runId != null && void dismiss(runId, proposal, true)}
        onDismiss={() => runId != null && void dismiss(runId, proposal, false)}
        onFocusLost={() => setFocusKey((key) => key + 1)}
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
        <h1 ref={viewTitle} className={styles.title}>
          {title}
        </h1>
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
                      {liveProposal !== null && approvalCard(liveProposal, turn.state.runId)}
                    </li>
                  </>
                )}
              </ol>
            )}
          </div>
          <div role="status" className={styles.srOnly}>
            {announced}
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
              active={chosen.folders}
              mode={chosen.mode}
              busy={streaming || messages.some(isBeingWritten)}
              onAdd={(writable) => void addFolder(writable)}
              onUse={(grant) =>
                choose((current) => ({ ...current, folders: [...current.folders, grant] }))
              }
              onRemove={(grant) => choose((current) => withoutFolder(current, grant))}
              onRevoke={(grant) => void revokeFolder(grant)}
              onModeChange={(mode) => choose((current) => ({ ...current, mode }))}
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
