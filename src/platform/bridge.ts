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
   * Downloads the newest version and verifies it. The core keeps it for
   * `install`; asked again, it does not download the same release twice.
   */
  download(): Promise<void>;
  /**
   * Runs the downloaded installer. It restarts the app, so this settles only
   * when it failed.
   */
  install(): Promise<void>;
  /** The download's progress. Returns the unsubscribe. */
  onProgress(listener: (progress: UpdateProgress) => void): () => void;
  /** A background check found a newer version. Returns the unsubscribe. */
  onAvailable(listener: (version: string) => void): () => void;
}

/** „Mit Windows starten“ (`autostart.rs`): kept by Windows, for this person on this PC. */
export interface AutostartBridge {
  isOn(): Promise<boolean>;
  set(on: boolean): Promise<void>;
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
  /** Ends that wait: `signIn` rejects with `sign_in_canceled`. Nothing happens when none waits. */
  cancelSignIn(): Promise<void>;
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
 * gets a number instead. A type that would run something when opened (a
 * program, a script, a shortcut) is refused with `file_type_refused`, here
 * and for a tool folder's `target`.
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

/** A folder the person picked for a tool. The core keeps the path; the UI holds the token. */
export interface ToolFolder {
  token: string;
  /** The path as the person knows it, to show. Never sent back to the core. */
  path: string;
  /** The folder's own name, e.g. „unsortiert“. */
  name: string;
}

/** Which folder of a tool: where the files come from, or where results go. */
export type ToolFolderRole = "input" | "output";

/** A file of an input folder; `path` is relative to the folder, with `/`. */
export interface ToolFolderFile {
  path: string;
  name: string;
  size: number;
}

/**
 * A file or folder left out of a listing: a link, one that could not be read,
 * or a subfolder nested too deep (open set).
 */
export interface ToolFolderSkip {
  path: string;
  reason: string;
}

export interface ToolFolderListing {
  files: ToolFolderFile[];
  skipped: ToolFolderSkip[];
  /** Files of another type, hidden or temporary ones: not listed, only counted. */
  ignored: number;
  /** The folder holds more files than the core lists. */
  truncated: boolean;
}

/** How the output folder lies to the input folder (open set: unknown counts as apart). */
export type ToolFolderRelation = "apart" | "same" | "inside" | "contains";

/**
 * Folders for tools that take files (docs/architecture.md#tool-folders). The
 * core shows the dialogs, lists and reads the input folder and picks the
 * place of each result file (`target`, then `files.write`, which never
 * overwrites). Originals are only read.
 */
export interface ToolFoldersBridge {
  /** Shows the folder dialog; `null` when the person cancels. Remembered per tool. */
  pick(toolId: string, role: ToolFolderRole, title: string): Promise<ToolFolder | null>;
  /** The tool's last folders that still exist. */
  remembered(toolId: string): Promise<{ input: ToolFolder | null; output: ToolFolder | null }>;
  /** The files of an input folder; `extensions` like `".pdf"`, empty for every type. */
  list(
    folder: ToolFolder,
    options: { recursive: boolean; extensions: readonly string[] },
  ): Promise<ToolFolderListing>;
  /** The bytes of one listed file. */
  read(folder: ToolFolder, path: string): Promise<Uint8Array>;
  relation(input: ToolFolder, output: ToolFolder): Promise<ToolFolderRelation>;
  /**
   * A place in the output folder for a result file, named as the server
   * named it (the core makes the name safe). Write the bytes with `files.write`.
   */
  target(output: ToolFolder, fileName: string): Promise<SaveTarget>;
  /** Shows the folder in Explorer. */
  open(folder: ToolFolder): Promise<void>;
}

/** A text file the editor opened; the path stays in the native core. */
export interface OpenedDocument {
  /** Opaque; names the file in `save` and `close`. A file opened again keeps its handle. */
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
 * one that was read, or is gone), `already_open` (`saveAs`),
 * `document_unknown`, `file_read_failed`, `file_write_failed`.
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
   * line breaks. `others` are the documents in the other tabs: a file one of
   * them shows is not replaced (`already_open`).
   */
  saveAs(
    suggestedName: string,
    formats: readonly SaveFormat[],
    text: string,
    like: string | null,
    others: readonly string[],
  ): Promise<SavedDocument | null>;
  /** Forgets a document. */
  close(handle: string): Promise<void>;
}

/**
 * A folder on this PC the person granted to the KI-Chat. The path stays in
 * the native core; the UI and the platform know only `grant` and `label`.
 * Grants are kept per instance and account and outlive signing out.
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
  /** The signed-in account's grants on this instance. */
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

/** One `screen_act` `tool_request` of a desktop-agent turn, as the pill hands it on. */
export interface ScreenToolRequest extends LocalToolRequest {
  /** The event's `confirm` (`always`); absent when no yes is needed. */
  confirm?: string;
  /** The person said yes in the pill (always `false` without `confirm`). */
  confirmed: boolean;
}

/**
 * Nibdive's hands (docs/architecture.md#nibdive): the
 * core executes a `screen_act` batch, posts the answer (and a frame, only
 * when the screen changed) to the platform itself and tells the web view
 * `{ok, code}` only. Frames never enter the web view.
 */
export interface ScreenBridge {
  /** Never rejects for a refused or failed batch: that is `{ok: false, code}`, already answered. */
  execute(request: ScreenToolRequest): Promise<LocalToolOutcome>;
  /** Stops the running batch, lets go of held keys and removes the ink. */
  stop(): Promise<void>;
}

/** What the pill window shows; decides its size and focusability (`PillState` in the core). */
export type AgentPillState =
  | "input"
  | "notice"
  | "working"
  | "working_say"
  | "confirm"
  | "done"
  | "done_details";

/** A mark's text for the live region (`InkLine` in the core). */
export interface AgentInkLine {
  kind: "point" | "box" | "arrow" | "note";
  text: string;
}

/** What the agent said since the last pull and the texts of the marks standing now. */
export interface AgentPillMessages {
  says: string[];
  ink: AgentInkLine[];
}

/** What listening for a spoken task gave (`screen_agent::voice::Heard`). */
export type AgentVoiceHeard =
  | { kind: "text"; text: string }
  | { kind: "nothing" | "canceled" | "unavailable" | "microphone" | "busy" | "off" };

/** The agent pill window's link to the core (its capability `agent-pill`). */
export interface AgentPillBridge {
  /**
   * Switches the pill's size and focusability to `state`. `height` is how
   * tall the pill's content is (CSS px); the window grows to it within the
   * state's bounds, so nothing is cut off.
   */
  setState(state: AgentPillState, height?: number): Promise<void>;
  /**
   * Opens the pill for a new task, as the shortcut does (the main window's
   * „Nibdive starten“). `false` when the platform does not offer Nibdive.
   */
  open(): Promise<boolean>;
  /** Hides the pill; a running turn is stopped and the ink goes. */
  hide(): Promise<void>;
  /**
   * Listens for a spoken task until the person stops speaking; the words
   * are recognized on this PC with the installed dictation model and come
   * back only here. `auto`: the pill just opened (the person's setting
   * decides, else `off`).
   */
  listen(auto: boolean): Promise<AgentVoiceHeard>;
  /** Cancels the listening (Esc, typing). */
  cancelListening(): Promise<void>;
  /**
   * The name of the microphone it listens with (dictation's choice, or the
   * system default), `null` when there is none.
   */
  microphone(): Promise<string | null>;
  /** The microphone meter (0..1) while listening. Returns the unsubscribe. */
  onVoiceLevel(listener: (level: number) => void): () => void;
  /** Drains the `say` texts; the event that asks for it carries no payload. */
  messages(): Promise<AgentPillMessages>;
  /** Whether the first-use notice was read (the pill's only read of the local store). */
  noticeSeen(): Promise<boolean>;
  /** Remembers that the first-use notice was read (the pill's only write). */
  markNoticeSeen(): Promise<void>;
  /** Removes the ink and its window (the done state faded). */
  clearInk(): Promise<void>;
  /**
   * Marks, in the ink window, where the call waiting for the person's yes
   * would act (`args` of the `screen_act`): numbered crosshairs, so the
   * person sees the real targets and not only the model's words. `null`
   * removes the preview.
   */
  previewTargets(args: Record<string, unknown> | null): Promise<void>;
  /** The messages changed (`agent-pill:changed`). Returns the unsubscribe. */
  onChanged(listener: () => void): () => void;
  /** The shortcut brought the pill up again (`agent-pill:shown`). Returns the unsubscribe. */
  onShown(listener: () => void): () => void;
  /**
   * Ctrl+Alt+Y / Ctrl+Alt+N while a confirmation is pending. The core keeps
   * the answer; its event (`agent-pill:confirm-key`) carries nothing, and the
   * bridge pulls the answer (`agent_pill_confirm_key`) before it calls
   * `listener`, so an event another window emits approves nothing. Returns
   * the unsubscribe.
   */
  onConfirmKey(listener: (yes: boolean) => void): () => void;
  /**
   * The core stopped the agent itself (`agent-pill:stop`, no payload): the
   * person pressed Esc twice while a task runs, or the pill was hidden. The
   * pill ends the turn.
   * Returns the unsubscribe.
   */
  onStop(listener: () => void): () => void;
}

/** One mark in the ink window's CSS pixels (`InkItem` in the core). Texts are plain text. */
export type AgentInkItem =
  | { kind: "point"; x: number; y: number; label?: string }
  | { kind: "box"; x: number; y: number; w: number; h: number; label?: string }
  | { kind: "arrow"; x1: number; y1: number; x2: number; y2: number; label?: string }
  | { kind: "note"; x: number; y: number; text: string }
  /** A confirmation's preview: where action `n` would act. Not model text. */
  | { kind: "target"; x: number; y: number; n: number }
  | { kind: "target_arrow"; x1: number; y1: number; x2: number; y2: number; n: number };

/** The ink window's link to the core: it pulls the marks when told they changed. */
export interface AgentInkBridge {
  get(): Promise<{ items: AgentInkItem[] }>;
  /** The marks changed (`agent-ink:changed`, no payload). Returns the unsubscribe. */
  onChanged(listener: () => void): () => void;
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
  /** `boolean`; unset until asked: whether pseudonymous usage reports may be sent. */
  telemetry: "settings.telemetry",
  /**
   * `{answer, at, text_version}`: when the person agreed, declined or withdrew,
   * and which version of the consent text they saw (`ConsentRecord`).
   */
  telemetryConsent: "settings.telemetry_consent",
  /** `string`: the random installation id of the usage reports, while agreed. */
  telemetryId: "settings.telemetry_id",
  /** `number`, Unix milliseconds: when the last usage report went out. */
  telemetryLastSent: "settings.telemetry_last_sent",
  /** `boolean`, default off: Nibdive's shortcut (`pill::enabled`, `keys::DESKTOP_AGENT`). */
  desktopAgent: "settings.desktop_agent",
  /** `string`, one of `AGENT_SHORTCUTS` (`pill::SHORTCUTS`). */
  desktopAgentShortcut: "settings.desktop_agent_shortcut",
  /** `string`, an `OverlayPosition` (`keys::DESKTOP_AGENT_POSITION`). */
  desktopAgentPosition: "settings.desktop_agent_position",
  /**
   * `boolean`: the person read Nibdive's first-use notice. The pill reaches
   * it only through `agentPill.noticeSeen` / `markNoticeSeen` (it has no store access).
   */
  desktopAgentNoticeSeen: "ui.desktop_agent_notice_seen",
  /** Whether Nibdive's pill listens for a spoken task as it opens (off by default). */
  desktopAgentVoice: "settings.desktop_agent_voice",
  /** `Record<string, Draft>`: answers typed and not handed in yet, by id (`app/drafts.tsx`). */
  drafts: "ui.drafts",
} as const;

/** What the core's background poller, toasts and tray tell the UI. */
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
  /**
   * Tells the core whether something is unsaved. Then „Beenden“ in the tray
   * asks (`onQuitRequested`) instead of ending the app. Called again as the
   * answer to that question; the core does not wait for a view that is silent.
   */
  setUnsaved(unsaved: boolean): Promise<void>;
  /** „Beenden“ in the tray, while something is unsaved. Returns the unsubscribe. */
  onQuitRequested(listener: () => void): () => void;
  /** Ends the app. */
  quit(): Promise<void>;
}

export interface PlatformBridge {
  readonly kind: "tauri" | "browser";
  appInfo(): Promise<AppInfo>;
  /** Raw fetch to the platform; wrap it with `createHttp`. */
  readonly fetch: FetchLike;
  readonly auth: AuthBridge;
  readonly instance: InstanceBridge;
  readonly files: FilesBridge;
  /** Input and output folders for tools that take files. */
  readonly toolFolders: ToolFoldersBridge;
  /** Text files the editor opens and saves back. */
  readonly documents: DocumentsBridge;
  readonly folders: FoldersBridge;
  /** Nibdive's hands (`computer_use`). */
  readonly screen: ScreenBridge;
  /** The agent pill window's link to the core. */
  readonly agentPill: AgentPillBridge;
  /** The agent ink window's link to the core. */
  readonly agentInk: AgentInkBridge;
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
  readonly autostart: AutostartBridge;
  /** Opens a URL in the default browser. */
  openExternal(url: string): Promise<void>;
  /** Opens the license texts the installer carries, in the person's text editor. */
  openNotices(): Promise<void>;
}
