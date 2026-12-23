/**
 * Answers the person typed and has not handed in yet: a course's essay and
 * questions, the answer to a flashcard, the key points of a Lerneinheit.
 * They are kept on this PC, in the core's local store
 * (docs/architecture.md#local-data), so leaving the view or closing the app
 * loses none. Handing in removes a draft; signing out removes them all.
 *
 * The views read and change the drafts in memory, the store follows within
 * half a second. Its writes run one after the other: the core takes commands
 * side by side, and an older write must not land last.
 */
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";
import { type LocalStoreBridge, STORE_KEYS } from "@/platform/bridge";

/** What was typed or picked: a text, a yes or no, several picks, or a text per field. */
export type Draft = string | boolean | string[] | Record<string, string>;

/** Drafts by id, a path such as `course/<course>/<step>/<block>`. */
export interface Drafts {
  get(id: string): Draft | undefined;
  /** Keeps a draft; `undefined` removes it. */
  set(id: string, draft: Draft | undefined): void;
  /** Removes a draft that was handed in as `sent`, unless the person changed it since. */
  handedIn(id: string, sent: Draft): void;
  /** Removes every draft whose id starts with `prefix`. */
  forget(prefix: string): void;
  subscribe(listener: () => void): () => void;
}

const WRITE_DELAY_MS = 500;

function isDraft(value: unknown): value is Draft {
  if (typeof value === "string" || typeof value === "boolean") return true;
  return (
    typeof value === "object" &&
    value !== null &&
    Object.values(value).every((each) => typeof each === "string")
  );
}

function createDrafts(store: LocalStoreBridge): Drafts & { start: () => () => void } {
  // A removed draft stays as `undefined`, so an older one read later does not bring it back.
  const drafts = new Map<string, Draft | undefined>();
  const listeners = new Set<() => void>();
  let read = false;
  let running = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last = Promise.resolve();

  const notify = () => {
    for (const listener of listeners) listener();
  };

  /** Adds what is kept on this PC; what changed here meanwhile is newer. */
  const load = async () => {
    if (read) return;
    const kept = await store.get(STORE_KEYS.drafts);
    for (const [id, draft] of Object.entries(kept ?? {})) {
      if (isDraft(draft) && !drafts.has(id)) drafts.set(id, draft);
    }
    read = true;
    notify();
  };

  const save = async () => {
    // A read that failed is made up for first: nothing kept is written over unseen.
    await load();
    if (!running) return;
    const typed = [...drafts].filter(([, draft]) => draft !== undefined);
    await store.set(STORE_KEYS.drafts, typed.length === 0 ? null : Object.fromEntries(typed));
  };

  /** A step that fails costs only what a restart would bring back; the next change writes everything again. */
  const enqueue = (step: () => Promise<void>) => {
    last = last.then(step).catch(() => {});
  };

  const set = (id: string, draft: Draft | undefined) => {
    if (read && drafts.get(id) === draft) return;
    drafts.set(id, draft);
    notify();
    timer ??= setTimeout(() => {
      timer = undefined;
      enqueue(save);
    }, WRITE_DELAY_MS);
  };

  return {
    get: (id) => drafts.get(id),
    set,
    handedIn: (id, sent) => {
      if (drafts.get(id) === sent) set(id, undefined);
    },
    forget: (prefix) => {
      for (const id of [...drafts.keys()]) if (id.startsWith(prefix)) set(id, undefined);
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /** Reads what is kept; after the returned stop nothing is written any more. */
    start: () => {
      running = true;
      enqueue(load);
      return () => {
        running = false;
        clearTimeout(timer);
        timer = undefined;
      };
    },
  };
}

const DraftsContext = createContext<Drafts | null>(null);

/**
 * Holds the drafts of the signed-in person. It sits inside the sign-in gate:
 * signing out unmounts it, and the core wipes the store.
 */
export function DraftsProvider({
  store,
  children,
}: {
  store: LocalStoreBridge;
  children: ReactNode;
}) {
  const [drafts] = useState(() => createDrafts(store));
  useEffect(() => drafts.start(), [drafts]);
  return <DraftsContext.Provider value={drafts}>{children}</DraftsContext.Provider>;
}

export function useDrafts(): Drafts {
  const drafts = useContext(DraftsContext);
  if (drafts === null) throw new Error("useDrafts must be used inside <DraftsProvider>");
  return drafts;
}

/** The draft under `id`, and how to change it (`undefined` removes it). */
export function useDraft(id: string) {
  const drafts = useDrafts();
  const draft = useSyncExternalStore(drafts.subscribe, () => drafts.get(id));
  const setDraft = useCallback((next: Draft | undefined) => drafts.set(id, next), [drafts, id]);
  return [draft, setDraft] as const;
}
