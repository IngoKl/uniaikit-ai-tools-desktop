/**
 * The bridge in a plain browser: the mock dev build and tests.
 *
 * Sign-in is simulated: it stores a fake token in session storage. The chosen
 * instance is kept there too; requests go to it, and in mock mode the mock
 * service worker answers for any address.
 */
import type {
  BridgeError,
  InstanceCandidate,
  PlatformBridge,
  SaveFormat,
  ScreenToolRequest,
  TimerBridge,
  UpdatesBridge,
} from "./bridge";
import { canPickFolders, createBrowserFolders } from "./browserFolders";
import {
  type BrowserAppEvents,
  createBrowserAppEvents,
  createBrowserStore,
  wipeBrowserStore,
} from "./browserLocal";
import type { DictationBridge } from "./dictation";
import { createFakeDictation } from "./fakeDictation";
import { createFakeDocuments, type FakeDocumentsOptions } from "./fakeDocuments";
import { createFakeFolders, type FakeFolder } from "./fakeFolders";
import { createFakeMeetings } from "./fakeMeetings";
import { createFakeScreenAgent, type FakeScreenAgent } from "./fakeScreenAgent";
import { createFakeTimer } from "./fakeTimer";
import { createFakeToolFolders, type FakeToolFolders, refuseRunnable } from "./fakeToolFolders";
import { createFakeUpdates } from "./fakeUpdates";
import { parseInstanceAddress } from "./instanceAddress";
import type { MeetingsBridge } from "./meetings";

export const MOCK_PLATFORM_URL = "https://platform.mock";
const SESSION_KEY = "uniaikit.mock.session";
const INSTANCE_KEY = "uniaikit.mock.instance";
const MOCK_TOKEN = "mock-access-token";

export interface BrowserBridgeOptions {
  /** Locks the bridge to one instance, like a locked app build. */
  lockedUrl?: string;
  storage?: Storage;
  /** Defaults to `window.fetch`; tests pass the global fetch that MSW intercepts. */
  fetch?: (request: Request) => Promise<Response>;
  /** Stands in for the app's restart after switching instance. */
  restart?: () => void;
  /** Stands in for writing a file; defaults to a browser download. */
  saveFile?: (fileName: string, bytes: Uint8Array) => void;
  /** Stands in for opening the license texts; the browser has no installed file. */
  openNotices?: () => void;
  /** Stands in for the person's choice in the save dialog; `null` cancels. Defaults to the first format. */
  chooseSaveFormat?: (formats: readonly SaveFormat[]) => SaveFormat | null;
  /** Stands in for the folder dialog of „Ordner hinzufügen“; `null` cancels. Defaults to a sample folder. */
  chooseFolder?: (writable: boolean) => FakeFolder | null;
  /**
   * Real folders through the browser's folder dialog (File System Access
   * API) instead of in-memory ones. Defaults to on outside tests where the
   * browser has the API; `chooseFolder` turns it off.
   */
  realFolders?: boolean;
  /** Stands in for the editor's open and save dialogs and the files on disk. */
  documents?: FakeDocumentsOptions;
  /** Stands in for the core's folders for tools that take files; defaults to sample folders. */
  toolFolders?: FakeToolFolders;
  /** Stands in for the core's Lerneinheit timer; defaults to `createFakeTimer` kept in `storage`. */
  timer?: TimerBridge;
  /** Stands in for dictation; defaults to an in-memory fake. */
  dictation?: DictationBridge;
  /** Stands in for the meeting recorder; defaults to an in-memory fake. */
  meetings?: MeetingsBridge;
  /** Stands in for the core's poller and toast clicks; tests emit through it. */
  events?: BrowserAppEvents;
  /** Stands in for the updater; defaults to `createFakeUpdates` (up to date). */
  updates?: UpdatesBridge;
  /** Stands in for Nibdive's core side; defaults to `createFakeScreenAgent()`. */
  screenAgent?: FakeScreenAgent;
}

/** Saves through the browser's download, the closest a web page gets to a file. */
function downloadFile(fileName: string, bytes: Uint8Array): void {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart]));
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  URL.revokeObjectURL(url);
}

/** Roughly the native core's name rules (`files::sanitize_stem`), enough for dev. */
function browserFileStem(name: string): string {
  const reserved = '<>:"/\\|?*';
  const cleaned = Array.from(name, (c) => (c < " " || reserved.includes(c) ? " " : c)).join("");
  return (
    cleaned
      .replace(/\s+/g, " ")
      .trim()
      .replace(/[. ]+$/, "") || "Ergebnis"
  );
}

/** Pre-selects an instance, as if the person had chosen it before (tests, dev). */
export function storeBrowserInstance(storage: Storage, url: string): void {
  storage.setItem(INSTANCE_KEY, url);
}

function bridgeError(code: string, message = ""): BridgeError {
  return { code, message };
}

const folderHeaders = {
  Authorization: `Bearer ${MOCK_TOKEN}`,
  "X-UniAiKit-Client": "desktop/0.0.0 (browser; caps=local_folders,computer_use)",
};

/**
 * Posts a `screen_act` answer the way the core does, without a frame: the
 * stand-in captures nothing, so it always answers `changed: false`.
 */
export function postScreenAnswer(
  fetchImpl: (request: Request) => Promise<Response>,
  platformUrl: () => string | null = () => MOCK_PLATFORM_URL,
) {
  return async (
    request: ScreenToolRequest,
    outcome: { ok: boolean; code?: string },
  ): Promise<void> => {
    const form = new FormData();
    form.set("call_id", request.callId);
    form.set("outcome", outcome.ok ? "ok" : "error");
    if (outcome.ok) {
      const actions = (request.args.actions as unknown[] | undefined)?.length ?? 0;
      form.set("result", JSON.stringify({ done: actions, changed: false }));
    } else {
      form.set("error_code", outcome.code ?? "device_error");
    }
    const base = platformUrl() ?? MOCK_PLATFORM_URL;
    await fetchImpl(
      new Request(`${base}/api/v1/runs/${request.runId}/tool-results/`, {
        method: "POST",
        body: form,
        headers: folderHeaders,
      }),
    );
  };
}

export function createBrowserBridge(options: BrowserBridgeOptions = {}): PlatformBridge {
  const storage = options.storage ?? window.sessionStorage;
  const fetchImpl = options.fetch ?? ((request: Request) => window.fetch(request));
  const restart = options.restart ?? (() => window.location.reload());
  const saveFile = options.saveFile ?? downloadFile;
  const chooseSaveFormat = options.chooseSaveFormat ?? ((formats) => formats[0] ?? null);
  const locked = options.lockedUrl?.replace(/\/+$/, "");
  const currentInstance = () => locked ?? storage.getItem(INSTANCE_KEY);
  const signedIn = () => storage.getItem(SESSION_KEY) === "1";
  const toolFolders = options.toolFolders ?? createFakeToolFolders();
  const store = createBrowserStore(storage);
  const events = options.events ?? createBrowserAppEvents();
  let startsWithWindows = false;
  const screenAgent =
    options.screenAgent ??
    createFakeScreenAgent({
      post: postScreenAnswer(fetchImpl, currentInstance),
      noticeStore: store,
    });
  const useRealFolders =
    options.realFolders ??
    (options.chooseFolder === undefined && import.meta.env.MODE !== "test" && canPickFolders());
  // How a folder tool's answer reaches the platform, and a `content_url` is fetched.
  const folderTransport = {
    platformUrl: currentInstance,
    post: async (url: string, body: FormData) => {
      const response = await fetchImpl(
        new Request(url, { method: "POST", body, headers: folderHeaders }),
      );
      if (!response.ok) throw bridgeError("upload_failed", `status ${response.status}`);
    },
    download: async (url: string) => {
      const response = await fetchImpl(new Request(url, { headers: folderHeaders }));
      if (!response.ok) throw bridgeError("io_error", `status ${response.status}`);
      return new Uint8Array(await response.arrayBuffer());
    },
  };

  const probe = async (address: string): Promise<InstanceCandidate> => {
    const parsed = parseInstanceAddress(address);
    if (!parsed.ok) throw bridgeError(parsed.code);
    let response: Response;
    try {
      response = await fetchImpl(
        new Request(`${parsed.url}/api/v1/client/config/`, {
          headers: { Accept: "application/json" },
        }),
      );
    } catch (error) {
      throw bridgeError("instance_unreachable", String(error));
    }
    const body: unknown = await response.json().catch(() => null);
    const json = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
    if (response.status === 426) {
      throw bridgeError("client_outdated", typeof json.detail === "string" ? json.detail : "");
    }
    const name = typeof json.platform_name === "string" ? json.platform_name.trim() : "";
    if (!response.ok || json.success !== true || name === "") {
      throw bridgeError("instance_not_uniaikit", `status ${response.status}`);
    }
    const features = json.features as Record<string, unknown> | undefined;
    return {
      url: parsed.url,
      platformName: name,
      desktopEnabled: features?.desktop_enabled === true,
    };
  };

  return {
    kind: "browser",
    appInfo: async () => ({
      version: import.meta.env.PACKAGE_VERSION ?? "0.0.0-dev",
      os: "browser",
      platformUrl: currentInstance(),
      instanceLocked: locked !== undefined,
      updatesEnabled: locked === undefined,
    }),
    fetch: fetchImpl,
    auth: {
      getAccessToken: async () => (signedIn() ? MOCK_TOKEN : null),
      refreshAccessToken: async () => (signedIn() ? MOCK_TOKEN : null),
      hasSession: async () => signedIn(),
      signIn: async () => {
        storage.setItem(SESSION_KEY, "1");
      },
      // The stand-in signs in at once: nothing ever waits.
      cancelSignIn: async () => {},
      signOut: async () => {
        storage.removeItem(SESSION_KEY);
        wipeBrowserStore(storage);
        events.emitUnreadCount(null);
      },
    },
    instance: {
      probe,
      select: async (address) => {
        if (locked !== undefined) throw bridgeError("instance_locked");
        const candidate = await probe(address);
        if (candidate.url === currentInstance()) return;
        if (!candidate.desktopEnabled) throw bridgeError("instance_desktop_disabled");
        storage.removeItem(SESSION_KEY);
        wipeBrowserStore(storage);
        storage.setItem(INSTANCE_KEY, candidate.url);
        restart();
      },
    },
    files: {
      // No dialog in a browser: the suggested name in the first format.
      chooseSaveTarget: async (suggestedName, formats) => {
        if (formats.length === 0) throw bridgeError("invalid_argument", "no save format");
        for (const offered of formats) refuseRunnable(offered.extension);
        const format = chooseSaveFormat(formats);
        if (format === null) return null;
        return {
          token: crypto.randomUUID(),
          fileName: `${browserFileStem(suggestedName)}.${format.extension}`,
          extension: format.extension,
        };
      },
      write: async (target, bytes) => {
        // A place in a tool's output folder is written there, not downloaded.
        const inFolder = toolFolders.claim(target, bytes);
        if (inFolder !== null) return inFolder;
        saveFile(target.fileName, bytes);
        return { id: target.token, fileName: target.fileName };
      },
      reveal: async () => {},
    },
    toolFolders: toolFolders.bridge,
    documents: createFakeDocuments(options.documents),
    // The core posts a tool's answer itself; the stand-in does the same with the mock token.
    folders: useRealFolders
      ? createBrowserFolders(folderTransport)
      : createFakeFolders({
          ...folderTransport,
          ...(options.chooseFolder && { chooseFolder: options.chooseFolder }),
        }),
    screen: screenAgent.screen,
    agentPill: screenAgent.agentPill,
    agentInk: screenAgent.agentInk,
    timer: options.timer ?? createFakeTimer({ storage }),
    dictation: options.dictation ?? createFakeDictation(),
    meetings: options.meetings ?? createFakeMeetings(),
    store,
    events,
    updates: options.updates ?? createFakeUpdates({ restart }),
    autostart: {
      isOn: async () => startsWithWindows,
      set: async (on) => {
        startsWithWindows = on;
      },
    },
    openExternal: async (url) => {
      window.open(url, "_blank", "noopener,noreferrer");
    },
    openNotices: async () => {
      options.openNotices?.();
    },
  };
}
