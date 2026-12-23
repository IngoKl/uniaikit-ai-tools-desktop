/**
 * Stand-ins for the core's local store and app events (toast clicks,
 * unread count) in the browser (`npm run dev:mock`, tests). They follow the core's rules where
 * the UI can tell: the same key rules and allowlist as `src-tauri/src/store.rs`,
 * the same route rule as `src-tauri/src/notify.rs`, the same error codes.
 */
import type { AppEventsBridge, BridgeError, LocalStoreBridge } from "./bridge";

const STORE_PREFIX = "uniaikit.mock.store.";
/** `WEB_NAMESPACES` in `store.rs`. */
const WEB_NAMESPACES = ["settings", "nib", "ui"];
const KEY = /^[a-z0-9_]+\.[a-z0-9_.-]+$/;
/** `MAX_VALUE_BYTES` in `store.rs`. */
const MAX_VALUE_BYTES = 4 * 1024 * 1024;

function bridgeError(code: string, message = ""): BridgeError {
  return { code, message };
}

/** Whether the web view may touch `key` (`store::web_may_access`). */
export function isWebStoreKey(key: string): boolean {
  if (key.length > 64 || !KEY.test(key) || key.includes("..") || key.endsWith(".")) return false;
  const namespace = key.split(".")[0] ?? "";
  return WEB_NAMESPACES.includes(namespace);
}

/** Whether `route` is a path inside the app (`notify::valid_route`). */
export function isAppRoute(route: string): boolean {
  return (
    route.startsWith("/") &&
    !route.startsWith("//") &&
    !route.includes("\\") &&
    route.length <= 200 &&
    // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is refused
    !/[\u0000-\u001f\u007f]/.test(route)
  );
}

/** The local store in session storage; wiped with {@link wipeBrowserStore}. */
export function createBrowserStore(storage: Storage): LocalStoreBridge {
  const check = (key: string) => {
    if (!isWebStoreKey(key))
      throw bridgeError("invalid_argument", "this key is not for the web view");
  };
  return {
    get: async (key) => {
      check(key);
      const raw = storage.getItem(STORE_PREFIX + key);
      if (raw === null) return null;
      try {
        return JSON.parse(raw) as unknown;
      } catch {
        return null;
      }
    },
    set: async (key, value) => {
      check(key);
      if (value === null || value === undefined) {
        storage.removeItem(STORE_PREFIX + key);
        return;
      }
      const json = JSON.stringify(value);
      if (json.length > MAX_VALUE_BYTES) throw bridgeError("store_full");
      storage.setItem(STORE_PREFIX + key, json);
    },
  };
}

/** Sign-out and instance switch forget every value, as the core does. */
export function wipeBrowserStore(storage: Storage): void {
  const keys = Array.from({ length: storage.length }, (_, i) => storage.key(i)).filter(
    (key): key is string => key?.startsWith(STORE_PREFIX) === true,
  );
  for (const key of keys) storage.removeItem(key);
}

/** The app events, driven by hand: tests and the mock emit what the core's poller would. */
export interface BrowserAppEvents extends AppEventsBridge {
  emitUnreadCount(count: number | null): void;
  emitNavigate(route: string): void;
  /** „Beenden“ in the tray: like the core, asks only while something is unsaved. */
  emitQuit(): void;
}

export function createBrowserAppEvents(): BrowserAppEvents {
  let unread: number | null = null;
  const unreadListeners = new Set<(count: number | null) => void>();
  const navigateListeners = new Set<(route: string) => void>();
  let unsaved = false;
  const quitListeners = new Set<() => void>();
  const events: BrowserAppEvents = {
    unreadCount: async () => unread,
    onUnreadCount: (listener) => {
      unreadListeners.add(listener);
      return () => unreadListeners.delete(listener);
    },
    onNavigate: (listener) => {
      navigateListeners.add(listener);
      return () => navigateListeners.delete(listener);
    },
    setUnreadCount: async (count) => {
      if (unread === count) return;
      unread = count;
      for (const listener of unreadListeners) listener(count);
    },
    emitUnreadCount: (count) => {
      unread = count;
      for (const listener of unreadListeners) listener(count);
    },
    emitNavigate: (route) => {
      if (!isAppRoute(route)) return;
      for (const listener of navigateListeners) listener(route);
    },
    setUnsaved: async (now) => {
      unsaved = now;
    },
    onQuitRequested: (listener) => {
      quitListeners.add(listener);
      return () => quitListeners.delete(listener);
    },
    // Nothing to end in a browser.
    quit: async () => {},
    emitQuit: () => {
      if (!unsaved) void events.quit();
      else for (const listener of quitListeners) listener();
    },
  };
  return events;
}
