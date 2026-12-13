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

/**
 * A folder on this PC the person granted to the KI-Chat. The path stays in
 * the native core; the UI and the platform know only `grant` and `label`.
 * Grants are kept per instance.
 */
export interface LocalFolderGrant {
  /** Opaque id, `^[A-Za-z0-9_-]{1,64}$` (contract `LocalFolder.grant`). */
  grant: string;
  /** The folder's display name (its last path segment). */
  label: string;
  /** The person chose „Lesen und ändern“. */
  writable: boolean;
}

/** One `tool_request` event of a running chat turn, as the UI hands it on. */
export interface LocalToolRequest {
  runId: string;
  callId: string;
  tool: string;
  grant: string;
  args: Record<string, unknown>;
}

/**
 * What became of a `LocalToolRequest`. The result itself (and a read file's
 * bytes) went to the platform from the core; the UI gets only this.
 */
export interface LocalToolOutcome {
  ok: boolean;
  /** The error code sent with `outcome: error` (contract `ToolResultForm.error_code`). */
  code?: string;
  /** The file or folder the call touched, relative to the grant, for the activity log. */
  path?: string;
}

/**
 * Local folders for the KI-Chat (contract 1.1.0, `local_folders`). The core
 * checks every call against the grant: relative paths only, never outside
 * the folder, no writes to a read-only grant.
 */
export interface FoldersBridge {
  /**
   * `false` when `add` cannot open a real folder dialog (the browser stand-in
   * in a browser without the File System Access API); absent means it can.
   */
  readonly pickerAvailable?: boolean;
  /** Shows the native folder dialog and keeps the grant; `null` when cancelled. */
  add(writable: boolean): Promise<LocalFolderGrant | null>;
  /** The grants kept for this instance. */
  list(): Promise<LocalFolderGrant[]>;
  /** Forgets a grant; later calls naming it are refused (`grant_missing`). */
  remove(grant: string): Promise<void>;
  /**
   * Runs the requested folder tool and posts the answer to
   * `POST /api/v1/runs/{runId}/tool-results/` itself. Never rejects for a
   * refused call: that is `{ok: false, code}`, already answered.
   */
  execute(request: LocalToolRequest): Promise<LocalToolOutcome>;
  /**
   * The current text of a file in a grant (UTF-8, capped), for the diff on
   * an approval card; `null` when it does not exist or is not text. Stays
   * on the PC.
   */
  readText(grant: string, path: string): Promise<string | null>;
}

export interface PlatformBridge {
  readonly kind: "tauri" | "browser";
  appInfo(): Promise<AppInfo>;
  /** Raw fetch to the platform; wrap it with `createHttp`. */
  readonly fetch: FetchLike;
  readonly auth: AuthBridge;
  readonly instance: InstanceBridge;
  readonly files: FilesBridge;
  readonly folders: FoldersBridge;
  /** Opens a URL in the default browser. */
  openExternal(url: string): Promise<void>;
}
