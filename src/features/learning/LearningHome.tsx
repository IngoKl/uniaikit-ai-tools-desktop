/**
 * The Lernbegleitung's chat, as on the web's chat page: one conversation
 * per open project beside the general one (the switcher), the stored
 * transcript read from the server page by page, turns that carry `thread`,
 * a fresh `client_turn_id` and the timer, and the side panel.
 *
 * An answer's page moves act as on the web (`home.js`, `timer.js`):
 * `timer` starts or stops the core's timer, `thread_switch` moves to that
 * conversation (with `carry` the learner's message goes along and is
 * answered there), `checkin_start` sends the check-in it started, `pulse`
 * shows the opening question's answer chips. „Lerneinheit starten“ starts
 * the clock on the press and sends the session's opener; its answer does
 * not start the clock again.
 */
import {
  Body1,
  Button,
  Caption1,
  Field,
  MessageBar,
  MessageBarBody,
  makeStyles,
  mergeClasses,
  Select,
  Spinner,
  Textarea,
  tokens,
} from "@fluentui/react-components";
import { SendRegular } from "@fluentui/react-icons";
import { useQueryClient } from "@tanstack/react-query";
import { type KeyboardEvent, useCallback, useId, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { AssistantResult, LearningAssistantState, LearningMessage } from "@/api/types";
import { SURFACE_GRAIN } from "@/app/atmosphere";
import { queryKeys } from "@/app/queryClient";
import { useServices } from "@/app/services";
import { AiNotice } from "@/components/AiNotice";
import { ErrorState } from "@/components/ErrorState";
import { MarkdownView } from "@/components/MarkdownView";
import { visuallyHidden } from "@/components/visuallyHidden";
import { ActivityList } from "@/features/assistants/ActivityList";
import {
  type AssistantAnswer,
  announcementText,
  type CardActivity,
  type CardProposal,
  readActivities,
  readProposals,
} from "@/features/assistants/answer";
import { ProposalCard } from "@/features/assistants/ProposalCard";
import { QuickReplies } from "@/features/assistants/QuickReplies";
import { useRewardToasts } from "@/features/assistants/RewardToasts";
import { SuggestionCards } from "@/features/assistants/SuggestionCards";
import {
  type TurnOutcome,
  turnProgressText,
  useAssistantTurn,
} from "@/features/assistants/useAssistantTurn";
import type { StartTimer } from "@/platform/bridge";
import { LearningPanel } from "./LearningPanel";
import {
  beginLearningTurn,
  checkinStart,
  GENERAL_THREAD,
  historyMessages,
  type LearningTurnInput,
  learningRunErrorMessage,
  newTurnId,
  pulseCard,
  threadSwitch,
  useLearningHistory,
  useLearningOverview,
  useLogStudySession,
} from "./learning";
import { applyPageMoves, type SessionLogEntry, timerForTurn, useLearningTimer } from "./timer";

const NARROW = "@media (max-width: 900px)";
/** Within this distance of the end, new messages keep the view at the end. */
const STICKY_PX = 80;

const useStyles = makeStyles({
  // The chat fills the height it is given: the messages and the panel scroll
  // on their own, and the message box stays in sight. In one column the panel
  // follows below the chat.
  layout: {
    height: "100%",
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) 340px",
    gridTemplateRows: "minmax(0, 1fr)",
    columnGap: tokens.spacingHorizontalXL,
    [NARROW]: { display: "block" },
  },
  chat: {
    height: "100%",
    minWidth: 0,
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalM,
  },
  messages: {
    // The hidden labels in it are placed here, so that they scroll along.
    position: "relative",
    flexGrow: 1,
    minHeight: 0,
    overflowY: "auto",
    // The view keeps the learner's place itself; the browser would move it once more.
    overflowAnchor: "none",
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalM,
    // Room for focus outlines at the edges.
    padding: `${tokens.spacingVerticalXS} ${tokens.spacingHorizontalXS}`,
    "& > *": { flexShrink: 0 },
  },
  side: {
    minHeight: 0,
    overflowY: "auto",
    // Room for the cards' shadows.
    padding: tokens.spacingHorizontalXS,
    [NARROW]: { overflowY: "visible", padding: `${tokens.spacingVerticalXXL} 0` },
  },
  log: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalM,
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  user: {
    alignSelf: "flex-end",
    maxWidth: "80%",
    padding: `${tokens.spacingVerticalS} ${tokens.spacingHorizontalM}`,
    borderRadius: tokens.borderRadiusXLarge,
    backgroundColor: tokens.colorBrandBackground2,
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
  },
  assistant: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalS },
  who: { color: tokens.colorNeutralForeground3 },
  card: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalS,
    padding: tokens.spacingHorizontalM,
    borderRadius: tokens.borderRadiusLarge,
    border: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
    backgroundColor: tokens.colorNeutralBackground3,
    backgroundImage: SURFACE_GRAIN,
  },
  chips: { display: "flex", flexWrap: "wrap", gap: tokens.spacingHorizontalS },
  fieldset: { margin: 0, minWidth: 0 },
  legend: { float: "left", width: "100%", padding: 0, marginBottom: tokens.spacingVerticalS },
  notices: {
    margin: 0,
    paddingLeft: tokens.spacingHorizontalL,
    color: tokens.colorNeutralForeground3,
  },
  composer: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalS },
  composerRow: { display: "flex", justifyContent: "flex-end" },
  muted: { color: tokens.colorNeutralForeground3 },
  srOnly: visuallyHidden,
});

/** The cards of one answer, with the person's decisions kept across reloads of the history. */
function AnswerExtras({
  proposals,
  activities,
  answer,
  busy,
  cards,
  acts,
  onCard,
  onActivity,
  onReply,
}: {
  proposals: CardProposal[];
  activities: CardActivity[];
  /** The live answer's extras (quick replies, suggestions, notices), when this is the newest. */
  answer: AssistantAnswer | null;
  busy: boolean;
  cards: Record<string, CardProposal>;
  acts: Record<string, CardActivity>;
  onCard: (next: CardProposal) => void;
  onActivity: (next: CardActivity) => void;
  onReply: (text: string) => void;
}) {
  const styles = useStyles();
  return (
    <>
      {proposals.map((proposal) => (
        <ProposalCard
          key={proposal.id}
          proposal={cards[proposal.id] ?? proposal}
          onChange={onCard}
          disabled={busy}
          headingLevel={2}
        />
      ))}
      <ActivityList
        activities={activities.map((activity) => acts[activity.id] ?? activity)}
        onChange={onActivity}
      />
      {answer !== null && answer.notices.length > 0 && (
        <ul className={styles.notices}>
          {answer.notices.map((notice) => (
            <li key={notice}>
              <Caption1>{notice}</Caption1>
            </li>
          ))}
        </ul>
      )}
      {answer !== null && <SuggestionCards suggestions={answer.suggestions} />}
      {answer !== null && (
        <QuickReplies replies={answer.quickReplies} disabled={busy} onPick={onReply} />
      )}
    </>
  );
}

export function LearningHome({ state, title }: { state: LearningAssistantState; title: string }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const { api, bridge } = useServices();
  const queryClient = useQueryClient();
  const composerId = useId();
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const logRef = useRef<HTMLOListElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickToEnd = useRef(true);
  /** The oldest message shown and where it stood after the last render. */
  const oldest = useRef<{ element: HTMLElement; top: number } | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const [thread, setThread] = useState<string>(GENERAL_THREAD);
  const controls = useLearningTimer(bridge.timer);
  const history = useLearningHistory(thread, true);
  const overview = useLearningOverview(thread, true);
  const logSession = useLogStudySession();
  const rewards = useRewardToasts();
  const [notice, setNotice] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [pendingText, setPendingText] = useState<string | null>(null);
  /** The newest answer's extras, which the stored transcript does not keep. */
  const [latest, setLatest] = useState<{ messageId: string; answer: AssistantAnswer } | null>(null);
  const [cards, setCards] = useState<Record<string, CardProposal>>({});
  const [acts, setActs] = useState<Record<string, CardActivity>>({});
  /** The session's opener was sent from „Lerneinheit starten“; the clock already runs. */
  const awaitingOpener = useRef(false);
  /** The conversation of the turn running or just answered. */
  const liveThread = useRef<string>(GENERAL_THREAD);
  const timerRef = useRef(controls.timer);
  timerRef.current = controls.timer;

  const sendRef = useRef<(input: LearningTurnInput) => void>(() => {});
  /**
   * A button that starts a turn (a quick reply, a chip, „Gespräch beginnen“,
   * a check-in) goes away or waits while it runs: focus waits in the composer.
   */
  const focusComposer = () => composerRef.current?.focus();

  const sendMessage = useCallback((text: string, at: string) => {
    const timer = timerForTurn(timerRef.current);
    stickToEnd.current = true;
    setNotice(null);
    setPendingText(text);
    liveThread.current = at;
    sendRef.current({
      kind: "message",
      body: {
        kind: "message",
        message: text,
        client_turn_id: newTurnId(),
        thread: at,
        ...(timer !== undefined && { timer }),
      },
    });
  }, []);

  const startCheckin = useCallback((at: string, kind?: string, minutes?: number) => {
    stickToEnd.current = true;
    setNotice(null);
    setPendingText(null);
    liveThread.current = at;
    sendRef.current({
      kind: "checkin",
      body: {
        client_turn_id: newTurnId(),
        thread: at,
        ...(kind !== undefined && { kind }),
        ...(minutes !== undefined && { minutes }),
      },
    });
  }, []);

  const finished = async (
    outcome: TurnOutcome,
    input: LearningTurnInput,
    assistant: AssistantResult | undefined,
  ) => {
    const at = input.body.thread;
    const awaited =
      awaitingOpener.current && input.kind === "checkin" && input.body.kind === "session";
    awaitingOpener.current = false;
    if (outcome.kind !== "answered") {
      setAnnouncement("");
      setPendingText(null);
      // Refused before it ran: the learner's words go back into the composer.
      if (input.kind === "message" && outcome.kind === "refused") {
        setDraft((current) => (current === "" ? input.body.message : current));
      }
      if (outcome.code === "thread_closed") setThread(GENERAL_THREAD);
      setNotice(learningRunErrorMessage(t, outcome.code, outcome.message));
      return;
    }
    const messageId = typeof assistant?.message_id === "string" ? assistant.message_id : null;
    if (messageId !== null) setLatest({ messageId, answer: outcome.answer });
    rewards.show(outcome.answer.rewards);
    // The answer and its notices, for screen readers (as Nib does).
    setAnnouncement(
      [
        outcome.answer.response.trim() === ""
          ? ""
          : t("learning.chat.announceAnswer", {
              name: title,
              text: announcementText(outcome.answer.response),
            }),
        ...outcome.answer.notices,
      ]
        .filter((part) => part !== "")
        .join(" "),
    );
    // The moves stand in `page_moves` and at the top level of the answer.
    const moves: unknown = assistant?.page_moves ?? assistant;
    void queryClient.invalidateQueries({ queryKey: queryKeys.learning });
    const startsTimer =
      typeof moves === "object" &&
      moves !== null &&
      typeof (moves as { timer?: { action?: unknown } }).timer === "object" &&
      (moves as { timer: { action?: unknown } }).timer.action === "start";
    // The press started this clock; a learner who stopped it meanwhile keeps it stopped.
    if (!(awaited && startsTimer)) {
      try {
        await applyPageMoves(moves, bridge.timer);
      } catch {
        setNotice(t("learningTimer.startFailed"));
      }
    }
    const move = threadSwitch(moves);
    let next = at;
    if (move !== null && move.thread !== at) {
      next = move.thread;
      setThread(next);
      if (move.carry && input.kind === "message") {
        sendMessage(input.body.message, next);
        return;
      }
    }
    const kind = checkinStart(moves);
    if (kind !== null) {
      const where = next;
      // After the answer is shown, as on the web.
      setTimeout(() => startCheckin(where, kind), 0);
    }
  };

  const turn = useAssistantTurn(
    (input: LearningTurnInput, signal: AbortSignal) => beginLearningTurn(api, input, signal),
    (outcome, input, assistant) => {
      void finished(outcome, input, assistant);
    },
  );
  sendRef.current = (input) => {
    setAnnouncement("");
    void turn.send(input);
  };

  const messages = historyMessages(history.data);
  const storedIds = new Set(messages.map((message) => message.id));
  const answeredId = turn.state.result?.assistant?.message_id ?? null;
  const live =
    liveThread.current === thread &&
    (turn.busy ||
      (turn.state.phase === "succeeded" && answeredId !== null && !storedIds.has(answeredId)));
  const liveAnswer =
    live && !turn.busy && latest !== null && latest.messageId === answeredId ? latest.answer : null;
  const progress = turnProgressText(t, turn.state, title);
  const newest = messages.at(-1);
  const pulse =
    !live && newest !== undefined && newest.role === "assistant"
      ? pulseCard(newest.page_moves)
      : null;
  const disabled = turn.busy || !state.active;

  // A conversation opens on its newest message, with the message box in sight
  // also where the window is too short for the whole chat.
  const opened = history.isSuccess ? thread : null;
  useLayoutEffect(() => {
    if (opened === null) return;
    stickToEnd.current = true;
    formRef.current?.scrollIntoView({ block: "nearest" });
  }, [opened]);

  // New messages keep the view at the end while the learner is there. Older
  // ones go in above: what they were reading stays where it is.
  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (element === null) return;
    const moved = oldest.current?.element.isConnected
      ? oldest.current.element.offsetTop - oldest.current.top
      : 0;
    if (stickToEnd.current) element.scrollTop = element.scrollHeight;
    else if (moved !== 0) element.scrollTop += moved;
    const first = logRef.current?.firstElementChild;
    oldest.current = first instanceof HTMLElement ? { element: first, top: first.offsetTop } : null;
  });

  const onCard = (next: CardProposal) => {
    setCards((current) => ({ ...current, [next.id]: next }));
    if (next.state === "applied" || next.state === "undone") {
      void queryClient.invalidateQueries({ queryKey: ["learning", "overview"] });
    }
  };
  const onActivity = (next: CardActivity) =>
    setActs((current) => ({ ...current, [next.id]: next }));

  const submit = () => {
    const text = draft.trim();
    if (text === "" || disabled) return;
    setDraft("");
    sendMessage(text, thread);
    focusComposer();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      submit();
    }
  };

  const switchThread = (slug: string) => {
    setThread(slug);
    setNotice(null);
  };

  /** „Lerneinheit starten“ on the card: the clock runs, the session's opener follows. */
  const onTimerStarted = (request: StartTimer) => {
    if (turn.busy || !state.active) return;
    awaitingOpener.current = true;
    startCheckin(thread, "session", request.minutes);
  };
  /** „Geplante Lerneinheit starten“ („Jetzt dran“); waits while a turn runs. */
  const startPlanned = async (request: StartTimer) => {
    if (turn.busy || !state.active) return;
    focusComposer();
    try {
      await controls.start(request);
    } catch {
      setNotice(t("learningTimer.startFailed"));
      return;
    }
    onTimerStarted(request);
  };
  const onLog = async (entry: SessionLogEntry) => {
    await logSession.mutateAsync(entry);
  };

  const renderMessage = (message: LearningMessage) => {
    if (message.role === "user") {
      return (
        <li key={message.id} className={styles.user}>
          <span className={styles.srOnly}>{t("learning.chat.you")}: </span>
          {message.content}
        </li>
      );
    }
    const extras = latest !== null && latest.messageId === message.id ? latest.answer : null;
    return (
      <li key={message.id} className={styles.assistant}>
        <Caption1 className={styles.who}>{title}</Caption1>
        <MarkdownView markdown={message.content} />
        <AnswerExtras
          proposals={readProposals(message.proposals)}
          activities={readActivities(message.activities)}
          answer={message === newest ? extras : null}
          busy={turn.busy}
          cards={cards}
          acts={acts}
          onCard={onCard}
          onActivity={onActivity}
          onReply={(text) => {
            sendMessage(text, thread);
            focusComposer();
          }}
        />
      </li>
    );
  };

  const threadLabelId = `${composerId}-thread`;
  const due = overview.data?.checkins.due === true && thread === GENERAL_THREAD && !live;
  const empty = history.isSuccess && messages.length === 0 && !live;
  const wrapUp = controls.timer?.state === "done";
  // The view's one accent goes to the first of these that shows.
  const accent = wrapUp ? "wrapUp" : due ? "checkin" : empty ? "begin" : "now";

  return (
    <div className={styles.layout}>
      {rewards.toaster}
      <section className={styles.chat} aria-label={t("learning.chat.label", { name: title })}>
        {state.threads.length > 0 && (
          <Field label={t("learning.chat.thread")} id={threadLabelId}>
            <Select value={thread} onChange={(_, data) => switchThread(data.value)}>
              <option value={GENERAL_THREAD}>{t("learning.chat.general")}</option>
              {state.threads.map((item) => (
                <option key={item.slug} value={item.slug}>
                  {item.paused
                    ? t("learning.chat.threadPaused", { title: item.title })
                    : item.title}
                </option>
              ))}
            </Select>
          </Field>
        )}

        <div
          ref={scrollRef}
          className={styles.messages}
          onScroll={(event) => {
            const element = event.currentTarget;
            stickToEnd.current =
              element.scrollHeight - element.scrollTop - element.clientHeight < STICKY_PX;
          }}
        >
          {history.isPending && <Spinner size="small" label={t("learning.chat.loading")} />}
          {history.isError && (
            <ErrorState error={history.error} onRetry={() => void history.refetch()} />
          )}
          {history.hasNextPage && (
            <Button
              appearance="subtle"
              disabledFocusable={history.isFetchingNextPage}
              onClick={async () => {
                const result = await history.fetchNextPage();
                // The button goes once everything is read: focus moves to the messages.
                if (!result.hasNextPage) logRef.current?.focus({ preventScroll: true });
              }}
            >
              {t("learning.chat.older")}
            </Button>
          )}

          {empty && (
            <div className={styles.card}>
              <Body1>{t("learning.chat.empty", { name: title })}</Body1>
              <div>
                <Button
                  appearance={accent === "begin" ? "primary" : "secondary"}
                  disabledFocusable={disabled}
                  onClick={() => {
                    focusComposer();
                    setNotice(null);
                    setPendingText(null);
                    liveThread.current = thread;
                    sendRef.current({
                      kind: "welcome",
                      body: { kind: "welcome", client_turn_id: newTurnId(), thread },
                    });
                  }}
                >
                  {t("learning.chat.begin")}
                </Button>
              </div>
            </div>
          )}

          <ol
            ref={logRef}
            tabIndex={-1}
            className={styles.log}
            aria-label={t("learning.chat.messages")}
          >
            {messages.map(renderMessage)}
            {live && pendingText !== null && (
              <li className={styles.user}>
                <span className={styles.srOnly}>{t("learning.chat.you")}: </span>
                {pendingText}
              </li>
            )}
            {live && !turn.busy && turn.state.result !== null && (
              <li className={styles.assistant}>
                <Caption1 className={styles.who}>{title}</Caption1>
                <MarkdownView markdown={turn.state.text} />
                {liveAnswer !== null && (
                  <AnswerExtras
                    proposals={liveAnswer.proposals}
                    activities={liveAnswer.activities}
                    answer={liveAnswer}
                    busy={turn.busy}
                    cards={cards}
                    acts={acts}
                    onCard={onCard}
                    onActivity={onActivity}
                    onReply={(text) => {
                      sendMessage(text, thread);
                      focusComposer();
                    }}
                  />
                )}
              </li>
            )}
          </ol>

          {pulse !== null && (
            <fieldset className={mergeClasses(styles.card, styles.fieldset)}>
              <legend className={styles.legend}>
                <Body1>{pulse.question}</Body1>
              </legend>
              <div className={styles.chips}>
                {pulse.words.map((word) => (
                  <Button
                    key={word.key}
                    shape="circular"
                    disabledFocusable={disabled}
                    onClick={() => {
                      sendMessage(word.says, thread);
                      focusComposer();
                    }}
                  >
                    {word.word}
                  </Button>
                ))}
              </div>
            </fieldset>
          )}

          {due && (
            <div className={styles.card}>
              <Body1>
                {overview.data?.checkins.dormant
                  ? t("learning.checkins.welcomeBack", { name: title })
                  : t("learning.checkins.due")}
              </Body1>
              <div>
                <Button
                  appearance={accent === "checkin" ? "primary" : "secondary"}
                  disabledFocusable={disabled}
                  onClick={() => {
                    startCheckin(thread);
                    focusComposer();
                  }}
                >
                  {t("learning.checkins.startDue")}
                </Button>
              </div>
            </div>
          )}
        </div>

        <div role="status" className={mergeClasses(progress === null && styles.srOnly)}>
          {progress !== null ? (
            <Caption1 className={styles.muted}>{progress}</Caption1>
          ) : (
            announcement
          )}
        </div>
        {notice !== null && (
          <MessageBar intent="error" role="alert">
            <MessageBarBody>{notice}</MessageBarBody>
          </MessageBar>
        )}

        <AiNotice kind="chat" />

        <form
          ref={formRef}
          className={styles.composer}
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <Field label={t("learning.chat.message", { name: title })}>
            <Textarea
              textarea={{ ref: composerRef }}
              id={composerId}
              value={draft}
              resize="vertical"
              disabled={!state.active}
              onChange={(_, data) => setDraft(data.value)}
              onKeyDown={onKeyDown}
            />
          </Field>
          <div className={styles.composerRow}>
            <Button
              type="submit"
              appearance="primary"
              icon={<SendRegular />}
              disabledFocusable={disabled || draft.trim() === ""}
            >
              {t("learning.chat.send")}
            </Button>
          </div>
        </form>
      </section>

      <div className={styles.side}>
        <LearningPanel
          state={state}
          overview={overview}
          thread={thread}
          controls={controls}
          busy={disabled}
          nowHasAccent={accent === "now" && controls.timer === null}
          onCheckin={(kind) => {
            startCheckin(thread, kind);
            focusComposer();
          }}
          onStartPlanned={(request) => void startPlanned(request)}
          onTimerStarted={onTimerStarted}
          onLog={onLog}
          onOpenThread={switchThread}
        />
      </div>
    </div>
  );
}
