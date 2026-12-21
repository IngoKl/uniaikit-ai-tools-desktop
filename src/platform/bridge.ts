/**
 * Everything the UI needs from the machine it runs on.
 *
 * The UI never imports `@tauri-apps/*` directly; it goes through this
 * interface. That keeps Windows-specific code in one place and lets the
 * whole UI run in a normal browser against the mock platform
 * (`npm run dev:mock`) and in tests.
 */
import type { FetchLike, TokenSource } from "@/api/http";
import type { DictationBridge } from "./dictation";
import type { MeetingsBridge } from "./meetings";

export interface AppInfo {
  /** The app's own version, e.g. `0.5.0`. */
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
  /**
   * Whether this build updates itself from the public releases
   * (docs/architecture.md#updates); never in a locked build.
   */
  updatesEnabled: boolean;
}

/** A newer version than the running one (`updater::UpdateInfo`). */
export interface UpdateInfo {
  /** The new version, e.g. `0.2.0`. */
  version: string;
  /** The running version. */
  currentVersion: string;
  /** The release notes; plain text, never rendered as markup. */
  notes: string | null;
}

/** How far the installer's download is; `total` is `null` while unknown. */
export interface UpdateProgress {
  downloaded: number;
  total: number | null;
}

/** App updates (docs/architecture.md#updates); the core does the work. */
export interface UpdatesBridge {
  /** Asks for a newer version; `null` when this one is the newest. */
  check(): Promise<UpdateInfo | null>;
  /**
   * Downloads, verifies and installs the newest version. The installer
   * restarts the app, so this settles only when it failed.
   */
  install(): Promise<void>;
  /** The download's progress while installing. Returns the unsubscribe. */
  onProgress(listener: (progress: UpdateProgress) => void): () => void;
  /** A background check found a newer version. Returns the unsubscribe. */
  onAvailable(listener: (version: string) => void): () => void;
}

/** An instance that answered the address check. */
export interface InstanceCandidate {
  /** Normalized base URL, e.g. `https://demo.uniaikit.de`. */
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

/** A text file the editor opened; the path stays in the native core. */
export interface OpenedDocument {
  /** Opaque; names the file in `save` and `close`. */
  handle: string;
  fileName: string;
  /** The text, with LF line breaks whatever the file uses. */
  text: string;
  /** The file's state on disk when it was read; sent back with `save`. */
  stamp: string;
}

/** A file after a save. */
export interface SavedDocument {
  handle: string;
  fileName: string;
  stamp: string;
}

/**
 * Text files on this PC for the editor (docs/architecture.md#text-editor). The core shows the
 * dialogs and keeps the paths; it writes only to a file the person opened
 * or just chose in the save dialog, and keeps the file's line breaks and
 * byte order mark. Errors: `not_text` (binary or not UTF-8),
 * `document_too_large`, `file_changed` (the file on disk is no longer the
 * one that was read, or is gone), `document_unknown`, `file_read_failed`,
 * `file_write_failed`.
 */
export interface DocumentsBridge {
  /** Shows the open dialog (Markdown and text); `null` when the person cancels. */
  open(filterLabel: string): Promise<OpenedDocument | null>;
  /**
   * Writes the text back to the opened file. With `expectedStamp` a file
   * that changed on disk since is not overwritten (`file_changed`); `null`
   * overwrites it.
   */
  save(handle: string, text: string, expectedStamp: string | null): Promise<SavedDocument>;
  /**
   * Shows the save dialog (which asks before it replaces a file) and writes
   * the text there; `null` when canceled. `like` keeps that document's
   * line breaks.
   */
  saveAs(
    suggestedName: string,
    formats: readonly SaveFormat[],
    text: string,
    like: string | null,
  ): Promise<SavedDocument | null>;
  /** Forgets a document. */
  close(handle: string): Promise<void>;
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
 * Local folders for the KI-Chat (`local_folders`). The core
 * checks every call against the grant: relative paths only, never outside
 * the folder, no writes to a read-only grant.
 */
export interface FoldersBridge {
  /**
   * `false` when `add` cannot open a real folder dialog (the browser stand-in
   * in a browser without the File System Access API); absent means it can.
   */
  readonly pickerAvailable?: boolean;
  /** Shows the native folder dialog and keeps the grant; `null` when canceled. */
  add(writable: boolean): Promise<LocalFolderGrant | null>;
  /** The grants kept for this instance. */
  list(): Promise<LocalFolderGrant[]>;
  /**
   * `true` once after `list` found the saved grants damaged and set them
   * aside (the person has to grant their folders again); `false` otherwise.
   */
  grantsWereReset(): Promise<boolean>;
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

/** Open set on the wire (`timer.state` of a turn); the core sends these three. */
export type LearningTimerState = "running" | "paused" | "done";

/**
 * The Lernbegleitung's Lerneinheit timer, kept by the native core
 * (`src-tauri/src/timer.rs`). `done` means the wrap-up is pending.
 */
export interface LearningTimer {
  label: string;
  /** The project conversation it was started in, if any. */
  project?: string;
  totalMinutes: number;
  remainingSeconds: number;
  /** Counted down so far; for `done`, the time to log. */
  workedSeconds: number;
  state: LearningTimerState;
  /** When it was started, Unix milliseconds. */
  startedAtMs: number;
}

/** Every second while running (`timer://tick`). */
export interface LearningTimerTick {
  remainingSeconds: number;
  state: LearningTimerState;
}

export interface StartTimer {
  label: string;
  /** 5–240; the core refuses others (`invalid_argument`). */
  minutes: number;
  project?: string;
}

/**
 * The timer survives closing the window and restarting the app; the core
 * drives the tray and the toast at 0. Every call answers the timer after
 * it, `null` when there is none.
 */
export interface TimerBridge {
  state(): Promise<LearningTimer | null>;
  /** Starts a new one; a running one is replaced. */
  start(request: StartTimer): Promise<LearningTimer | null>;
  pause(): Promise<LearningTimer | null>;
  resume(): Promise<LearningTimer | null>;
  /**
   * Ends it: after a minute of work it becomes `done` (wrap-up); before
   * that, or when already `done`, it is cleared.
   */
  stop(): Promise<LearningTimer | null>;
  /** Every change (start, pause, resume, done, cleared). Returns the unsubscribe. */
  onChange(listener: (timer: LearningTimer | null) => void): () => void;
  /** Every second while running. Returns the unsubscribe. */
  onTick(listener: (tick: LearningTimerTick) => void): () => void;
}

/**
 * Local app data, kept by the core per instance and account and wiped on
 * sign-out and instance switch (docs/architecture.md#local-data). The web view reaches only
 * the namespaces `settings.*`, `nib.*` and `ui.*`; other keys are refused
 * (`invalid_argument`). Never put tokens or file contents here.
 */
export interface LocalStoreBridge {
  /** The value of `key`, `null` when unset. */
  get(key: string): Promise<unknown>;
  /** Sets `key`; `null` removes it. Values are capped (`store_full`). */
  set(key: string, value: unknown): Promise<void>;
}

/** Keys of the local store the UI uses. */
export const STORE_KEYS = {
  /** `boolean`, default on: Windows toasts at all. */
  notifications: "settings.notifications",
  /** `boolean`, default on: toasts for new inbox messages (`keys::INBOX_TOASTS`). */
  inboxToasts: "settings.inbox_toasts",
  /** `string[]`: inbox kinds whose new messages raise no toast (`keys::INBOX_MUTED_KINDS`). */
  inboxMutedKinds: "settings.inbox_muted_kinds",
  /** `boolean`, default on: the quick bar's shortcut (`quick_bar::ENABLED_KEY`). */
  quickBar: "settings.quick_bar",
  /** `string`, one of `QUICK_BAR_SHORTCUTS` (`quick_bar::SHORTCUT_KEY`). */
  quickBarShortcut: "settings.quick_bar_shortcut",
  /** `boolean`, default on: the quick bar offers the clipboard's text (`quick_bar::CLIPBOARD_KEY`). */
  quickBarClipboard: "settings.quick_bar_clipboard",
  /** `boolean`, default off: new recordings are shared with the platform's „Meetings“. */
  meetingShare: "settings.meeting_share",
  /** `boolean`; unset until asked: whether anonymous usage reports may be sent. */
  telemetry: "settings.telemetry",
  /** `string`: the random installation id of the usage reports, while agreed. */
  telemetryId: "settings.telemetry_id",
  /** `number`, Unix milliseconds: when the last usage report went out. */
  telemetryLastSent: "settings.telemetry_last_sent",
} as const;

/** What the core's background poller and toasts tell the UI. */
export interface AppEventsBridge {
  /** The unread inbox count; `null` while unknown or the inbox is off. */
  unreadCount(): Promise<number | null>;
  /** Every change of the unread count. Returns the unsubscribe. */
  onUnreadCount(listener: (count: number | null) => void): () => void;
  /**
   * Hands the core an unread count the platform just answered (after a
   * read, a delete, „Alle gelesen“), so tray and badge follow at once.
   * Ignored while signed out.
   */
  setUnreadCount(count: number): Promise<void>;
  /** A clicked toast or tray entry asks to open a route. Returns the unsubscribe. */
  onNavigate(listener: (route: string) => void): () => void;
}

export interface PlatformBridge {
  readonly kind: "tauri" | "browser";
  appInfo(): Promise<AppInfo>;
  /** Raw fetch to the platform; wrap it with `createHttp`. */
  readonly fetch: FetchLike;
  readonly auth: AuthBridge;
  readonly instance: InstanceBridge;
  readonly files: FilesBridge;
  /** Text files the editor opens and saves back. */
  readonly documents: DocumentsBridge;
  readonly folders: FoldersBridge;
  /** The Lerneinheit timer of the Lernbegleitung. */
  readonly timer: TimerBridge;
  /** Push-to-talk dictation (docs/architecture.md#dictation). */
  readonly dictation: DictationBridge;
  /** The meeting recorder (docs/architecture.md#meeting-recorder). */
  readonly meetings: MeetingsBridge;
  // No `notify`: toasts are raised by the core alone, with its own or the
  // platform's texts (the poller, the timer, dictation), never the web view's.
  readonly store: LocalStoreBridge;
  readonly events: AppEventsBridge;
  /** App updates from the releases (docs/architecture.md#updates). */
  readonly updates: UpdatesBridge;
  /** Opens a URL in the default browser. */
  openExternal(url: string): Promise<void>;
}
