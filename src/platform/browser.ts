/**
 * The bridge in a plain browser: the mock dev build and tests.
 *
 * Sign-in is simulated: it stores a fake token in session storage. The chosen
 * instance is kept there too; requests go to it, and in mock mode the mock
 * service worker answers for any address.
 */
import type { BridgeError, InstanceCandidate, PlatformBridge, SaveFormat } from "./bridge";
import { parseInstanceAddress } from "./instanceAddress";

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
  /** Stands in for the person's choice in the save dialog; `null` cancels. Defaults to the first format. */
  chooseSaveFormat?: (formats: readonly SaveFormat[]) => SaveFormat | null;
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

export function createBrowserBridge(options: BrowserBridgeOptions = {}): PlatformBridge {
  const storage = options.storage ?? window.sessionStorage;
  const fetchImpl = options.fetch ?? ((request: Request) => window.fetch(request));
  const restart = options.restart ?? (() => window.location.reload());
  const saveFile = options.saveFile ?? downloadFile;
  const chooseSaveFormat = options.chooseSaveFormat ?? ((formats) => formats[0] ?? null);
  const locked = options.lockedUrl?.replace(/\/+$/, "");
  const currentInstance = () => locked ?? storage.getItem(INSTANCE_KEY);
  const signedIn = () => storage.getItem(SESSION_KEY) === "1";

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
    }),
    fetch: fetchImpl,
    auth: {
      getAccessToken: async () => (signedIn() ? MOCK_TOKEN : null),
      refreshAccessToken: async () => (signedIn() ? MOCK_TOKEN : null),
      hasSession: async () => signedIn(),
      signIn: async () => {
        storage.setItem(SESSION_KEY, "1");
      },
      signOut: async () => {
        storage.removeItem(SESSION_KEY);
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
        storage.setItem(INSTANCE_KEY, candidate.url);
        restart();
      },
    },
    files: {
      // No dialog in a browser: the suggested name in the first format.
      chooseSaveTarget: async (suggestedName, formats) => {
        if (formats.length === 0) throw bridgeError("invalid_argument", "no save format");
        const format = chooseSaveFormat(formats);
        if (format === null) return null;
        return {
          token: crypto.randomUUID(),
          fileName: `${browserFileStem(suggestedName)}.${format.extension}`,
          extension: format.extension,
        };
      },
      write: async (target, bytes) => {
        saveFile(target.fileName, bytes);
        return { id: target.token, fileName: target.fileName };
      },
      reveal: async () => {},
    },
    openExternal: async (url) => {
      window.open(url, "_blank", "noopener,noreferrer");
    },
  };
}
