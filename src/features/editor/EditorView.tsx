/**
 * „Texteditor“: the Notizblock, text files on this PC and files in the
 * person's folders on the platform, with „KI-Hilfe“ beside the text
 * (`AiPanel`). Ctrl+S saves, Ctrl+Alt+K opens the help.
 */
import {
  Button,
  Caption1,
  Menu,
  MenuItem,
  MenuList,
  MenuPopover,
  MenuTrigger,
  MessageBar,
  MessageBarActions,
  MessageBarBody,
  makeStyles,
  mergeClasses,
  Tab,
  TabList,
  ToggleButton,
  Toolbar,
  ToolbarDivider,
  tokens,
} from "@fluentui/react-components";
import {
  DismissRegular,
  EyeRegular,
  FolderOpenRegular,
  SaveRegular,
  SparkleRegular,
} from "@fluentui/react-icons";
import type { TFunction } from "i18next";
import { type KeyboardEvent, useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useClientConfig } from "@/auth/session";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { MarkdownView } from "@/components/MarkdownView";
import { documentErrorMessage } from "@/lib/errorMessage";
import { AiPanel } from "./AiPanel";
import { useWritingHelp } from "./editorApi";
import { FolderDialog, type FolderDialogMode } from "./FolderDialog";
import {
  type EditorDocument,
  isDirty,
  isReadOnly,
  SAVE_FORMATS,
  SCRATCH_ID,
  useEditorSession,
} from "./session";
import type { Selection } from "./writingHelp";

const NARROW = "@media (max-width: 900px)";
const NO_SELECTION: Selection = { from: 0, to: 0 };

const useStyles = makeStyles({
  root: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalS,
    height: "100%",
    minHeight: 0,
  },
  toolbar: { flexWrap: "wrap", padding: 0 },
  spacer: { flexGrow: 1 },
  info: { display: "flex", gap: tokens.spacingHorizontalM, color: tokens.colorNeutralForeground3 },
  // Below the text the help takes the height it needs, and the view scrolls
  // when the window has no room for both.
  rootWithPanel: { [NARROW]: { height: "auto", minHeight: "100%" } },
  body: {
    flexGrow: 1,
    minHeight: "320px",
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    gap: tokens.spacingHorizontalL,
  },
  withPanel: {
    gridTemplateColumns: "minmax(0, 1fr) minmax(300px, 380px)",
    [NARROW]: {
      gridTemplateColumns: "minmax(0, 1fr)",
      gridTemplateRows: "minmax(max(160px, 30vh), 1fr) auto",
    },
  },
  text: {
    width: "100%",
    height: "100%",
    minHeight: "320px",
    boxSizing: "border-box",
    resize: "none",
    padding: `${tokens.spacingVerticalL} ${tokens.spacingHorizontalXL}`,
    border: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusXLarge,
    backgroundColor: tokens.colorNeutralBackground1,
    color: tokens.colorNeutralForeground1,
    fontFamily: "inherit",
    fontSize: tokens.fontSizeBase400,
    lineHeight: "1.65",
    outlineStyle: "none",
    ":focus-visible": {
      outline: `${tokens.strokeWidthThick} solid ${tokens.colorStrokeFocus2}`,
      outlineOffset: "1px",
    },
  },
  textWithPanel: { [NARROW]: { minHeight: 0 } },
  preview: {
    overflowY: "auto",
    padding: `${tokens.spacingVerticalL} ${tokens.spacingHorizontalXL}`,
    border: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusXLarge,
    backgroundColor: tokens.colorNeutralBackground1,
  },
  status: {
    display: "flex",
    gap: tokens.spacingHorizontalL,
    color: tokens.colorNeutralForeground3,
  },
});

/** Words as a reader counts them. */
export function countWords(text: string): number {
  return text.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word)).length;
}

/** „KI-Hilfe“ works where the text may change and the folder does not rule it out. */
function allowsHelp(doc: EditorDocument): boolean {
  return !isReadOnly(doc) && (doc.source.kind !== "platform" || doc.source.writingHelp);
}

function sourceLine(t: TFunction, doc: EditorDocument): string {
  switch (doc.source.kind) {
    case "scratch":
      return t("editor.source.scratch");
    case "local":
      return t("editor.source.local");
    case "platform":
      return t("editor.source.platform", { folder: doc.source.folderName, path: doc.source.path });
  }
}

export function EditorView() {
  const styles = useStyles();
  const { t, i18n } = useTranslation();
  const session = useEditorSession();
  const doc = session.active;
  const config = useClientConfig();
  const editorOn = config.data?.features.editor === true;
  const writingHelp = useWritingHelp(editorOn);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [selection, setSelection] = useState<Selection>(NO_SELECTION);
  const [panelOpen, setPanelOpen] = useState(false);
  /** How often the person opened the help. */
  const [openings, setOpenings] = useState(0);
  const [preview, setPreview] = useState(false);
  const [dialog, setDialog] = useState<FolderDialogMode | null>(null);
  const [closing, setClosing] = useState<EditorDocument | null>(null);
  const [failure, setFailure] = useState<unknown>(null);

  const readOnly = isReadOnly(doc);
  const help = writingHelp.data ?? null;
  const helpAllowed = help !== null && allowsHelp(doc);
  const showPanel = panelOpen && helpAllowed && !preview;
  const formats = SAVE_FORMATS({
    markdown: t("editor.formats.markdown"),
    text: t("editor.formats.text"),
  });

  // A tab switch shows that document's caret, not the last one's.
  // biome-ignore lint/correctness/useExhaustiveDependencies: on a new document only
  useEffect(() => {
    const element = textareaRef.current;
    setSelection(
      element ? { from: element.selectionStart, to: element.selectionEnd } : NO_SELECTION,
    );
    setFailure(null);
  }, [doc.id, doc.key]);

  // Opening the help puts focus on the first task the selection allows; a
  // document that comes to front with its help open leaves focus alone.
  useEffect(() => {
    if (openings === 0) return;
    const tasks = "section:not([hidden]) > fieldset";
    bodyRef.current?.querySelector<HTMLElement>(`${tasks} button:not(:disabled)`)?.focus();
  }, [openings]);

  const readSelection = () => {
    const element = textareaRef.current;
    if (element) setSelection({ from: element.selectionStart, to: element.selectionEnd });
  };

  const attempt = async (work: () => Promise<unknown>) => {
    setFailure(null);
    try {
      await work();
    } catch (error) {
      setFailure(error);
    }
  };

  const openLocal = () => attempt(() => session.openLocal(t("editor.formats.textAndMarkdown")));
  const saveAsLocal = () =>
    attempt(() => session.saveAsLocal(doc.id, formats, t("editor.defaultName")));
  const canSave = doc.source.kind !== "scratch" && !readOnly && doc.status !== "saving";

  // The AI button and Ctrl+Alt+K alike: over the preview the panel opens
  // (or stays open); otherwise it toggles.
  const toggleHelp = () => {
    setPreview(false);
    setPanelOpen(!showPanel);
    if (!showPanel) setOpenings((count) => count + 1);
  };
  const closeHelp = useCallback(() => {
    setPanelOpen(false);
    textareaRef.current?.focus();
  }, []);

  const onKeyDown = (event: KeyboardEvent) => {
    const mod = event.ctrlKey || event.metaKey;
    if (mod && !event.altKey && event.key.toLowerCase() === "s") {
      event.preventDefault();
      if (doc.source.kind === "scratch") void saveAsLocal();
      // Like the Speichern button: nothing to save, nothing happens.
      else if (canSave && isDirty(doc)) void session.save(doc.id);
    } else if (mod && event.altKey && event.key.toLowerCase() === "k" && helpAllowed) {
      event.preventDefault();
      toggleHelp();
    }
  };

  const requestClose = (target: EditorDocument) => {
    if (isDirty(target)) setClosing(target);
    else session.close(target.id);
  };

  const words = countWords(doc.text);
  const selected = Math.abs(selection.to - selection.from);
  const number = (count: number) => count.toLocaleString(i18n.language);
  const title = (item: EditorDocument) =>
    item.id === SCRATCH_ID ? t("editor.scratch") : item.title;
  const statusText =
    doc.source.kind === "scratch"
      ? null
      : doc.status === "saving"
        ? t("editor.status.saving")
        : readOnly
          ? t("editor.status.readOnly")
          : isDirty(doc)
            ? t("editor.status.unsaved")
            : t("editor.status.saved");
  const docError = doc.status === "error" ? doc.error : null;

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the shortcuts work anywhere in the editor
    <div
      className={mergeClasses(styles.root, showPanel && styles.rootWithPanel)}
      onKeyDown={onKeyDown}
    >
      <TabList
        size="small"
        selectedValue={doc.id}
        onTabSelect={(_, data) => session.activate(String(data.value))}
        aria-label={t("editor.tabsLabel")}
      >
        {session.docs.map((item) => (
          <Tab key={item.id} value={item.id}>
            {isDirty(item) ? `${title(item)} •` : title(item)}
          </Tab>
        ))}
      </TabList>

      <Toolbar aria-label={t("editor.toolbarLabel")} className={styles.toolbar} size="small">
        <Menu>
          <MenuTrigger disableButtonEnhancement>
            <Button appearance="subtle" icon={<FolderOpenRegular />}>
              {t("editor.open")}
            </Button>
          </MenuTrigger>
          <MenuPopover>
            <MenuList>
              <MenuItem onClick={() => void openLocal()}>{t("editor.openLocal")}</MenuItem>
              <MenuItem onClick={() => setDialog("open")}>{t("editor.openPlatform")}</MenuItem>
            </MenuList>
          </MenuPopover>
        </Menu>
        <Button
          appearance="subtle"
          icon={<SaveRegular />}
          disabled={!canSave || !isDirty(doc)}
          onClick={() => void session.save(doc.id)}
          title={t("editor.saveShortcut")}
        >
          {t("editor.save")}
        </Button>
        <Menu>
          <MenuTrigger disableButtonEnhancement>
            <Button appearance="subtle">{t("editor.saveAs")}</Button>
          </MenuTrigger>
          <MenuPopover>
            <MenuList>
              <MenuItem onClick={() => void saveAsLocal()}>{t("editor.saveAsLocal")}</MenuItem>
              <MenuItem onClick={() => setDialog("save")}>{t("editor.saveAsPlatform")}</MenuItem>
            </MenuList>
          </MenuPopover>
        </Menu>
        <ToolbarDivider />
        <ToggleButton
          appearance="subtle"
          icon={<EyeRegular />}
          checked={preview}
          onClick={() => setPreview((on) => !on)}
        >
          {t("editor.preview")}
        </ToggleButton>
        {helpAllowed && (
          <ToggleButton
            appearance={showPanel ? "primary" : "subtle"}
            icon={<SparkleRegular />}
            checked={showPanel}
            onClick={toggleHelp}
            title={t("editor.ai.shortcut")}
            aria-keyshortcuts="Control+Alt+K"
          >
            {t("editor.ai.title")}
          </ToggleButton>
        )}
        <div className={styles.spacer} />
        {doc.id !== SCRATCH_ID && (
          <Button appearance="subtle" icon={<DismissRegular />} onClick={() => requestClose(doc)}>
            {t("editor.close")}
          </Button>
        )}
      </Toolbar>

      <div className={styles.info}>
        <Caption1>{sourceLine(t, doc)}</Caption1>
        {statusText !== null && <Caption1 role="status">{statusText}</Caption1>}
      </div>

      {doc.status === "conflict" && (
        <MessageBar intent="warning" role="alert">
          <MessageBarBody>{t("editor.conflict.text")}</MessageBarBody>
          <MessageBarActions>
            <Button size="small" onClick={() => void session.save(doc.id, { overwrite: true })}>
              {t("editor.conflict.overwrite")}
            </Button>
            {doc.source.kind === "platform" ? (
              <Button size="small" onClick={() => void session.reload(doc.id)}>
                {t("editor.conflict.reload")}
              </Button>
            ) : (
              <Button size="small" onClick={() => void saveAsLocal()}>
                {t("editor.conflict.saveAs")}
              </Button>
            )}
          </MessageBarActions>
        </MessageBar>
      )}
      {(docError !== null || failure !== null) && (
        <MessageBar intent="error" role="alert">
          <MessageBarBody>{documentErrorMessage(t, docError ?? failure)}</MessageBarBody>
        </MessageBar>
      )}

      <div ref={bodyRef} className={mergeClasses(styles.body, showPanel && styles.withPanel)}>
        {preview ? (
          <section className={styles.preview} aria-label={t("editor.previewLabel")}>
            <MarkdownView markdown={doc.text} />
          </section>
        ) : (
          <textarea
            ref={textareaRef}
            className={mergeClasses(styles.text, showPanel && styles.textWithPanel)}
            aria-label={t("editor.textLabel", { title: title(doc) })}
            placeholder={doc.id === SCRATCH_ID ? t("editor.scratchPlaceholder") : undefined}
            value={doc.text}
            readOnly={readOnly}
            spellCheck
            lang={i18n.language}
            onChange={(event) => {
              session.setText(doc.id, event.target.value);
              readSelection();
            }}
            onSelect={readSelection}
          />
        )}
        {help !== null &&
          session.docs
            .filter(allowsHelp)
            .map((item) => (
              <AiPanel
                key={item.id}
                writingHelp={help}
                value={item.text}
                documentKey={item.key}
                selection={item.id === doc.id ? selection : NO_SELECTION}
                visible={showPanel && item.id === doc.id}
                textareaRef={textareaRef}
                onClose={closeHelp}
              />
            ))}
      </div>

      <div className={styles.status}>
        <Caption1>
          {t("editor.stats", {
            count: words,
            words: number(words),
            chars: number(doc.text.length),
          })}
        </Caption1>
        {selected > 0 && (
          <Caption1>{t("editor.selected", { count: selected, chars: number(selected) })}</Caption1>
        )}
      </div>

      <FolderDialog
        key={dialog ?? "closed"}
        mode={dialog ?? "open"}
        open={dialog !== null}
        suggestedName={doc.id === SCRATCH_ID ? t("editor.defaultName") : doc.title}
        onClose={() => setDialog(null)}
        onOpenFile={(folder, path, signal) => session.openPlatform(folder, path, signal)}
        onSave={(folder, path) => session.saveToFolder(doc.id, folder, path)}
      />
      <ConfirmDialog
        open={closing !== null}
        title={t("editor.closeConfirm.title")}
        text={t("editor.closeConfirm.text", { title: closing ? title(closing) : "" })}
        confirmLabel={t("editor.closeConfirm.confirm")}
        onConfirm={() => {
          if (closing) session.close(closing.id);
          setClosing(null);
        }}
        onClose={() => setClosing(null)}
      />
    </div>
  );
}
