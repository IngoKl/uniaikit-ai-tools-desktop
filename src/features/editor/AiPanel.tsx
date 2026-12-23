/**
 * „KI-Hilfe“ beside the text. The tasks, tones and labels are the server's
 * (`getWritingHelp` → the tool's form); a request runs the tool through
 * `createRun` and the suggestion streams in. Nothing changes the text
 * without a click, and a suggestion goes in only where it was asked for
 * (`insertion`); otherwise the panel says so and only „Kopieren“ helps.
 *
 * Every open document has a panel of its own, hidden while it is not in
 * front, so a suggestion waits for the person whatever they look at first.
 */
import {
  Body1,
  Button,
  Caption1,
  Dropdown,
  Option as DropdownOption,
  Input,
  Link,
  MessageBar,
  MessageBarBody,
  makeStyles,
  mergeClasses,
  Spinner,
  Switch,
  Text,
  tokens,
} from "@fluentui/react-components";
import { DismissRegular, SparkleRegular } from "@fluentui/react-icons";
import {
  type KeyboardEvent,
  memo,
  type RefObject,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import type { WritingHelp } from "@/api/types";
import { SURFACE_GRAIN } from "@/app/atmosphere";
import { useOpenExternal } from "@/components/OpenLink";
import { StopFailed } from "@/components/RunResultView";
import { runErrorMessage } from "@/lib/errorMessage";
import { creditCount, formatCredits } from "@/lib/format";
import { interruptionText } from "@/runs/interruptionText";
import { isRunActive } from "@/runs/runState";
import { useToolRun } from "@/runs/useToolRun";
import { insertText } from "./textInsert";
import {
  type Anchor,
  excerpt,
  fitSuggestion,
  insertion,
  prepareRequest,
  type Selection,
  TASK_CONTINUE,
  targetOf,
  type WritingRequest,
  wordDiff,
  writingTasks,
} from "./writingHelp";

/** Tasks whose suggestion is best read as the changes it makes. */
const DIFF_FIRST = new Set(["korrigieren"]);

const useStyles = makeStyles({
  panel: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalM,
    minHeight: 0,
    overflowY: "auto",
    padding: tokens.spacingHorizontalL,
    borderRadius: tokens.borderRadiusXLarge,
    backgroundColor: tokens.colorNeutralBackground3,
    backgroundImage: SURFACE_GRAIN,
    // `display: flex` would beat the browser's `[hidden] { display: none }`.
    "&[hidden]": { display: "none" },
  },
  head: { display: "flex", alignItems: "center", gap: tokens.spacingHorizontalS },
  title: { flexGrow: 1, display: "flex", alignItems: "center", gap: tokens.spacingHorizontalXS },
  target: { color: tokens.colorNeutralForeground2 },
  quote: {
    margin: 0,
    paddingInlineStart: tokens.spacingHorizontalS,
    borderInlineStartWidth: tokens.strokeWidthThick,
    borderInlineStartStyle: "solid",
    borderInlineStartColor: tokens.colorBrandStroke1,
    color: tokens.colorNeutralForeground2,
    fontStyle: "italic",
    overflowWrap: "anywhere",
  },
  group: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalS,
    margin: 0,
    padding: 0,
    border: "none",
    minWidth: 0,
  },
  legend: { padding: 0, marginBottom: tokens.spacingVerticalXS },
  tasks: { display: "flex", flexWrap: "wrap", gap: tokens.spacingHorizontalS },
  row: { display: "flex", gap: tokens.spacingHorizontalS, alignItems: "center" },
  grow: { flexGrow: 1, minWidth: 0 },
  suggestion: {
    margin: 0,
    padding: tokens.spacingHorizontalM,
    minHeight: "6rem",
    maxHeight: "40vh",
    overflowY: "auto",
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
    fontFamily: "inherit",
    fontSize: tokens.fontSizeBase300,
    lineHeight: tokens.lineHeightBase400,
    borderRadius: tokens.borderRadiusLarge,
    border: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
    backgroundColor: tokens.colorNeutralBackground1,
    color: tokens.colorNeutralForeground1,
  },
  ins: {
    textDecorationLine: "none",
    backgroundColor: tokens.colorPaletteGreenBackground2,
    color: tokens.colorPaletteGreenForeground2,
  },
  del: {
    backgroundColor: tokens.colorPaletteRedBackground2,
    color: tokens.colorPaletteRedForeground2,
  },
  actions: { display: "flex", flexWrap: "wrap", gap: tokens.spacingHorizontalS },
  muted: { color: tokens.colorNeutralForeground3 },
});

export interface AiPanelProps {
  writingHelp: WritingHelp;
  /** The document's text and its load counter (`EditorDocument.key`). */
  value: string;
  documentKey: number;
  selection: Selection;
  /** The document is in front and the help open. */
  visible: boolean;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  onClose: () => void;
}

/** Memoized, so typing renders only the panel of the document in front. */
export const AiPanel = memo(function AiPanel({
  writingHelp,
  value,
  documentKey,
  selection,
  visible,
  textareaRef,
  onClose,
}: AiPanelProps) {
  const styles = useStyles();
  const { t, i18n } = useTranslation();
  const openLink = useOpenExternal();
  const run = useToolRun();
  const { state, start, cancel, reset } = run;
  const tasks = useMemo(() => writingTasks(writingHelp.tool), [writingHelp.tool]);
  const [tone, setTone] = useState(tasks.tone?.defaultTone ?? "");
  const [instruction, setInstruction] = useState("");
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  const [lastRequest, setLastRequest] = useState<WritingRequest | null>(null);
  const [showDiff, setShowDiff] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const suggestionRef = useRef<HTMLElement>(null);
  const headingId = useId();
  const busy = isRunActive(state.phase);
  const limits = {
    maxChars: writingHelp.max_selection_chars,
    contextChars: writingHelp.context_chars,
  };
  const target = targetOf(value, selection, limits.maxChars);
  const selected = Math.abs(selection.to - selection.from);

  // A text loaded anew drops the suggestion: it was asked for on the old one.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a load resets
  useEffect(() => {
    reset();
    setAnchor(null);
    setMessage(null);
  }, [documentKey]);

  const succeeded = state.phase === "succeeded" && anchor !== null && state.error === null;
  const suggestion = useMemo(() => {
    if (anchor === null) return "";
    const raw = state.result?.markdown ?? state.text;
    return succeeded ? fitSuggestion(raw, anchor) : raw;
  }, [anchor, state.result, state.text, succeeded]);

  // Hidden, it cannot take the focus from the document in front.
  useEffect(() => {
    if (succeeded) suggestionRef.current?.focus();
  }, [succeeded]);

  const ask = (request: WritingRequest) => {
    if (busy) return;
    const prepared = prepareRequest(value, selection, request, limits, documentKey);
    if (prepared === null) {
      setMessage(t("editor.ai.nothing"));
      return;
    }
    setMessage(null);
    setCopied(false);
    setAnchor(prepared.anchor);
    setLastRequest(request);
    setShowDiff(DIFF_FIRST.has(request.task));
    void start({
      toolId: writingHelp.tool.id,
      text: prepared.text,
      fields: prepared.fields,
      files: [],
      source: "editor",
    });
  };

  const again = () => {
    if (lastRequest === null || anchor === null) return;
    // Asked again on the same passage, not on whatever is selected now.
    const request = { ...lastRequest, previous: suggestion };
    const prepared = prepareRequest(
      value,
      anchor.task === TASK_CONTINUE ? { from: anchor.from, to: anchor.from } : anchor,
      request,
      limits,
      documentKey,
    );
    if (prepared === null) return;
    setMessage(null);
    setAnchor(prepared.anchor);
    setLastRequest(request);
    void start({
      toolId: writingHelp.tool.id,
      text: prepared.text,
      fields: prepared.fields,
      files: [],
      source: "editor",
    });
  };

  const apply = (mode: "replace" | "below") => {
    const element = textareaRef.current;
    if (element === null || anchor === null || suggestion === "") return;
    const edit = insertion(element.value, documentKey, anchor, suggestion, mode);
    if (edit === null) {
      setMessage(t("editor.ai.changed"));
      return;
    }
    insertText(element, edit.from, edit.to, edit.text);
    reset();
    setAnchor(null);
    setMessage(null);
  };

  const discard = () => {
    if (busy) void cancel();
    reset();
    setAnchor(null);
    setMessage(null);
    textareaRef.current?.focus();
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(suggestion);
      setCopied(true);
    } catch {
      setMessage(t("editor.ai.copyFailed"));
    }
  };

  // A finished suggestion is there when the help is opened again. Anything
  // else ends here: a run still writing stops.
  const close = () => {
    if (!succeeded) discard();
    onClose();
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const mod = event.ctrlKey || event.metaKey;
    // Escape, and Ctrl+Alt+K from inside the panel (the editor's toggle would
    // hide it with focus in it), close it and put focus back in the text.
    if (event.key === "Escape" || (mod && event.altKey && event.key.toLowerCase() === "k")) {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && succeeded) {
      event.preventDefault();
      apply("replace");
    }
  };

  const continuing = anchor?.task === TASK_CONTINUE;
  const needsSelection = busy || target !== "selection";
  const diff =
    showDiff && succeeded && !continuing ? wordDiff(anchor?.original ?? "", suggestion) : null;
  const errorText =
    state.error === null
      ? null
      : state.stillRunning
        ? t("result.stillRunning")
        : state.error.code === "duplicate_request"
          ? t("editor.ai.duplicate")
          : runErrorMessage(t, state.error);
  const toolName = writingHelp.tool.name;
  const number = (count: number) => count.toLocaleString(i18n.language);

  return (
    <section
      hidden={!visible}
      className={styles.panel}
      aria-labelledby={headingId}
      onKeyDown={onKeyDown}
    >
      <div className={styles.head}>
        <Text as="h2" id={headingId} weight="semibold" size={400} className={styles.title}>
          <SparkleRegular aria-hidden />
          {t("editor.ai.title")}
        </Text>
        <Button
          appearance="subtle"
          icon={<DismissRegular />}
          aria-label={t("editor.ai.close")}
          onClick={close}
        />
      </div>

      <Caption1 className={styles.target} role="status">
        {target === "selection"
          ? t("editor.ai.targetSelection", { count: selected, chars: number(selected) })
          : target === "tooLong"
            ? t("editor.ai.targetTooLong", { max: number(limits.maxChars) })
            : tasks.continuation
              ? t("editor.ai.targetCaret")
              : t("editor.ai.targetNone")}
      </Caption1>

      {target === "selection" && (
        <blockquote className={styles.quote}>
          <Caption1>{excerpt(value.slice(selection.from, selection.to))}</Caption1>
        </blockquote>
      )}

      <fieldset className={styles.group}>
        <legend className={styles.legend}>
          <Text size={200} weight="semibold">
            {t("editor.ai.tasksLegend")}
          </Text>
        </legend>
        <div className={styles.tasks}>
          {tasks.selection.map((task) => (
            <Button
              key={task.value}
              size="small"
              disabled={needsSelection}
              onClick={() => ask({ task: task.value })}
            >
              {task.label}
            </Button>
          ))}
          {tasks.continuation && (
            <Button
              size="small"
              appearance={target === "caret" ? "primary" : "secondary"}
              disabled={busy || target !== "caret"}
              onClick={() => ask({ task: TASK_CONTINUE })}
            >
              {tasks.continuation.label}
            </Button>
          )}
        </div>
      </fieldset>

      {tasks.tone && (
        <div className={styles.row}>
          <Dropdown
            className={styles.grow}
            size="small"
            aria-label={t("editor.ai.tone")}
            value={tasks.tone.tones.find((option) => option.value === tone)?.label ?? ""}
            selectedOptions={[tone]}
            onOptionSelect={(_, data) => setTone(data.optionValue ?? tone)}
            disabled={busy}
          >
            {tasks.tone.tones.map((option) => (
              <DropdownOption key={option.value} value={option.value}>
                {option.label}
              </DropdownOption>
            ))}
          </Dropdown>
          <Button
            size="small"
            disabled={needsSelection}
            onClick={() => tasks.tone && ask({ task: tasks.tone.task.value, tone })}
          >
            {tasks.tone.task.label}
          </Button>
        </div>
      )}

      {tasks.own && (
        <form
          className={styles.row}
          onSubmit={(event) => {
            event.preventDefault();
            const text = instruction.trim();
            if (text !== "" && tasks.own) ask({ task: tasks.own.task.value, instruction: text });
          }}
        >
          <Input
            className={styles.grow}
            size="small"
            aria-label={tasks.own.label}
            placeholder={tasks.own.placeholder}
            value={instruction}
            onChange={(_, data) => setInstruction(data.value)}
            disabled={needsSelection}
          />
          <Button size="small" type="submit" disabled={needsSelection || instruction.trim() === ""}>
            {t("editor.ai.run")}
          </Button>
        </form>
      )}

      {message !== null && (
        <MessageBar intent="warning">
          <MessageBarBody>{message}</MessageBarBody>
        </MessageBar>
      )}

      {anchor !== null && (
        <div className={styles.group}>
          {state.notices.length > 0 && (
            <MessageBar intent="warning">
              <MessageBarBody>{state.notices.join(" ")}</MessageBarBody>
            </MessageBar>
          )}
          <StopFailed state={state} />
          {errorText !== null ? (
            <MessageBar intent={state.stillRunning ? "warning" : "error"} role="alert">
              <MessageBarBody>{errorText}</MessageBarBody>
            </MessageBar>
          ) : (
            <>
              <div className={styles.row}>
                <Text size={200} weight="semibold" className={styles.grow}>
                  {t("editor.ai.suggestion")}
                </Text>
                {busy && (
                  <Spinner
                    size="extra-tiny"
                    label={interruptionText(t, state) ?? t("editor.ai.working")}
                  />
                )}
                {!continuing && succeeded && (
                  <Switch
                    checked={showDiff}
                    label={t("editor.ai.showChanges")}
                    onChange={(_, data) => setShowDiff(data.checked)}
                  />
                )}
              </div>
              <section
                ref={suggestionRef}
                // biome-ignore lint/a11y/noNoninteractiveTabindex: focus lands here when the suggestion is ready
                tabIndex={0}
                className={styles.suggestion}
                aria-label={t("editor.ai.suggestion")}
                aria-busy={busy}
              >
                {diff
                  ? diff.map((part, index) =>
                      part.op === "same" ? (
                        part.text
                      ) : part.op === "add" ? (
                        // biome-ignore lint/suspicious/noArrayIndexKey: a diff never reorders
                        <ins key={index} className={styles.ins}>
                          {part.text}
                        </ins>
                      ) : (
                        // biome-ignore lint/suspicious/noArrayIndexKey: a diff never reorders
                        <del key={index} className={styles.del}>
                          {part.text}
                        </del>
                      ),
                    )
                  : suggestion}
              </section>
              {succeeded && <Caption1 className={styles.muted}>{t("editor.ai.aiNotice")}</Caption1>}
            </>
          )}
          <div className={styles.actions}>
            {busy ? (
              <Button size="small" onClick={() => void cancel()}>
                {t("editor.ai.stop")}
              </Button>
            ) : (
              <>
                {succeeded && suggestion !== "" && (
                  <>
                    <Button
                      size="small"
                      appearance="primary"
                      onClick={() => apply("replace")}
                      title={t("editor.ai.applyShortcut")}
                    >
                      {continuing ? t("editor.ai.insert") : t("editor.ai.replace")}
                    </Button>
                    {!continuing && (
                      <Button size="small" onClick={() => apply("below")}>
                        {t("editor.ai.insertBelow")}
                      </Button>
                    )}
                  </>
                )}
                {state.error?.code !== "insufficient_credits" && (
                  <Button size="small" onClick={again}>
                    {t("editor.ai.again")}
                  </Button>
                )}
                {succeeded && suggestion !== "" && (
                  <Button size="small" onClick={() => void copy()}>
                    {copied ? t("editor.ai.copied") : t("editor.ai.copy")}
                  </Button>
                )}
                <Button size="small" appearance="subtle" onClick={discard}>
                  {t("editor.ai.discard")}
                </Button>
              </>
            )}
          </div>
          {succeeded && state.creditsCharged !== null && (
            <Caption1 className={styles.muted}>
              {t("result.credits", {
                count: creditCount(state.creditsCharged),
                credits: formatCredits(state.creditsCharged, i18n.language),
              })}
            </Caption1>
          )}
        </div>
      )}

      <Body1 className={mergeClasses(styles.muted)}>
        <Caption1>
          {t("editor.ai.whatIsSent")}{" "}
          {writingHelp.info_url ? (
            <Link
              inline
              onClick={() => {
                if (writingHelp.info_url) openLink(writingHelp.info_url);
              }}
            >
              {t("editor.ai.more", { name: toolName })}
            </Link>
          ) : null}
        </Caption1>
      </Body1>
    </section>
  );
});
