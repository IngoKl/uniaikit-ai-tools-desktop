/**
 * What a chat on local folders needs while the person is elsewhere in the
 * app: the folders chosen for it, and its running turn. The platform reaches
 * this PC only through the app, so such a turn must go on being answered
 * when its view is left. One provider in the shell holds both, in memory
 * only; signing out stops the turns.
 */
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { FolderChoice } from "./chats";

/** A chat starts without folders, and asks before it changes anything. */
export const NO_FOLDERS: FolderChoice = { folders: [], mode: "ask" };

interface ChatSession {
  /** The folders chosen for each stored chat; a missing one has none. */
  folders: ReadonlyMap<string, FolderChoice>;
  chooseFolders: (conversationId: string, change: (current: FolderChoice) => FolderChoice) => void;
  /** A folder is no longer granted: no chat uses it any more. */
  forgetFolder: (grant: string) => void;
  /** Takes over a turn whose view is left; `stop` ends it with the session. */
  keepTurn: (stop: () => void) => void;
}

/** `choice` without the folder `grant`. */
export function withoutFolder(choice: FolderChoice, grant: string): FolderChoice {
  return { ...choice, folders: choice.folders.filter((folder) => folder.grant !== grant) };
}

const ChatSessionContext = createContext<ChatSession | null>(null);

export function ChatSessionProvider({ children }: { children: ReactNode }) {
  const [folders, setFolders] = useState<ReadonlyMap<string, FolderChoice>>(new Map());
  /** What stops each kept turn; `null` once the session has ended. */
  const kept = useRef<Set<() => void> | null>(null);
  useEffect(() => {
    const turns = new Set<() => void>();
    kept.current = turns;
    return () => {
      kept.current = null;
      for (const stop of turns) stop();
    };
  }, []);

  const chooseFolders = useCallback(
    (conversationId: string, change: (current: FolderChoice) => FolderChoice) =>
      setFolders((all) =>
        new Map(all).set(conversationId, change(all.get(conversationId) ?? NO_FOLDERS)),
      ),
    [],
  );
  const forgetFolder = useCallback(
    (grant: string) =>
      setFolders(
        (all) => new Map([...all].map(([chat, choice]) => [chat, withoutFolder(choice, grant)])),
      ),
    [],
  );
  const keepTurn = useCallback((stop: () => void) => {
    // Signing out ends the session before its views are left.
    if (kept.current === null) stop();
    else kept.current.add(stop);
  }, []);

  const session = useMemo(
    () => ({ folders, chooseFolders, forgetFolder, keepTurn }),
    [folders, chooseFolders, forgetFolder, keepTurn],
  );
  return <ChatSessionContext.Provider value={session}>{children}</ChatSessionContext.Provider>;
}

export function useChatSession(): ChatSession {
  const session = useContext(ChatSessionContext);
  if (session === null) throw new Error("useChatSession outside ChatSessionProvider");
  return session;
}
