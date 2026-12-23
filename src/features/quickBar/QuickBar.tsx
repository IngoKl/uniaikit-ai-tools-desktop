/**
 * The quick bar: find a tool by typing, run it, take the result — over
 * whatever app the person is in. Hiding the window (Esc, see `QuickBarApp`)
 * keeps a run going; it is there when the window comes back (and in Verlauf,
 * with a toast when it finishes out of sight).
 *
 * Each time it is shown it asks the core for the clipboard's text. While
 * there is some, the search offers it: the list narrows to tools that take
 * text (`Tool.accepts.text`) and the picked tool's form starts with it.
 * Nothing is sent before the person runs the tool.
 */
import {
  Button,
  Caption1,
  Input,
  makeStyles,
  mergeClasses,
  Spinner,
  Subtitle2,
  Text,
  tokens,
} from "@fluentui/react-components";
import {
  ArrowLeftRegular,
  ClipboardTextLtrRegular,
  DismissRegular,
  SearchRegular,
} from "@fluentui/react-icons";
import {
  type KeyboardEvent,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import type { Tool } from "@/api/types";
import { useClientConfig } from "@/auth/session";
import { ErrorState } from "@/components/ErrorState";
import { RunResultView } from "@/components/RunResultView";
import { rowMark } from "@/components/rowMark";
import { ToolIconChip } from "@/components/ToolIcon";
import { initialDraft } from "@/components/toolForm/model";
import { ToolForm } from "@/components/toolForm/ToolForm";
import { filterTools, useToolCatalog } from "@/features/tools/catalog";
import { runErrorMessage } from "@/lib/errorMessage";
import { maxContentBytes } from "@/lib/uploadLimits";
import type { QuickBarWindow } from "@/platform/quickBar";
import { isRunActive } from "@/runs/runState";
import { useToolRun } from "@/runs/useToolRun";

/** The list shows this many matches; typing narrows it. */
const MAX_MATCHES = 50;
/** The clipboard's preview shows this many characters. */
const PREVIEW_CHARS = 160;

/** The first characters of `text` on one line, for the preview. */
export function clipboardPreview(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > PREVIEW_CHARS ? `${line.slice(0, PREVIEW_CHARS).trimEnd()}…` : line;
}

const useStyles = makeStyles({
  root: {
    display: "flex",
    flexDirection: "column",
    height: "100vh",
    boxSizing: "border-box",
    backgroundColor: tokens.colorNeutralBackground1,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
  },
  bar: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
    padding: `${tokens.spacingVerticalS} ${tokens.spacingHorizontalM}`,
    borderBottom: `1px solid ${tokens.colorNeutralStroke2}`,
  },
  grow: { flexGrow: 1, minWidth: 0 },
  body: {
    flexGrow: 1,
    overflowY: "auto",
    padding: tokens.spacingHorizontalM,
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalM,
  },
  // Fluent draws a button's focus ring only after Tab, but the focus comes here with Enter.
  runner: {
    "& button:focus-visible": {
      outline: `${tokens.strokeWidthThick} solid ${tokens.colorStrokeFocus2}`,
    },
  },
  list: { display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: "2px" },
  option: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalM,
    padding: `${tokens.spacingVerticalS} ${tokens.spacingHorizontalS}`,
    borderRadius: tokens.borderRadiusMedium,
    cursor: "pointer",
    ":hover": { backgroundColor: tokens.colorNeutralBackground1Hover },
  },
  active: {
    ...rowMark,
    backgroundColor: tokens.colorNeutralBackground1Selected,
    ":hover": { backgroundColor: tokens.colorNeutralBackground1Selected },
  },
  optionText: { display: "flex", flexDirection: "column", minWidth: 0 },
  ellipsis: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  muted: { color: tokens.colorNeutralForeground3 },
  clip: {
    display: "flex",
    alignItems: "flex-start",
    gap: tokens.spacingHorizontalS,
    padding: `${tokens.spacingVerticalS} ${tokens.spacingHorizontalM}`,
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorNeutralBackground3,
  },
  clipIcon: { flexShrink: 0, marginTop: "2px", fontSize: tokens.fontSizeBase400 },
  clipText: { display: "flex", flexDirection: "column", gap: "2px", minWidth: 0, flexGrow: 1 },
  clipPreview: { overflowWrap: "anywhere" },
  clipDismiss: { flexShrink: 0, whiteSpace: "nowrap" },
  footer: {
    padding: `${tokens.spacingVerticalXS} ${tokens.spacingHorizontalM}`,
    borderTop: `1px solid ${tokens.colorNeutralStroke2}`,
    color: tokens.colorNeutralForeground3,
  },
});

export function QuickBar({ window }: { window: QuickBarWindow }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const [tool, setTool] = useState<Tool | null>(null);
  const [startText, setStartText] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const [clipboard, setClipboard] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const offered = clipboard !== null && clipboard !== dismissed ? clipboard : null;

  const readClipboard = useCallback(() => {
    window.clipboardText().then(
      (text) => setClipboard(text),
      () => setClipboard(null),
    );
  }, [window]);

  // Each time the shortcut brings the window up, typing goes to the search
  // and the clipboard is looked at again.
  useEffect(readClipboard, [readClipboard]);
  useEffect(
    () =>
      window.onShown(() => {
        searchRef.current?.focus();
        readClipboard();
      }),
    [window, readClipboard],
  );

  const pick = (picked: Tool) => {
    setStartText(offered !== null && picked.accepts.text ? offered : "");
    setTool(picked);
  };

  return (
    <div className={styles.root}>
      <div className={styles.bar}>
        {tool !== null && (
          <Button
            appearance="subtle"
            icon={<ArrowLeftRegular />}
            aria-label={t("quickBar.back")}
            title={t("quickBar.back")}
            onClick={() => setTool(null)}
          />
        )}
        <Subtitle2 className={styles.grow}>{tool?.name ?? t("quickBar.title")}</Subtitle2>
        <Button
          appearance="subtle"
          icon={<DismissRegular />}
          aria-label={t("quickBar.close")}
          title={t("quickBar.close")}
          onClick={() => void window.hide()}
        />
      </div>
      {tool === null ? (
        <ToolSearch
          searchRef={searchRef}
          onPick={pick}
          clipboard={offered}
          onDismissClipboard={() => setDismissed(offered)}
        />
      ) : (
        <QuickRunner key={tool.id} window={window} tool={tool} startText={startText} />
      )}
    </div>
  );
}

function ToolSearch({
  searchRef,
  onPick,
  clipboard,
  onDismissClipboard,
}: {
  searchRef: React.RefObject<HTMLInputElement | null>;
  onPick: (tool: Tool) => void;
  /** The clipboard's text on offer, or `null`. */
  clipboard: string | null;
  onDismissClipboard: () => void;
}) {
  const styles = useStyles();
  const { t } = useTranslation();
  const catalog = useToolCatalog();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const listId = useId();
  const hintId = useId();
  const clipId = useId();
  const withText = clipboard !== null;

  const matches = useMemo(
    () =>
      catalog.data
        ? filterTools(catalog.data.tools, { query, group: null, groupBy: catalog.data.groupBy })
            .filter((tool) => !withText || tool.accepts.text)
            .slice(0, MAX_MATCHES)
        : [],
    [catalog.data, query, withText],
  );
  const current = Math.min(active, Math.max(matches.length - 1, 0));
  const optionId = (index: number) => `${listId}-${index}`;

  useEffect(() => {
    document.getElementById(optionId(current))?.scrollIntoView({ block: "nearest" });
  });

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (matches.length === 0) return;
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActive((current + step + matches.length) % matches.length);
    } else if (event.key === "Enter") {
      const picked = matches[current];
      if (picked !== undefined) {
        event.preventDefault();
        onPick(picked);
      }
    }
  };

  return (
    <>
      <div className={styles.body}>
        {clipboard !== null && (
          <section className={styles.clip} aria-labelledby={`${clipId}-title`}>
            <ClipboardTextLtrRegular aria-hidden className={styles.clipIcon} />
            <div className={styles.clipText}>
              <Text id={`${clipId}-title`} weight="semibold">
                {t("quickBar.clipboardTitle")}
              </Text>
              <Text className={styles.clipPreview}>„{clipboardPreview(clipboard)}“</Text>
              <Caption1 id={`${clipId}-hint`} className={styles.muted}>
                {t("quickBar.clipboardHint")}
              </Caption1>
            </div>
            <Button
              appearance="subtle"
              size="small"
              className={styles.clipDismiss}
              icon={<DismissRegular />}
              aria-describedby={`${clipId}-title`}
              onClick={() => {
                onDismissClipboard();
                setActive(0);
                searchRef.current?.focus();
              }}
            >
              {t("quickBar.clipboardDismiss")}
            </Button>
          </section>
        )}
        <Input
          input={{ ref: searchRef }}
          // The window exists to type into this field.
          autoFocus
          contentBefore={<SearchRegular />}
          placeholder={t("quickBar.search")}
          aria-label={t("quickBar.searchLabel")}
          role="combobox"
          aria-expanded={matches.length > 0}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={matches.length > 0 ? optionId(current) : undefined}
          aria-describedby={withText ? `${clipId}-hint ${hintId}` : hintId}
          value={query}
          onChange={(_, data) => {
            setQuery(data.value);
            setActive(0);
          }}
          onKeyDown={onKeyDown}
        />
        {catalog.isPending && <Spinner label={t("app.loading")} />}
        {catalog.isError && catalog.data === undefined && (
          <ErrorState error={catalog.error} onRetry={() => void catalog.refetch()} />
        )}
        {catalog.data !== undefined && matches.length === 0 && (
          <Text role="status">{t("quickBar.empty")}</Text>
        )}
        <div id={listId} role="listbox" aria-label={t("quickBar.results")} className={styles.list}>
          {matches.map((tool, index) => (
            // Picked with the mouse here, with the keyboard from the search field.
            // biome-ignore lint/a11y/useKeyWithClickEvents: keyboard selection runs through the combobox.
            <div
              key={tool.id}
              id={optionId(index)}
              role="option"
              tabIndex={-1}
              aria-selected={index === current}
              className={mergeClasses(styles.option, index === current && styles.active)}
              onMouseMove={() => index !== current && setActive(index)}
              onClick={() => onPick(tool)}
            >
              <ToolIconChip icon={tool.icon} />
              <span className={styles.optionText}>
                <Text weight="semibold" className={styles.ellipsis}>
                  {tool.name}
                </Text>
                <Caption1 className={mergeClasses(styles.muted, styles.ellipsis)}>
                  {tool.description}
                </Caption1>
              </span>
            </div>
          ))}
        </div>
      </div>
      <Caption1 id={hintId} className={styles.footer}>
        {t("quickBar.hint")}
      </Caption1>
    </>
  );
}

function QuickRunner({
  window,
  tool,
  startText,
}: {
  window: QuickBarWindow;
  tool: Tool;
  startText: string;
}) {
  const styles = useStyles();
  const { t } = useTranslation();
  const config = useClientConfig();
  const bodyRef = useRef<HTMLDivElement>(null);
  // Typing goes into the form when the tool opens and when the window comes
  // back, unless the person was somewhere in the form or the result.
  useEffect(() => {
    const focusForm = () => {
      const body = bodyRef.current;
      if (body === null || body.contains(document.activeElement)) return;
      body.querySelector<HTMLElement>("textarea, input, select, button")?.focus();
    };
    focusForm();
    return window.onShown(focusForm);
  }, [window]);
  const [draft, setDraft] = useState(() => ({
    ...initialDraft(tool, undefined),
    text: startText,
  }));
  const run = useToolRun();

  return (
    <div ref={bodyRef} className={mergeClasses(styles.body, styles.runner)}>
      {tool.description && <Caption1 className={styles.muted}>{tool.description}</Caption1>}
      <ToolForm
        tool={tool}
        draft={draft}
        onDraftChange={setDraft}
        running={isRunActive(run.state.phase)}
        maxFileBytes={config.data?.upload.max_file_bytes}
        maxContentBytes={maxContentBytes(config.data?.upload)}
        onRun={(current) =>
          void run.start({
            toolId: tool.id,
            text: current.text,
            fields: current.values,
            files: current.files,
            source: "quick_bar",
          })
        }
        onCancel={() => void run.cancel()}
      />
      <RunResultView
        state={run.state}
        errorText={runErrorMessage(t, run.state.error)}
        fileName={tool.name}
        toolId={tool.id}
      />
    </div>
  );
}
