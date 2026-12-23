/**
 * The editor's open documents, kept while the person moves between views:
 * the Notizblock (in memory only), files on this PC (through the core,
 * docs/architecture.md#text-editor) and files in the person's folders on the platform. One
 * provider in the shell holds them; closing the window hides it to the
 * tray, so nothing is lost until the app quits.
 *
 * A save names the state it read (`stamp` on the PC, `updated_at` on the
 * platform), so a file somebody else changed in the meantime is never
 * overwritten silently: the document goes to `conflict` and the person
 * decides.
 *
 * A slow answer never undoes typing. It comes back with the document as it
 * was when it was asked for (`asked`), and the reducer applies only what
 * still holds: `asked.text` is what is saved now, `text` stays as it is.
 */
import { useQueryClient } from "@tanstack/react-query";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useMemo,
  useReducer,
  useRef,
} from "react";
import { isApiError } from "@/api/errors";
import type { PlatformFolder } from "@/api/types";
import { queryKeys } from "@/app/queryClient";
import { useServices } from "@/app/services";
import { type BridgeError, isBridgeError, type SaveFormat } from "@/platform/bridge";
import { readFolderFile, writeFolderFile } from "./editorApi";

export type DocumentSource =
  | { kind: "scratch" }
  | { kind: "local"; handle: string; stamp: string }
  | {
      kind: "platform";
      folderId: string;
      folderName: string;
      path: string;
      updatedAt: string | null;
      canEdit: boolean;
      writingHelp: boolean;
      webUrl: string;
    };

export type SaveStatus = "idle" | "saving" | "conflict" | "error";

export interface EditorDocument {
  /** Names the tab. It stays when the document is saved as another file. */
  id: string;
  /** Raised whenever the text is replaced from outside (a load); a suggestion asked for before does not fit then. */
  key: number;
  title: string;
  source: DocumentSource;
  text: string;
  /** The text as last loaded or saved; the Notizblock has none. */
  savedText: string;
  status: SaveStatus;
  /** What went wrong with the last load or save (an `ApiError` or a `BridgeError`). */
  error: unknown;
}

export const SCRATCH_ID = "scratch";

export function isDirty(doc: EditorDocument): boolean {
  return doc.source.kind !== "scratch" && doc.text !== doc.savedText;
}

export function isReadOnly(doc: EditorDocument): boolean {
  return doc.source.kind === "platform" && !doc.source.canEdit;
}

/** Errors that leave the document as it is and only need a message. */
export function conflictOf(error: unknown): boolean {
  if (isBridgeError(error)) return error.code === "file_changed";
  return isApiError(error) && error.code === "file_changed";
}

interface State {
  docs: EditorDocument[];
  activeId: string;
  nextKey: number;
}

type Action =
  | { type: "add"; doc: Omit<EditorDocument, "id" | "key"> }
  | { type: "activate"; id: string }
  | { type: "text"; id: string; text: string }
  | { type: "saving"; id: string }
  | { type: "saved"; asked: EditorDocument; source: DocumentSource }
  | { type: "savedAs"; asked: EditorDocument; title: string; source: DocumentSource }
  | { type: "failed"; asked: EditorDocument; error: unknown }
  | { type: "reload"; asked: EditorDocument; text: string; source: DocumentSource }
  | { type: "close"; id: string };

const scratch: EditorDocument = {
  id: SCRATCH_ID,
  key: 0,
  title: "",
  source: { kind: "scratch" },
  text: "",
  savedText: "",
  status: "idle",
  error: null,
};

const initialState: State = { docs: [scratch], activeId: SCRATCH_ID, nextKey: 1 };

function sameFile(a: DocumentSource, b: DocumentSource): boolean {
  if (a.kind === "local") return b.kind === "local" && a.handle === b.handle;
  return (
    a.kind === "platform" && b.kind === "platform" && a.folderId === b.folderId && a.path === b.path
  );
}

function reducer(state: State, action: Action): State {
  const update = (id: string, change: (doc: EditorDocument) => EditorDocument) => ({
    ...state,
    docs: state.docs.map((doc) => (doc.id === id ? change(doc) : doc)),
  });
  /** For an answer about `asked`: dropped when the document was loaded anew since. */
  const answer = (asked: EditorDocument, change: (doc: EditorDocument) => EditorDocument) =>
    update(asked.id, (doc) => (doc.key === asked.key ? change(doc) : doc));
  /** For an answer about its file: dropped, too, when the document holds another one by now. */
  const fileAnswer = (asked: EditorDocument, change: (doc: EditorDocument) => EditorDocument) =>
    answer(asked, (doc) => (sameFile(doc.source, asked.source) ? change(doc) : doc));
  switch (action.type) {
    case "add": {
      // One file has one tab. Changes in it stay, with the state they were
      // made on, so a save still notices what was written since; without
      // changes the tab shows what was just read.
      const open = state.docs.find((doc) => sameFile(doc.source, action.doc.source));
      if (open !== undefined && isDirty(open)) return { ...state, activeId: open.id };
      const id = open?.id ?? `doc-${state.nextKey}`;
      const key = open?.text === action.doc.text ? open.key : state.nextKey;
      const doc = { ...action.doc, id, key };
      return {
        docs: open ? update(id, () => doc).docs : [...state.docs, doc],
        activeId: id,
        nextKey: state.nextKey + 1,
      };
    }
    case "activate":
      return state.docs.some((doc) => doc.id === action.id)
        ? { ...state, activeId: action.id }
        : state;
    case "text":
      return update(action.id, (doc) => ({ ...doc, text: action.text }));
    case "saving":
      return update(action.id, (doc) => ({ ...doc, status: "saving", error: null }));
    case "saved":
      return fileAnswer(action.asked, (doc) => ({
        ...doc,
        source: action.source,
        savedText: action.asked.text,
        status: "idle",
        error: null,
      }));
    case "savedAs": {
      const { asked, title, source } = action;
      const saved = { title, source, savedText: asked.text, status: "idle", error: null } as const;
      if (asked.id !== SCRATCH_ID) return answer(asked, (doc) => ({ ...doc, ...saved }));
      // The Notizblock stays: the text opens as the new file and the pad is
      // cleared. Typed in since, it keeps its text and stays in front.
      const id = `doc-${state.nextKey}`;
      const untouched = state.docs.some((doc) => doc.id === SCRATCH_ID && doc.text === asked.text);
      const docs = untouched
        ? update(SCRATCH_ID, (doc) => ({ ...doc, text: "" })).docs
        : state.docs;
      return {
        docs: [...docs, { ...asked, ...saved, id, key: state.nextKey }],
        activeId: untouched && state.activeId === SCRATCH_ID ? id : state.activeId,
        nextKey: state.nextKey + 1,
      };
    }
    case "failed":
      return fileAnswer(action.asked, (doc) => ({
        ...doc,
        status: conflictOf(action.error) ? "conflict" : "error",
        error: action.error,
      }));
    case "reload":
      return {
        ...fileAnswer(action.asked, (doc) =>
          // What was typed since the click was never given up.
          doc.text === action.asked.text
            ? {
                ...doc,
                key: state.nextKey,
                text: action.text,
                savedText: action.text,
                source: action.source,
                status: "idle",
                error: null,
              }
            : doc,
        ),
        nextKey: state.nextKey + 1,
      };
    case "close": {
      if (action.id === SCRATCH_ID) return state;
      const index = state.docs.findIndex((doc) => doc.id === action.id);
      const docs = state.docs.filter((doc) => doc.id !== action.id);
      const activeId =
        state.activeId === action.id
          ? (docs[Math.max(0, index - 1)]?.id ?? SCRATCH_ID)
          : state.activeId;
      return { ...state, docs, activeId };
    }
  }
}

export const SAVE_FORMATS = (labels: { markdown: string; text: string }): SaveFormat[] => [
  { extension: "md", label: labels.markdown },
  { extension: "txt", label: labels.text },
];

export interface EditorSession {
  docs: EditorDocument[];
  active: EditorDocument;
  activate(id: string): void;
  setText(id: string, text: string): void;
  /** Shows the open dialog; resolves `false` when canceled. Throws the core's error. */
  openLocal(filterLabel: string): Promise<boolean>;
  /** Opens a file of a platform folder (or shows it when already open). Throws the API error. */
  openPlatform(folder: PlatformFolder, path: string, signal: AbortSignal): Promise<void>;
  /** Saves back where the document came from; `overwrite` skips the change check. */
  save(id: string, options?: { overwrite?: boolean }): Promise<void>;
  /**
   * Saves as a new file on this PC; resolves `false` when canceled. Throws
   * the core's error, `already_open` for a file in another tab.
   */
  saveAsLocal(id: string, formats: readonly SaveFormat[], fallbackName: string): Promise<boolean>;
  /**
   * Saves as a new file in a platform folder. Throws `file_exists` when the
   * name is taken, `already_open` for a file in another tab.
   */
  saveToFolder(id: string, folder: PlatformFolder, path: string): Promise<void>;
  /** Reads the file again, dropping the changes (platform files). */
  reload(id: string): Promise<void>;
  close(id: string): void;
}

const EditorSessionContext = createContext<EditorSession | null>(null);

function fileNameOf(path: string): string {
  return path.split("/").pop() || path;
}

export function EditorSessionProvider({ children }: { children: ReactNode }) {
  const { api, bridge } = useServices();
  const queryClient = useQueryClient();
  const [state, dispatch] = useReducer(reducer, initialState);
  const stateRef = useRef(state);
  stateRef.current = state;
  const docOf = useCallback((id: string) => stateRef.current.docs.find((doc) => doc.id === id), []);
  const folderDocOf = useCallback(
    (folderId: string, path: string) =>
      stateRef.current.docs.find(
        ({ source }) =>
          source.kind === "platform" && source.folderId === folderId && source.path === path,
      ),
    [],
  );

  const save = useCallback(
    async (id: string, options: { overwrite?: boolean } = {}) => {
      const asked = docOf(id);
      if (asked === undefined || asked.source.kind === "scratch" || isReadOnly(asked)) return;
      const { source, text } = asked;
      dispatch({ type: "saving", id });
      try {
        if (source.kind === "local") {
          const expected = options.overwrite ? null : source.stamp;
          const { stamp } = await bridge.documents.save(source.handle, text, expected);
          dispatch({ type: "saved", asked, source: { ...source, stamp } });
        } else {
          const saved = await writeFolderFile(api, source.folderId, source.path, text, {
            expectedUpdatedAt: options.overwrite ? null : source.updatedAt,
          });
          dispatch({
            type: "saved",
            asked,
            source: { ...source, updatedAt: saved.updated_at ?? null },
          });
          void queryClient.invalidateQueries({ queryKey: queryKeys.folders });
        }
      } catch (error) {
        dispatch({ type: "failed", asked, error });
      }
    },
    [api, bridge, queryClient, docOf],
  );

  const session = useMemo<EditorSession>(() => {
    const active = state.docs.find((doc) => doc.id === state.activeId) ?? scratch;
    return {
      docs: state.docs,
      active,
      activate: (id) => dispatch({ type: "activate", id }),
      setText: (id, text) => dispatch({ type: "text", id, text }),
      async openLocal(filterLabel) {
        const opened = await bridge.documents.open(filterLabel);
        if (opened === null) return false;
        dispatch({
          type: "add",
          doc: {
            title: opened.fileName,
            source: { kind: "local", handle: opened.handle, stamp: opened.stamp },
            text: opened.text,
            savedText: opened.text,
            status: "idle",
            error: null,
          },
        });
        return true;
      },
      async openPlatform(folder, path, signal) {
        const existing = folderDocOf(folder.id, path);
        if (existing) {
          dispatch({ type: "activate", id: existing.id });
          return;
        }
        const file = await readFolderFile(api, folder.id, path, signal);
        dispatch({
          type: "add",
          doc: {
            title: fileNameOf(path),
            source: {
              kind: "platform",
              folderId: folder.id,
              folderName: folder.name,
              path,
              updatedAt: file.updated_at ?? null,
              canEdit: folder.can_edit,
              writingHelp: folder.writing_help,
              webUrl: folder.web_url,
            },
            text: file.content,
            savedText: file.content,
            status: "idle",
            error: null,
          },
        });
      },
      save,
      async saveAsLocal(id, formats, fallbackName) {
        const asked = docOf(id);
        if (asked === undefined) return false;
        const like = asked.source.kind === "local" ? asked.source.handle : null;
        const others = stateRef.current.docs.flatMap(({ id: other, source }) =>
          source.kind === "local" && other !== id ? [source.handle] : [],
        );
        const stem =
          asked.source.kind === "scratch" ? fallbackName : asked.title.replace(/\.[^.]+$/, "");
        const saved = await bridge.documents.saveAs(stem, formats, asked.text, like, others);
        if (saved === null) return false;
        dispatch({
          type: "savedAs",
          asked,
          title: saved.fileName,
          source: { kind: "local", handle: saved.handle, stamp: saved.stamp },
        });
        return true;
      },
      async saveToFolder(id, folder, path) {
        const asked = docOf(id);
        if (asked === undefined) return;
        const open = folderDocOf(folder.id, path);
        if (open !== undefined && open.id !== id) {
          throw { code: "already_open", message: "open in another tab" } satisfies BridgeError;
        }
        const saved = await writeFolderFile(api, folder.id, path, asked.text, {
          expectedUpdatedAt: null,
          createOnly: true,
        });
        void queryClient.invalidateQueries({ queryKey: queryKeys.folders });
        dispatch({
          type: "savedAs",
          asked,
          title: fileNameOf(saved.path),
          source: {
            kind: "platform",
            folderId: folder.id,
            folderName: folder.name,
            path: saved.path,
            updatedAt: saved.updated_at ?? null,
            canEdit: folder.can_edit,
            writingHelp: folder.writing_help,
            webUrl: folder.web_url,
          },
        });
      },
      async reload(id) {
        const asked = docOf(id);
        if (asked === undefined || asked.source.kind !== "platform") return;
        const { source } = asked;
        try {
          const file = await readFolderFile(api, source.folderId, source.path);
          dispatch({
            type: "reload",
            asked,
            text: file.content,
            source: { ...source, updatedAt: file.updated_at ?? null },
          });
        } catch (error) {
          dispatch({ type: "failed", asked, error });
        }
      },
      close(id) {
        const doc = docOf(id);
        if (doc?.source.kind === "local") void bridge.documents.close(doc.source.handle);
        dispatch({ type: "close", id });
      },
    };
  }, [state, api, bridge, queryClient, save, docOf, folderDocOf]);

  return <EditorSessionContext.Provider value={session}>{children}</EditorSessionContext.Provider>;
}

export function useEditorSession(): EditorSession {
  const session = useContext(EditorSessionContext);
  if (session === null) throw new Error("useEditorSession outside EditorSessionProvider");
  return session;
}
