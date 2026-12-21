/**
 * Nibdive's pill (its own window, `agent-pill.html`): the task field with
 * „Machen“/„Zeigen“, Nibdive working with Stopp, a confirmation with
 * Ja/Nein, and the outcome. The window's height follows the content (it
 * reports its height with the state), so a long notice, question or
 * failure is never cut off. The task field and the outcome take the
 * keyboard focus (focus moves to the outcome's first control when it
 * appears); while Nibdive works the window is not focusable (the core's
 * `agent_pill_set_state`), so Stopp is for the mouse (and Esc twice, which
 * the core listens for) and a confirmation can also be answered with
 * Ctrl+Alt+Y / Ctrl+Alt+N. The microphone button listens for a spoken task,
 * and so does opening the pill when „Nach dem Öffnen zuhören“ is on (off by
 * default):
 * the core recognizes the speech on this PC and the words start the task.
 * While it listens a row says so with a meter; Esc or typing cancels it.
 * Everything Nibdive says is plain text; the
 * summary and the step log go through `MarkdownView`. Screen readers get
 * the phase, the newest thing Nibdive said or marked and the outcome
 * through a polite live region, a pending confirmation through an
 * assertive one.
 */
import {
  Button,
  Caption1,
  Input,
  makeStyles,
  mergeClasses,
  ProgressBar,
  Spinner,
  Subtitle2,
  Switch,
  shorthands,
  Text,
  ToggleButton,
  tokens,
} from "@fluentui/react-components";
import {
  ChatBubblesQuestionRegular,
  DismissRegular,
  MicOffRegular,
  MicRegular,
  StopRegular,
} from "@fluentui/react-icons";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { REDUCED_MOTION } from "@/app/motion";
import { queryKeys } from "@/app/queryClient";
import { useServices } from "@/app/services";
import { MarkdownView } from "@/components/MarkdownView";
import { visuallyHidden } from "@/components/visuallyHidden";
import { type AgentPillState, type AgentVoiceHeard, STORE_KEYS } from "@/platform/bridge";
import { instanceHost } from "@/platform/instanceAddress";
import { type AgentMode, useDesktopAgentTurn } from "./useDesktopAgentTurn";

/**
 * A successful outcome fades after this long, unless the pointer is on it,
 * it has the focus or it was clicked. A failed one stays until it is closed.
 */
export const FADE_AFTER_MS = 8000;
export const FADE_MS = 300;
/**
 * The pill's frame around its content: the root's and the card's vertical
 * padding (`spacingHorizontalXS`, `spacingVerticalXS`: 4 px each side) and
 * the card's border (1 px each side), plus 2 px so rounding never clips.
 */
const FRAME_PX = 20;
/** The summary read out with „Fertig.“ is cut to this many characters. */
const ANNOUNCED_SUMMARY_CHARS = 300;

/** Markdown as a screen reader should hear it: no markup characters, one line, short. */
export function plainSummary(markdown: string): string {
  const flat = markdown
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`#>~|]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return flat.length > ANNOUNCED_SUMMARY_CHARS
    ? `${flat.slice(0, ANNOUNCED_SUMMARY_CHARS - 1)}…`
    : flat;
}

/** A confirmation's label without its closing punctuation (the sentence goes on). */
const openEnded = (label: string) => label.trim().replace(/[.!?…:;]+$/u, "");

const useStyles = makeStyles({
  root: {
    boxSizing: "border-box",
    height: "100%",
    padding: tokens.spacingHorizontalXS,
    fontFamily: tokens.fontFamilyBase,
    fontSize: tokens.fontSizeBase300,
    color: tokens.colorNeutralForeground1,
    userSelect: "none",
  },
  card: {
    boxSizing: "border-box",
    height: "100%",
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalXS,
    padding: `${tokens.spacingVerticalXS} ${tokens.spacingHorizontalM}`,
    borderRadius: tokens.borderRadiusXLarge,
    backgroundColor: tokens.colorNeutralBackground1,
    boxShadow: tokens.shadow16,
    overflow: "hidden",
    ...shorthands.border(tokens.strokeWidthThin, "solid", tokens.colorNeutralStroke2),
    transitionProperty: "opacity",
    transitionDuration: `${FADE_MS}ms`,
    [REDUCED_MOTION]: { transitionDuration: "0s" },
  },
  fading: { opacity: 0 },
  row: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
    minHeight: "40px",
  },
  grow: { flexGrow: 1, minWidth: 0 },
  ellipsis: { whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" },
  muted: { color: tokens.colorNeutralForeground3 },
  icon: { color: tokens.colorBrandForeground1, fontSize: "20px", flexShrink: 0 },
  modes: {
    display: "flex",
    flexShrink: 0,
    gap: tokens.spacingHorizontalXS,
    border: "none",
    margin: 0,
    padding: 0,
  },
  option: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    paddingLeft: "28px",
    paddingBottom: tokens.spacingVerticalXS,
  },
  listening: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
    paddingBottom: tokens.spacingVerticalXS,
  },
  voiceNote: {
    color: tokens.colorNeutralForeground2,
    paddingLeft: "28px",
    paddingBottom: tokens.spacingVerticalXS,
  },
  // Measured for the window's height: its natural height, never squeezed.
  content: {
    display: "flex",
    flexDirection: "column",
    flexShrink: 0,
    gap: tokens.spacingVerticalXS,
  },
  notice: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalS,
    paddingTop: tokens.spacingVerticalXS,
    color: tokens.colorNeutralForeground2,
  },
  outcome: {
    display: "-webkit-box",
    WebkitLineClamp: 6,
    WebkitBoxOrient: "vertical",
    overflow: "hidden",
    overflowWrap: "anywhere",
    paddingTop: tokens.spacingVerticalXS,
  },
  bubble: {
    alignSelf: "flex-start",
    maxWidth: "100%",
    padding: `${tokens.spacingVerticalXS} ${tokens.spacingHorizontalM}`,
    borderRadius: tokens.borderRadiusLarge,
    backgroundColor: tokens.colorBrandBackground2,
    color: tokens.colorNeutralForeground1,
    display: "-webkit-box",
    WebkitLineClamp: 3,
    WebkitBoxOrient: "vertical",
    overflow: "hidden",
    overflowWrap: "anywhere",
    userSelect: "text",
  },
  clamp: {
    display: "-webkit-box",
    WebkitLineClamp: 3,
    WebkitBoxOrient: "vertical",
    overflow: "hidden",
    overflowWrap: "anywhere",
  },
  column: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalXXS },
  confirmButtons: { display: "flex", gap: tokens.spacingHorizontalS, justifyContent: "flex-end" },
  details: {
    flexGrow: 1,
    minHeight: 0,
    overflowY: "auto",
    overscrollBehavior: "contain",
    userSelect: "text",
    paddingRight: tokens.spacingHorizontalXS,
    borderRadius: tokens.borderRadiusMedium,
    ":focus-visible": {
      outlineWidth: tokens.strokeWidthThick,
      outlineStyle: "solid",
      outlineColor: tokens.colorStrokeFocus2,
    },
  },
  footer: { display: "flex", gap: tokens.spacingHorizontalS, justifyContent: "flex-end" },
  srOnly: visuallyHidden,
});

/** Whether the first-use notice was read; only through the pill's own two commands. */
function useNoticeSeen() {
  const { bridge } = useServices();
  const queryClient = useQueryClient();
  const queryKey = queryKeys.localStore(STORE_KEYS.desktopAgentNoticeSeen);
  const query = useQuery({
    queryKey,
    queryFn: () => bridge.agentPill.noticeSeen(),
    staleTime: Number.POSITIVE_INFINITY,
  });
  const mutation = useMutation({
    mutationFn: () => bridge.agentPill.markNoticeSeen(),
    onSuccess: () => queryClient.setQueryData(queryKey, true),
  });
  return { query, mutation };
}

export function AgentPill() {
  const styles = useStyles();
  const { t } = useTranslation();
  const { bridge, appInfo } = useServices();
  const turn = useDesktopAgentTurn();
  const noticeSeen = useNoticeSeen();
  const [task, setTask] = useState("");
  const [mode, setMode] = useState<AgentMode>("act");
  // „Ohne Rückfrage“: kept for the next task until the pill closes.
  const [bigRisksOnly, setBigRisksOnly] = useState(false);
  const [details, setDetails] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [engaged, setEngaged] = useState(false);
  const [fading, setFading] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const [contentHeight, setContentHeight] = useState<number | undefined>(undefined);
  const doneActions = useRef<HTMLDivElement>(null);
  const detailsLog = useRef<HTMLElement>(null);
  const ids = useId();
  const actHintId = `${ids}-act`;
  const showHintId = `${ids}-show`;
  const noAskHintId = `${ids}-no-ask`;
  const stopHintId = `${ids}-stop`;
  const logTitleId = `${ids}-log`;

  const { phase } = turn;
  const lastSay = turn.says.at(-1);
  const failed = turn.failure !== null;
  // Unknown while loading counts as read: no flash of the notice.
  const showNotice = noticeSeen.query.data === false;
  const pillState: AgentPillState =
    phase === "input"
      ? showNotice
        ? "notice"
        : "input"
      : phase === "working"
        ? lastSay === undefined
          ? "working"
          : "working_say"
        : phase === "confirm"
          ? "confirm"
          : details
            ? "done_details"
            : "done";

  // How tall the content is, for the window's height (not the details:
  // their log scrolls in a window of fixed size). A callback ref: the
  // content's element changes with the details.
  const sizeWatch = useRef<ResizeObserver | null>(null);
  const content = useCallback((element: HTMLDivElement | null) => {
    sizeWatch.current?.disconnect();
    sizeWatch.current = null;
    if (element === null || typeof ResizeObserver === "undefined") {
      setContentHeight(undefined);
      return;
    }
    const measure = () => setContentHeight(Math.ceil(element.scrollHeight) + FRAME_PX);
    measure();
    sizeWatch.current = new ResizeObserver(measure);
    sizeWatch.current.observe(element);
  }, []);

  // The core sizes the window and lets it take the focus; then the outcome
  // gets it (the agent has finished, so this takes nothing from the app).
  // Only a new state moves the focus; a new height only resizes.
  const focusedFor = useRef<AgentPillState | null>(null);
  useEffect(() => {
    let current = true;
    void bridge.agentPill
      .setState(pillState, pillState === "done_details" ? undefined : contentHeight)
      .then(() => {
        if (!current || focusedFor.current === pillState) return;
        focusedFor.current = pillState;
        if (pillState === "done") doneActions.current?.querySelector("button")?.focus();
        else if (pillState === "done_details") detailsLog.current?.focus();
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [bridge, pillState, contentHeight]);

  // Listening for a spoken task. `heardLevel`: the microphone is open (an
  // automatic listening that is switched off never shows the row).
  const [listening, setListening] = useState<"no" | "auto" | "asked">("no");
  const [heardLevel, setHeardLevel] = useState(false);
  const [level, setLevel] = useState(0);
  const [voiceNote, setVoiceNote] = useState<string | null>(null);
  // Which microphone listens (dictation's choice or the system default).
  const [microphone, setMicrophone] = useState<string | null>(null);
  useEffect(
    () =>
      bridge.agentPill.onVoiceLevel((value) => {
        setHeardLevel(true);
        setLevel(value);
      }),
    [bridge],
  );
  const cancelListening = useCallback(() => {
    void bridge.agentPill.cancelListening().catch(() => {});
  }, [bridge]);
  const startTask = useCallback(
    (text: string) => {
      if (showNotice) noticeSeen.mutation.mutate();
      setTask("");
      setVoiceNote(null);
      void turn.start(text, mode, bigRisksOnly);
    },
    [showNotice, noticeSeen.mutation, turn.start, mode, bigRisksOnly],
  );
  const startTaskRef = useRef(startTask);
  startTaskRef.current = startTask;
  const listen = useCallback(
    async (auto: boolean) => {
      setVoiceNote(null);
      setHeardLevel(false);
      setLevel(0);
      setListening(auto ? "auto" : "asked");
      void bridge.agentPill
        .microphone()
        .then(setMicrophone)
        .catch(() => setMicrophone(null));
      const heard: AgentVoiceHeard = await bridge.agentPill
        .listen(auto)
        .catch(() => ({ kind: "microphone" }) as const);
      setListening("no");
      setHeardLevel(false);
      if (heard.kind === "text") startTaskRef.current(heard.text);
      else if (heard.kind === "nothing") setVoiceNote(t("desktopAgent.voiceNothing"));
      else if (heard.kind === "microphone") setVoiceNote(t("desktopAgent.voiceMicrophone"));
      else if (heard.kind === "unavailable" && !auto) {
        setVoiceNote(t("desktopAgent.voiceUnavailable"));
      }
    },
    [bridge, t],
  );
  const showListening = listening === "asked" || (listening === "auto" && heardLevel);
  const microphoneLine =
    microphone === null
      ? t("desktopAgent.voiceMicrophoneDefault")
      : t("desktopAgent.voiceMicrophoneName", { name: microphone });

  const closePill = useCallback(() => {
    void bridge.agentPill.hide().catch(() => {});
    turn.endSession();
    setTask("");
    setBigRisksOnly(false);
    setDetails(false);
    setFading(false);
  }, [bridge, turn.endSession]);

  const newTask = useCallback(() => {
    turn.newTask();
    setDetails(false);
    setFading(false);
    setTimeout(() => field.current?.focus(), 0);
  }, [turn.newTask]);

  // The shortcut brings the pill up again: a finished task makes room for a new one.
  useEffect(
    () =>
      bridge.agentPill.onShown(() => {
        if (phase === "done") newTask();
        else if (phase === "input") field.current?.focus();
        // Hands-free when switched on: opened, it listens (the core reads
        // the setting, off by default, and answers `off` otherwise).
        if ((phase === "done" || phase === "input") && !showNotice && listening === "no") {
          void listen(true);
        }
      }),
    [bridge, phase, newTask, showNotice, listening, listen],
  );
  // Ctrl+Alt+Y / Ctrl+Alt+N: the pill cannot take the focus while it asks.
  useEffect(() => bridge.agentPill.onConfirmKey((yes) => turn.answer(yes)), [bridge, turn.answer]);

  // A successful outcome fades after a while, then the ink goes and the pill
  // hides. Never while it is pointed at, focused or was clicked, and never
  // after a failure: that stays until the person closes it.
  useEffect(() => {
    if (phase !== "done" || failed || details || hovered || focused || engaged) return;
    let hide: ReturnType<typeof setTimeout> | undefined;
    const fade = setTimeout(() => {
      setFading(true);
      hide = setTimeout(() => {
        void bridge.agentPill.clearInk().catch(() => {});
        closePill();
      }, FADE_MS);
    }, FADE_AFTER_MS);
    return () => {
      clearTimeout(fade);
      clearTimeout(hide);
      setFading(false);
    };
  }, [phase, failed, details, hovered, focused, engaged, bridge, closePill]);
  useEffect(() => {
    if (phase !== "done") {
      setEngaged(false);
      setHovered(false);
    }
  }, [phase]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const text = task.trim();
    if (text === "") return;
    if (listening !== "no") cancelListening();
    startTask(text);
  };

  const { summary, latest } = turn;
  const confirmText = turn.confirmLabel || t("desktopAgent.confirmFallback");
  const announcement =
    phase === "confirm"
      ? ""
      : phase === "done"
        ? (turn.failure ??
          (summary === null
            ? t("desktopAgent.done")
            : t("desktopAgent.doneWith", { text: plainSummary(summary) })))
        : phase === "input" && showListening
          ? t("desktopAgent.listeningAnnounce")
          : phase === "working"
            ? latest === null
              ? t("desktopAgent.workingAnnounce")
              : latest.kind === "say"
                ? t("desktopAgent.says", { text: latest.text })
                : t("desktopAgent.inkAnnounce", { text: latest.text })
            : "";
  const urgent =
    phase === "confirm" ? t("desktopAgent.confirmAnnounce", { label: openEnded(confirmText) }) : "";

  // The step log of a long turn (up to a few hundred lines) is built once per change.
  const logMarkdown = useMemo(
    () => turn.log.map((line, i) => `${i + 1}. ${line}`).join("\n"),
    [turn.log],
  );
  const stepLabel = t("desktopAgent.step", { count: turn.steps });
  const workingLine =
    turn.action ??
    (turn.progress === "looking" || turn.progress === "acting"
      ? t(`desktopAgent.phase.${turn.progress}`)
      : t("desktopAgent.working"));

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Esc closes the task field; the pointer and focus handlers only pause the fade.
    <div
      className={styles.root}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || phase !== "input") return;
        // Esc first ends the listening, then closes the task field.
        if (listening !== "no") cancelListening();
        else closePill();
      }}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onPointerDown={() => setEngaged(true)}
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        const next = event.relatedTarget;
        if (!(next instanceof Node && event.currentTarget.contains(next))) setFocused(false);
      }}
    >
      <div className={styles.srOnly} role="status" aria-live="polite">
        {announcement}
      </div>
      <div className={styles.srOnly} role="alert" aria-live="assertive">
        {urgent}
      </div>
      <section
        className={mergeClasses(styles.card, fading && styles.fading)}
        aria-label={t("desktopAgent.title")}
      >
        {!(phase === "done" && details) && (
          <div ref={content} className={styles.content}>
            {phase === "input" && (
              <>
                {showNotice && (
                  <div className={styles.notice}>
                    <Caption1>
                      {t("desktopAgent.notice", { host: instanceHost(appInfo.platformUrl ?? "") })}
                    </Caption1>
                    <div className={styles.footer}>
                      <Button
                        size="small"
                        appearance="primary"
                        onClick={() => noticeSeen.mutation.mutate()}
                      >
                        {t("desktopAgent.noticeRead")}
                      </Button>
                    </div>
                  </div>
                )}
                <form className={styles.row} onSubmit={submit}>
                  <ChatBubblesQuestionRegular className={styles.icon} aria-hidden />
                  <Input
                    input={{ ref: field }}
                    className={styles.grow}
                    autoFocus
                    value={task}
                    maxLength={2000}
                    placeholder={t("desktopAgent.taskPlaceholder")}
                    aria-label={t("desktopAgent.task")}
                    onChange={(_, data) => {
                      // Typing takes over from speaking.
                      if (listening !== "no") cancelListening();
                      setTask(data.value);
                    }}
                  />
                  <Button
                    size="small"
                    appearance="subtle"
                    icon={listening !== "no" ? <MicOffRegular /> : <MicRegular />}
                    aria-label={
                      listening !== "no"
                        ? t("desktopAgent.voiceStop")
                        : t("desktopAgent.voiceListen")
                    }
                    title={
                      listening !== "no"
                        ? t("desktopAgent.voiceStop")
                        : t("desktopAgent.voiceListen")
                    }
                    onClick={() => (listening !== "no" ? cancelListening() : void listen(false))}
                  />
                  <fieldset className={styles.modes}>
                    <legend className={styles.srOnly}>{t("desktopAgent.mode")}</legend>
                    <span id={actHintId} className={styles.srOnly}>
                      {t("desktopAgent.modeActHint")}
                    </span>
                    <span id={showHintId} className={styles.srOnly}>
                      {t("desktopAgent.modeShowHint")}
                    </span>
                    <ToggleButton
                      size="small"
                      shape="rounded"
                      checked={mode === "act"}
                      title={t("desktopAgent.modeActHint")}
                      aria-describedby={actHintId}
                      onClick={() => setMode("act")}
                    >
                      {t("desktopAgent.modeAct")}
                    </ToggleButton>
                    <ToggleButton
                      size="small"
                      shape="rounded"
                      checked={mode === "show"}
                      title={t("desktopAgent.modeShowHint")}
                      aria-describedby={showHintId}
                      onClick={() => setMode("show")}
                    >
                      {t("desktopAgent.modeShow")}
                    </ToggleButton>
                  </fieldset>
                  <Button
                    type="submit"
                    appearance="primary"
                    size="small"
                    disabled={task.trim() === ""}
                  >
                    {t("desktopAgent.start")}
                  </Button>
                  <Button
                    size="small"
                    appearance="subtle"
                    icon={<DismissRegular />}
                    aria-label={t("desktopAgent.closeHint")}
                    title={t("desktopAgent.closeHint")}
                    onClick={closePill}
                  />
                </form>
                {mode === "act" && (
                  // A choice of its own row, under the task (not a control in the task row).
                  <div className={styles.option}>
                    <span id={noAskHintId} className={styles.srOnly}>
                      {t("desktopAgent.noAskHint")}
                    </span>
                    <Switch
                      checked={bigRisksOnly}
                      label={t("desktopAgent.noAsk")}
                      aria-describedby={noAskHintId}
                      onChange={(_, data) => setBigRisksOnly(data.checked)}
                    />
                    <Caption1 className={styles.muted} aria-hidden>
                      {t("desktopAgent.noAskHint")}
                    </Caption1>
                  </div>
                )}
                {showListening && (
                  // Its own row: the person sees the microphone is open.
                  <div className={styles.listening}>
                    <MicRegular className={styles.icon} aria-hidden />
                    <div className={mergeClasses(styles.column, styles.grow)}>
                      <Text weight="semibold">{t("desktopAgent.listening")}</Text>
                      <ProgressBar
                        value={level}
                        max={1}
                        thickness="large"
                        aria-label={t("desktopAgent.voiceLevel")}
                      />
                      <Caption1 className={styles.muted}>{microphoneLine}</Caption1>
                    </div>
                    <Button size="small" onClick={cancelListening}>
                      {t("desktopAgent.voiceCancel")}
                    </Button>
                  </div>
                )}
                {voiceNote !== null && !showListening && (
                  <Caption1 className={styles.voiceNote}>
                    {voiceNote} {microphoneLine}
                  </Caption1>
                )}
              </>
            )}

            {phase === "working" && (
              <>
                {lastSay !== undefined && (
                  // Plain text: what Nibdive says is model output.
                  <Text className={styles.bubble}>{lastSay}</Text>
                )}
                <div className={styles.row}>
                  <Spinner size="tiny" aria-hidden />
                  <div className={mergeClasses(styles.column, styles.grow)}>
                    <Text className={styles.ellipsis} title={workingLine}>
                      {workingLine}
                    </Text>
                    {turn.steps > 0 && <Caption1 className={styles.muted}>{stepLabel}</Caption1>}
                  </div>
                  <span id={stopHintId} className={styles.srOnly}>
                    {t("desktopAgent.stopHint")}
                  </span>
                  <Button
                    appearance="primary"
                    icon={<StopRegular />}
                    aria-describedby={stopHintId}
                    onClick={turn.stop}
                  >
                    {t("desktopAgent.stop")}
                  </Button>
                </div>
              </>
            )}

            {phase === "confirm" && (
              <>
                <Subtitle2>{t("desktopAgent.confirmTitle")}</Subtitle2>
                <Text className={styles.clamp}>{confirmText}</Text>
                <div className={styles.confirmButtons}>
                  <Button onClick={() => turn.answer(false)}>{t("desktopAgent.noKey")}</Button>
                  <Button appearance="primary" onClick={() => turn.answer(true)}>
                    {t("desktopAgent.yesKey")}
                  </Button>
                </div>
              </>
            )}

            {phase === "done" && !details && (
              <>
                {/* What happened on its own row; the buttons on the next one. */}
                <div className={styles.outcome}>
                  {turn.failure !== null ? (
                    <Text>{turn.failure}</Text>
                  ) : summary !== null ? (
                    <MarkdownView markdown={summary} />
                  ) : (
                    <Text>{t("desktopAgent.doneNoSummary")}</Text>
                  )}
                </div>
                <div ref={doneActions} className={styles.footer}>
                  <Button size="small" onClick={() => setDetails(true)}>
                    {t("desktopAgent.details")}
                  </Button>
                  <Button size="small" onClick={closePill}>
                    {t("desktopAgent.close")}
                  </Button>
                  <Button size="small" appearance="primary" onClick={newTask}>
                    {t("desktopAgent.newTask")}
                  </Button>
                </div>
              </>
            )}
          </div>
        )}

        {phase === "done" && details && (
          <>
            {/* Focusable so the log of a long turn scrolls with the keyboard. */}
            <section
              ref={detailsLog}
              className={styles.details}
              aria-labelledby={logTitleId}
              // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region must be reachable by keyboard.
              tabIndex={0}
            >
              {turn.failure !== null ? (
                <Text>{turn.failure}</Text>
              ) : (
                summary !== null && <MarkdownView markdown={summary} />
              )}
              <Subtitle2 id={logTitleId}>{t("desktopAgent.detailsTitle")}</Subtitle2>
              {turn.log.length > 0 ? (
                <MarkdownView markdown={logMarkdown} />
              ) : (
                <Caption1 className={styles.muted}>{t("desktopAgent.noSteps")}</Caption1>
              )}
            </section>
            <div className={styles.footer}>
              <Button size="small" onClick={closePill}>
                {t("desktopAgent.close")}
              </Button>
              <Button size="small" appearance="primary" onClick={newTask}>
                {t("desktopAgent.newTask")}
              </Button>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
