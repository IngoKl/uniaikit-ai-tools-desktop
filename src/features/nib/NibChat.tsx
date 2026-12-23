/**
 * Nib's chat: the transcript the app keeps, a welcome on first open, turns
 * as runs, and the cards an answer carries (proposals, activities, tool
 * suggestions, quick replies, notices, rewards). Modeled on the web's
 * assistant surface (`utilities/static/utilities/assistants/index.js`). The
 * transcript and the running turn outlive the view (`session.tsx`).
 */
import {
  Body1,
  Button,
  Caption1,
  MessageBar,
  MessageBarBody,
  makeStyles,
  Spinner,
  tokens,
} from "@fluentui/react-components";
import {
  ArrowClockwiseRegular,
  ArrowResetRegular,
  CursorClickRegular,
  EditRegular,
  SettingsRegular,
} from "@fluentui/react-icons";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { NibProfile } from "@/api/types";
import { useServices } from "@/app/services";
import { useClientConfig } from "@/auth/session";
import { AiNotice } from "@/components/AiNotice";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { ErrorState } from "@/components/ErrorState";
import { MarkdownView } from "@/components/MarkdownView";
import { PageHeader } from "@/components/PageHeader";
import { visuallyHidden } from "@/components/visuallyHidden";
import { ActivityList } from "@/features/assistants/ActivityList";
import {
  announcementText,
  type CardActivity,
  type CardProposal,
} from "@/features/assistants/answer";
import { ProposalCard } from "@/features/assistants/ProposalCard";
import { QuickReplies } from "@/features/assistants/QuickReplies";
import { useRewardToasts } from "@/features/assistants/RewardToasts";
import { SuggestionCards } from "@/features/assistants/SuggestionCards";
import { turnProgressText } from "@/features/assistants/useAssistantTurn";
import { Composer } from "@/features/chats/Composer";
import { QuestionView } from "@/features/chats/MessageView";
import { type NibTurnEnd, useNibSession } from "./session";
import { lastQuickReplies, type NibAnswer, type NibMessage, type NibQuestion } from "./transcript";

/** Within this distance of the end, new text keeps the view at the end. */
const STICKY_PX = 80;

const useStyles = makeStyles({
  root: {
    flexGrow: 1,
    minHeight: 0,
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalM,
  },
  messages: {
    flexGrow: 1,
    // In a short window the view scrolls instead of squeezing the messages away.
    minHeight: "88px",
    overflowY: "auto",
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
  item: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalS },
  answer: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalS, minWidth: 0 },
  who: { color: tokens.colorNeutralForeground3 },
  unsent: {
    alignSelf: "flex-end",
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: tokens.spacingHorizontalS,
    color: tokens.colorPaletteRedForeground1,
  },
  hint: { color: tokens.colorNeutralForeground3 },
  actions: { display: "flex", flexWrap: "wrap", gap: tokens.spacingHorizontalS },
  live: visuallyHidden,
});

function AnswerView({
  message,
  name,
  busy,
  onProposal,
  onActivity,
}: {
  message: NibAnswer;
  name: string;
  busy: boolean;
  onProposal: (next: CardProposal) => void;
  onActivity: (next: CardActivity) => void;
}) {
  const styles = useStyles();
  const { t } = useTranslation();
  return (
    <article className={styles.answer} aria-label={t("nib.answerFrom", { name })}>
      <Caption1 className={styles.who} aria-hidden>
        {name}
      </Caption1>
      {message.content.trim() !== "" && <MarkdownView markdown={message.content} />}
      <ActivityList activities={message.activities} onChange={onActivity} />
      {message.proposals.map((proposal) => (
        <ProposalCard
          key={proposal.id}
          proposal={proposal}
          onChange={onProposal}
          disabled={busy}
          headingLevel={2}
        />
      ))}
      <SuggestionCards suggestions={message.suggestions} />
    </article>
  );
}

export function NibChat({
  profile,
  onOpenSettings,
}: {
  profile: NibProfile;
  onOpenSettings: () => void;
}) {
  const styles = useStyles();
  const { t } = useTranslation();
  const name = profile.display_name || "Nib";
  const { transcript, state, busy, notices, refusal, welcome, ask, openChat } = useNibSession();
  const { messages, update } = transcript;
  const rewards = useRewardToasts();
  const { bridge } = useServices();
  const config = useClientConfig();
  // Nibdive, the screen agent, starts from here too (as with its shortcut).
  const nibdiveOffered = config.data?.features.computer_use === true;
  const [text, setText] = useState("");
  const [announcement, setAnnouncement] = useState("");
  const [focusKey, setFocusKey] = useState(0);
  // A turn already on its way when an empty chat opens is the greeting.
  const welcomed = useRef(busy);
  const scrollRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const startOverId = useId();
  const stickToEnd = useRef(true);

  /**
   * Moves focus to the composer, unless the person has moved on: a welcome
   * that arrives while they are elsewhere (the navigation, another window)
   * leaves focus where it is.
   */
  const focusComposer = useCallback((onlyIfOurs: boolean) => {
    const active = document.activeElement;
    const ours =
      active === null || active === document.body || rootRef.current?.contains(active) === true;
    if (!onlyIfOurs || ours) setFocusKey((key) => key + 1);
  }, []);

  const onTurnEnd = ({ answer, rewards: earned, unsent }: NibTurnEnd) => {
    rewards.show(earned);
    if (unsent !== null) setAnnouncement(t("nib.notSent", { reason: unsent }));
    else if (answer === null) setAnnouncement("");
    else {
      setAnnouncement(t("nib.announceAnswer", { name, text: announcementText(answer.content) }));
    }
    focusComposer(true);
  };
  const onTurnEndRef = useRef(onTurnEnd);
  onTurnEndRef.current = onTurnEnd;
  useEffect(() => openChat((end) => onTurnEndRef.current(end)), [openChat]);

  const begin = useCallback(() => {
    setAnnouncement("");
    stickToEnd.current = true;
  }, []);

  // The greeting on first open, and after „Neu beginnen“.
  useEffect(() => {
    if (messages === null || messages.length > 0 || busy || welcomed.current) return;
    welcomed.current = true;
    begin();
    welcome();
  }, [messages, busy, welcome, begin]);

  const send = (content: string) => {
    const message = content.trim();
    if (message === "" || busy || messages === null) return;
    begin();
    ask(message);
    setText("");
    // The button that sent it (a quick reply, „Erneut senden“) goes away
    // while the turn runs: focus waits in the composer.
    setFocusKey((key) => key + 1);
  };

  const withdraw = (question: NibQuestion) =>
    update((current) => current.filter((message) => message.id !== question.id));

  const changeAnswer = (id: string, change: (answer: NibAnswer) => NibAnswer) =>
    update((current) =>
      current.map((message) =>
        message.id === id && message.role === "assistant" ? change(message) : message,
      ),
    );

  const [confirmingStartOver, setConfirmingStartOver] = useState(false);

  const startOver = () => {
    if (busy) return;
    welcomed.current = false;
    setText("");
    begin();
    update(() => []);
  };

  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (element && stickToEnd.current) element.scrollTop = element.scrollHeight;
  });

  const header = (
    <PageHeader
      title={name}
      lead={t("nib.lead")}
      actions={
        <div className={styles.actions}>
          {nibdiveOffered && (
            <Button
              appearance="primary"
              icon={<CursorClickRegular />}
              title={t("nib.startNibdiveHint")}
              onClick={() => void bridge.agentPill.open().catch(() => {})}
            >
              {t("nib.startNibdive")}
            </Button>
          )}
          <Button
            id={startOverId}
            icon={<ArrowResetRegular />}
            disabledFocusable={busy || messages === null || messages.length === 0}
            onClick={() => setConfirmingStartOver(true)}
          >
            {t("nib.startOver")}
          </Button>
          <Button icon={<SettingsRegular />} onClick={onOpenSettings}>
            {t("nib.settingsLink")}
          </Button>
        </div>
      }
    />
  );

  if (messages === null) {
    return (
      <div className={styles.root}>
        {header}
        {transcript.loadFailed ? (
          // What is stored is unknown: no welcome, nothing written, until it is read.
          <ErrorState error={transcript.loadError} onRetry={transcript.retry} />
        ) : (
          <Spinner label={t("app.loading")} />
        )}
      </div>
    );
  }

  const progress = turnProgressText(t, state, name);
  const replies = busy ? [] : lastQuickReplies(messages);

  const item = (message: NibMessage) => {
    if (message.role === "user") {
      return (
        <li key={message.id} className={styles.item}>
          <QuestionView text={message.content} attachments={[]} />
          {message.unsent && (
            <div className={styles.unsent}>
              <Caption1>{t("nib.notSent", { reason: message.unsent.reason })}</Caption1>
              <Button
                size="small"
                icon={<ArrowClockwiseRegular />}
                disabledFocusable={busy}
                onClick={() => {
                  withdraw(message);
                  send(message.content);
                }}
              >
                {t("nib.retry")}
              </Button>
              <Button
                size="small"
                icon={<EditRegular />}
                disabledFocusable={busy}
                onClick={() => {
                  withdraw(message);
                  setText(message.content);
                  setFocusKey((key) => key + 1);
                }}
              >
                {t("nib.edit")}
              </Button>
            </div>
          )}
        </li>
      );
    }
    return (
      <li key={message.id} className={styles.item}>
        <AnswerView
          message={message}
          name={name}
          busy={busy}
          onProposal={(next) =>
            changeAnswer(message.id, (answer) => ({
              ...answer,
              proposals: answer.proposals.map((p) => (p.id === next.id ? next : p)),
            }))
          }
          onActivity={(next) =>
            changeAnswer(message.id, (answer) => ({
              ...answer,
              activities: answer.activities.map((a) => (a.id === next.id ? next : a)),
            }))
          }
        />
      </li>
    );
  };

  return (
    <div ref={rootRef} className={styles.root}>
      {header}
      {rewards.toaster}
      <div
        ref={scrollRef}
        className={styles.messages}
        onScroll={(event) => {
          const element = event.currentTarget;
          stickToEnd.current =
            element.scrollHeight - element.scrollTop - element.clientHeight < STICKY_PX;
        }}
      >
        {messages.length === 0 && !busy ? (
          <Body1 className={styles.hint}>{t("nib.startHint")}</Body1>
        ) : (
          <ol className={styles.list} aria-label={t("nib.messagesLabel")}>
            {messages.map(item)}
            {busy && (
              <li className={styles.item}>
                <article
                  className={styles.answer}
                  aria-label={t("nib.answerFrom", { name })}
                  aria-busy
                >
                  <Caption1 className={styles.who} aria-hidden>
                    {name}
                  </Caption1>
                  {progress !== null && (
                    <Spinner size="tiny" labelPosition="after" label={progress} />
                  )}
                </article>
              </li>
            )}
          </ol>
        )}
      </div>

      {/* What the turn is doing, then the answer itself, for screen readers. */}
      <div className={styles.live} role="status" aria-live="polite">
        {busy ? progress : announcement}
      </div>

      {notices.map((notice) => (
        <MessageBar key={notice} intent="warning">
          <MessageBarBody>{notice}</MessageBarBody>
        </MessageBar>
      ))}
      {refusal !== null && (
        <MessageBar intent="error" role="alert">
          <MessageBarBody>{refusal}</MessageBarBody>
        </MessageBar>
      )}
      {transcript.saveFailed && (
        <MessageBar intent="warning">
          <MessageBarBody>{t("nib.saveFailed")}</MessageBarBody>
        </MessageBar>
      )}

      <AiNotice kind="chat" />
      <QuickReplies replies={replies} disabled={busy} onPick={send} />
      <Composer
        focusKey={focusKey}
        botName={name}
        text={text}
        files={[]}
        onTextChange={setText}
        onFilesChange={() => {}}
        rules={null}
        busy={busy}
        dragging={false}
        onSend={() => send(text)}
      />
      <ConfirmDialog
        open={confirmingStartOver}
        title={t("nib.startOverTitle")}
        text={t("nib.startOverText")}
        confirmLabel={t("nib.startOver")}
        returnFocusTo={() => document.getElementById(startOverId)}
        onConfirm={startOver}
        onClose={() => setConfirmingStartOver(false)}
      />
    </div>
  );
}
