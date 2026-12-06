/**
 * Everything the UI needs from the machine it runs on.
 *
 * The UI never imports `@tauri-apps/*` directly; it goes through this
 * interface. That keeps Windows-specific code in one place and lets the
 * whole UI run in a normal browser against the mock platform
 * (`npm run dev:mock`) and in tests.
 */
import type { FetchLike, TokenSource } from "@/api/http";

export interface AppInfo {
  /** The app's own version, e.g. `1.0.0`. */
  version: string;
  /** For `X-UniAiKit-Client`, e.g. `windows 10.0.26100`. */
  os: string;
  /**
   * The UniAiKit instance this app talks to, without a trailing slash;
   * `null` until the person has chosen one (first start).
   */
  platformUrl: string | null;
  /** A locked build talks to one instance and offers no switching. */
  instanceLocked: boolean;
}

/** An instance that answered the address check. */
export interface InstanceCandidate {
  /** Normalised base URL, e.g. `https://demo.uniaikit.de`. */
  url: string;
  /** The instance's own name (`ClientConfig.platform_name`). */
  platformName: string;
  /** Whether the instance allows the desktop app (`features.desktop_enabled`). */
  desktopEnabled: boolean;
}

export interface InstanceBridge {
  /** Checks an address (`demo.uniaikit.de` is enough) without connecting. */
  probe(address: string): Promise<InstanceCandidate>;
  /**
   * Connects to an instance: signs out of the current one and restarts the
   * app. Resolves without restarting when it is the current instance.
   */
  select(address: string): Promise<void>;
}

/**
 * How the native core (and the browser stand-in) fail: a stable `code` to
 * branch on and a `message` for logs. For `client_outdated` the message is
 * the platform's own wording.
 */
export interface BridgeError {
  code: string;
  message: string;
}

export function isBridgeError(error: unknown): error is BridgeError {
  return (
    typeof error === "object" &&
    error !== null &&
    typeof (error as { code?: unknown }).code === "string" &&
    typeof (error as { message?: unknown }).message === "string"
  );
}

export interface AuthBridge extends TokenSource {
  /** Whether a device grant is stored. Does not check it with the server. */
  hasSession(): Promise<boolean>;
  /** Opens the browser sign-in and waits for the loopback redirect. */
  signIn(): Promise<void>;
  /** Revokes the grant on the server (best effort) and forgets it locally. */
  signOut(): Promise<void>;
}

/** A file type offered in the save dialog, e.g. `{extension: "md", label: "Markdown"}`. */
export interface SaveFormat {
  extension: string;
  label: string;
}

/** The place the person chose to save at. The path stays in the native core. */
export interface SaveTarget {
  token: string;
  fileName: string;
  /** The chosen format's extension, without a dot. */
  extension: string;
}

/** A file that was written; the name can differ from the target's (a number added). */
export interface SavedFile {
  id: string;
  fileName: string;
}

/**
 * Saving results as new files. The native core shows the dialog and writes;
 * the UI never names a path. Existing files are never replaced: the name
 * gets a number instead.
 */
export interface FilesBridge {
  /** Shows the save dialog; `null` when the person cancels. */
  chooseSaveTarget(
    suggestedName: string,
    formats: readonly SaveFormat[],
  ): Promise<SaveTarget | null>;
  /** Writes the bytes to the chosen place. A target works once. */
  write(target: SaveTarget, bytes: Uint8Array): Promise<SavedFile>;
  /** Shows a saved file in Explorer. */
  reveal(file: SavedFile): Promise<void>;
}

export interface PlatformBridge {
  readonly kind: "tauri" | "browser";
  appInfo(): Promise<AppInfo>;
  /** Raw fetch to the platform; wrap it with `createHttp`. */
  readonly fetch: FetchLike;
  readonly auth: AuthBridge;
  readonly instance: InstanceBridge;
  readonly files: FilesBridge;
  /** Opens a URL in the default browser. */
  openExternal(url: string): Promise<void>;
}
