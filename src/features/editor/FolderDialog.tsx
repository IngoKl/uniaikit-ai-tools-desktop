/**
 * The person's folders on the platform (`listFolders`, `getFolder`): pick a
 * text file to open, or a folder and a name to save into. Only text files
 * open; the other entries are listed so the folder looks as on the web.
 */
import {
  Button,
  Caption1,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Field,
  Input,
  MessageBar,
  MessageBarBody,
  makeStyles,
  SearchBox,
  Spinner,
  tokens,
} from "@fluentui/react-components";
import {
  ArrowLeftRegular,
  DocumentRegular,
  DocumentTextRegular,
  FolderRegular,
} from "@fluentui/react-icons";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { PlatformFolder } from "@/api/types";
import { useDebounced } from "@/features/apps/apps";
import { documentErrorMessage, errorMessage } from "@/lib/errorMessage";
import { useFolders, useFolderTree } from "./editorApi";

const useStyles = makeStyles({
  surface: { maxWidth: "640px", width: "100%" },
  content: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalM },
  list: {
    listStyle: "none",
    margin: 0,
    padding: 0,
    maxHeight: "50vh",
    overflowY: "auto",
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalXXS,
  },
  entry: { justifyContent: "flex-start", width: "100%", textAlign: "start" },
  entryText: { display: "flex", flexDirection: "column", alignItems: "flex-start", minWidth: 0 },
  muted: { color: tokens.colorNeutralForeground3 },
  directory: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
    padding: `${tokens.spacingVerticalXS} ${tokens.spacingHorizontalM}`,
    color: tokens.colorNeutralForeground3,
  },
});

export type FolderDialogMode = "open" | "save";

export interface FolderDialogProps {
  mode: FolderDialogMode;
  open: boolean;
  /** For saving: the name to suggest. */
  suggestedName?: string;
  onClose: () => void;
  /** Opening: resolves when the file is open; a rejection is shown in the dialog. Closing it aborts. */
  onOpenFile: (folder: PlatformFolder, path: string, signal: AbortSignal) => Promise<void>;
  /** Saving: resolves when saved; a rejection is shown in the dialog. */
  onSave: (folder: PlatformFolder, path: string) => Promise<void>;
}

export function FolderDialog(props: FolderDialogProps) {
  const { t } = useTranslation();
  const styles = useStyles();
  const [folder, setFolder] = useState<PlatformFolder | null>(null);
  const [query, setQuery] = useState("");
  const [name, setName] = useState(props.suggestedName ?? "");
  const [error, setError] = useState<unknown>(null);
  const [working, setWorking] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const search = useDebounced(query, 300);
  const folders = useFolders(search, props.open);
  const tree = useFolderTree(props.open ? (folder?.id ?? null) : null);
  const saving = props.mode === "save";

  const close = () => {
    pending.current?.abort();
    setFolder(null);
    setError(null);
    props.onClose();
  };

  const act = async (work: (signal: AbortSignal) => Promise<void>) => {
    const controller = new AbortController();
    pending.current = controller;
    setWorking(true);
    setError(null);
    try {
      await work(controller.signal);
      // After „Abbrechen“ a save still goes through; its answer must not
      // close the dialog that is open by then.
      if (!controller.signal.aborted) close();
    } catch (failure) {
      setError(failure);
    } finally {
      setWorking(false);
    }
  };

  const list = folders.data?.pages.flatMap((page) => page.folders) ?? [];
  const shown = saving ? list.filter((item) => item.can_edit) : list;
  const cleanName = name.trim().replace(/^\/+/, "");
  const savePath =
    cleanName === "" || /\.[a-z0-9]+$/i.test(cleanName) ? cleanName : `${cleanName}.md`;

  return (
    <Dialog open={props.open} onOpenChange={(_, data) => (data.open ? undefined : close())}>
      <DialogSurface className={styles.surface}>
        <DialogBody>
          <DialogTitle>
            {folder === null
              ? saving
                ? t("editor.folders.saveTitle")
                : t("editor.folders.openTitle")
              : folder.name}
          </DialogTitle>
          <DialogContent className={styles.content}>
            {folder === null ? (
              <>
                <SearchBox
                  aria-label={t("editor.folders.search")}
                  placeholder={t("editor.folders.search")}
                  value={query}
                  onChange={(_, data) => setQuery(data.value)}
                />
                {folders.isPending ? (
                  <Spinner size="small" label={t("editor.folders.loading")} />
                ) : folders.data === undefined ? (
                  <MessageBar intent="error">
                    <MessageBarBody>{errorMessage(t, folders.error)}</MessageBarBody>
                  </MessageBar>
                ) : shown.length === 0 ? (
                  <Caption1 className={styles.muted}>
                    {saving ? t("editor.folders.noneWritable") : t("editor.folders.none")}
                  </Caption1>
                ) : (
                  <ul className={styles.list} aria-label={t("editor.folders.listLabel")}>
                    {shown.map((item) => (
                      <li key={item.id}>
                        <Button
                          appearance="subtle"
                          className={styles.entry}
                          icon={<FolderRegular />}
                          onClick={() => setFolder(item)}
                        >
                          <span className={styles.entryText}>
                            <span>{item.name}</span>
                            <Caption1 className={styles.muted}>
                              {item.shared
                                ? t("editor.folders.sharedBy", { name: item.owner_name })
                                : t("editor.folders.own")}
                              {item.can_edit ? "" : ` · ${t("editor.folders.readOnly")}`}
                            </Caption1>
                          </span>
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
                {folders.isFetchNextPageError && (
                  <MessageBar intent="error" role="alert">
                    <MessageBarBody>{errorMessage(t, folders.error)}</MessageBarBody>
                  </MessageBar>
                )}
                {folders.hasNextPage && (
                  <Button onClick={() => void folders.fetchNextPage()}>
                    {t("editor.folders.more")}
                  </Button>
                )}
              </>
            ) : saving ? (
              <Field label={t("editor.folders.fileName")} hint={t("editor.folders.fileNameHint")}>
                <Input value={name} onChange={(_, data) => setName(data.value)} />
              </Field>
            ) : tree.isPending ? (
              <Spinner size="small" label={t("editor.folders.loading")} />
            ) : tree.data === undefined ? (
              <MessageBar intent="error">
                <MessageBarBody>{errorMessage(t, tree.error)}</MessageBarBody>
              </MessageBar>
            ) : tree.data.entries.length === 0 ? (
              <Caption1 className={styles.muted}>{t("editor.folders.empty")}</Caption1>
            ) : (
              <ul className={styles.list} aria-label={t("editor.folders.filesLabel")}>
                {tree.data.entries.map((entry) => {
                  const depth = entry.path.split("/").length - 1;
                  const label = entry.path.split("/").pop() ?? entry.path;
                  const indent = { paddingInlineStart: `calc(${depth} * 1.25rem)` };
                  if (entry.kind === "directory") {
                    return (
                      <li key={entry.path} className={styles.directory} style={indent}>
                        <FolderRegular aria-hidden />
                        {label}
                      </li>
                    );
                  }
                  const isText = entry.kind === "text";
                  return (
                    <li key={entry.path} style={indent}>
                      <Button
                        appearance="subtle"
                        className={styles.entry}
                        icon={isText ? <DocumentTextRegular /> : <DocumentRegular />}
                        disabled={!isText || working}
                        onClick={() =>
                          void act((signal) => props.onOpenFile(folder, entry.path, signal))
                        }
                      >
                        {label}
                      </Button>
                    </li>
                  );
                })}
              </ul>
            )}
            {error !== null && (
              <MessageBar intent="error" role="alert">
                <MessageBarBody>{documentErrorMessage(t, error)}</MessageBarBody>
              </MessageBar>
            )}
          </DialogContent>
          <DialogActions>
            {folder !== null && (
              <Button icon={<ArrowLeftRegular />} onClick={() => setFolder(null)}>
                {t("editor.folders.back")}
              </Button>
            )}
            {saving && folder !== null && (
              <Button
                appearance="primary"
                disabled={savePath === "" || working}
                onClick={() => void act(() => props.onSave(folder, savePath))}
              >
                {t("editor.folders.save")}
              </Button>
            )}
            <Button onClick={close}>{t("editor.folders.cancel")}</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
