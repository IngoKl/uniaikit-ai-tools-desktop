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
import { isBridgeError, type SaveFormat } from "@/platform/bridge";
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
  | { type: "add"; doc: Omit<EditorDocument, "key"> }
  | { type: "activate"; id: string }
  | { type: "text"; id: string; text: string }
  | { type: "patch"; id: string; patch: Partial<Omit<EditorDocument, "id" | "key">> }
  | { type: "reload"; id: string; text: string; source: DocumentSource }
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
  return (
    a.kind === "platform" && b.kind === "platform" && a.folderId === b.folderId && a.path === b.path
  );
}

function reducer(state: State, action: Action): State {
  const update = (id: string, change: (doc: EditorDocument) => EditorDocument) => ({
    ...state,
    docs: state.docs.map((doc) => (doc.id === id ? change(doc) : doc)),
  });
  switch (action.type) {
    case "add": {
      const existing = state.docs.find((doc) => sameFile(doc.source, action.doc.source));
      if (existing) return { ...state, activeId: existing.id };
      const doc = { ...action.doc, key: state.nextKey };
      return { docs: [...state.docs, doc], activeId: doc.id, nextKey: state.nextKey + 1 };
    }
    case "activate":
      return state.docs.some((doc) => doc.id === action.id)
        ? { ...state, activeId: action.id }
        : state;
    case "text":
      return update(action.id, (doc) => ({ ...doc, text: action.text }));
    case "patch":
      return update(action.id, (doc) => ({ ...doc, ...action.patch }));
    case "reload":
      return {
        ...update(action.id, (doc) => ({
          ...doc,
          key: state.nextKey,
          text: action.text,
          savedText: action.text,
          source: action.source,
          status: "idle",
          error: null,
        })),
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
  /** Shows the open dialog; resolves `false` when cancelled. Throws the core's error. */
  openLocal(filterLabel: string): Promise<boolean>;
  /** Opens a file of a platform folder (or shows it when already open). Throws the API error. */
  openPlatform(folder: PlatformFolder, path: string): Promise<void>;
  /** Saves back where the document came from; `overwrite` skips the change check. */
  save(id: string, options?: { overwrite?: boolean }): Promise<void>;
  /** Saves as a new file on this PC; resolves `false` when cancelled. */
  saveAsLocal(id: string, formats: readonly SaveFormat[], fallbackName: string): Promise<boolean>;
  /** Saves as a new file in a platform folder; throws `file_exists` when the name is taken. */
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

  const fail = useCallback((id: string, error: unknown) => {
    dispatch({
      type: "patch",
      id,
      patch: { status: conflictOf(error) ? "conflict" : "error", error },
    });
  }, []);

  const save = useCallback(
    async (id: string, options: { overwrite?: boolean } = {}) => {
      const doc = stateRef.current.docs.find((candidate) => candidate.id === id);
      if (doc === undefined || doc.source.kind === "scratch" || isReadOnly(doc)) return;
      const text = doc.text;
      dispatch({ type: "patch", id, patch: { status: "saving", error: null } });
      try {
        if (doc.source.kind === "local") {
          const saved = await bridge.documents.save(
            doc.source.handle,
            text,
            options.overwrite ? null : doc.source.stamp,
          );
          dispatch({
            type: "patch",
            id,
            patch: {
              savedText: text,
              status: "idle",
              source: { ...doc.source, handle: saved.handle, stamp: saved.stamp },
            },
          });
        } else {
          const saved = await writeFolderFile(api, doc.source.folderId, doc.source.path, text, {
            expectedUpdatedAt: options.overwrite ? null : doc.source.updatedAt,
          });
          dispatch({
            type: "patch",
            id,
            patch: {
              savedText: text,
              status: "idle",
              source: { ...doc.source, updatedAt: saved.updated_at ?? null },
            },
          });
          void queryClient.invalidateQueries({ queryKey: queryKeys.folders });
        }
      } catch (error) {
        fail(id, error);
      }
    },
    [api, bridge, queryClient, fail],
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
            id: `local:${opened.handle}`,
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
      async openPlatform(folder, path) {
        const existing = stateRef.current.docs.find(
          (doc) =>
            doc.source.kind === "platform" &&
            doc.source.folderId === folder.id &&
            doc.source.path === path,
        );
        if (existing) {
          dispatch({ type: "activate", id: existing.id });
          return;
        }
        const file = await readFolderFile(api, folder.id, path);
        dispatch({
          type: "add",
          doc: {
            id: `platform:${folder.id}:${path}`,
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
        const doc = docOf(id);
        if (doc === undefined) return false;
        const like = doc.source.kind === "local" ? doc.source.handle : null;
        const stem =
          doc.source.kind === "scratch" ? fallbackName : doc.title.replace(/\.[^.]+$/, "");
        const saved = await bridge.documents.saveAs(stem, formats, doc.text, like);
        if (saved === null) return false;
        const fields = {
          title: saved.fileName,
          source: { kind: "local", handle: saved.handle, stamp: saved.stamp } as const,
          text: doc.text,
          savedText: doc.text,
          status: "idle" as const,
          error: null,
        };
        if (doc.source.kind === "scratch") {
          // The Notizblock stays; the saved text opens as the new file and the pad is cleared.
          dispatch({ type: "add", doc: { id: `local:${saved.handle}`, ...fields } });
          dispatch({ type: "text", id: SCRATCH_ID, text: "" });
        } else {
          dispatch({ type: "patch", id, patch: fields });
        }
        return true;
      },
      async saveToFolder(id, folder, path) {
        const doc = docOf(id);
        if (doc === undefined) return;
        const saved = await writeFolderFile(api, folder.id, path, doc.text, {
          expectedUpdatedAt: null,
          createOnly: true,
        });
        void queryClient.invalidateQueries({ queryKey: queryKeys.folders });
        const fields = {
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
          } as const,
          text: doc.text,
          savedText: doc.text,
          status: "idle" as const,
          error: null,
        };
        if (doc.source.kind === "scratch") {
          dispatch({ type: "add", doc: { id: `platform:${folder.id}:${saved.path}`, ...fields } });
          dispatch({ type: "text", id: SCRATCH_ID, text: "" });
        } else {
          dispatch({ type: "patch", id, patch: fields });
        }
      },
      async reload(id) {
        const doc = docOf(id);
        if (doc === undefined || doc.source.kind !== "platform") return;
        try {
          const file = await readFolderFile(api, doc.source.folderId, doc.source.path);
          dispatch({
            type: "reload",
            id,
            text: file.content,
            source: { ...doc.source, updatedAt: file.updated_at ?? null },
          });
        } catch (error) {
          fail(id, error);
        }
      },
      close(id) {
        const doc = docOf(id);
        if (doc?.source.kind === "local") void bridge.documents.close(doc.source.handle);
        dispatch({ type: "close", id });
      },
    };
  }, [state, api, bridge, queryClient, save, fail, docOf]);

  return <EditorSessionContext.Provider value={session}>{children}</EditorSessionContext.Provider>;
}

export function useEditorSession(): EditorSession {
  const session = useContext(EditorSessionContext);
  if (session === null) throw new Error("useEditorSession outside EditorSessionProvider");
  return session;
}
