/**
 * The bridge inside the Tauri app.
 *
 * Tokens: the refresh token never enters the web view. It lives in the
 * Windows Credential Manager and only the Rust core reads it; the UI asks
 * for a short-lived access token (see `src-tauri/src/auth/`).
 *
 * HTTP: requests go through Tauri's HTTP plugin, so the platform needs no
 * CORS setup for the app. The core allows exactly the chosen instance
 * (`src-tauri/src/lib.rs`); checking a new address happens in the core too.
 */
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import type {
  AgentInkItem,
  AgentPillMessages,
  AgentVoiceHeard,
  AppInfo,
  InstanceCandidate,
  LearningTimer,
  LearningTimerTick,
  LocalFolderGrant,
  LocalToolOutcome,
  OpenedDocument,
  PlatformBridge,
  SavedDocument,
  SavedFile,
  SaveTarget,
  ToolFolder,
  ToolFolderListing,
  ToolFolderRelation,
  UpdateInfo,
  UpdateProgress,
} from "./bridge";
import { createTauriDictation, MAIN_WINDOW, subscribeEvent } from "./tauriDictation";
import { createTauriMeetings } from "./tauriMeetings";

/**
 * Command names exposed by the Rust core; keep in sync with
 * `src-tauri/src/commands.rs` and `COMMANDS` in `src-tauri/build.rs` (the
 * app manifest), whose `allow-*` permissions `capabilities/default.json`
 * grants to the main window.
 * Dictation's and the meeting recorder's commands are in
 * `DICTATION_COMMANDS` and `MEETING_COMMANDS`.
 */
export const COMMANDS = {
  appInfo: "app_info",
  appSetUnsaved: "app_set_unsaved",
  appQuit: "app_quit",
  updateCheck: "update_check",
  updateDownload: "update_download",
  updateInstall: "update_install",
  autostartGet: "autostart_get",
  autostartSet: "autostart_set",
  instanceProbe: "instance_probe",
  instanceSelect: "instance_select",
  accessToken: "auth_access_token",
  refresh: "auth_refresh",
  hasSession: "auth_has_session",
  signIn: "auth_sign_in",
  cancelSignIn: "auth_sign_in_cancel",
  signOut: "auth_sign_out",
  openExternal: "open_external",
  openNotices: "notices_open",
  saveChoose: "save_choose",
  saveWrite: "save_write",
  saveReveal: "save_reveal",
  toolFolderPick: "tool_folder_pick",
  toolFolderRemembered: "tool_folder_remembered",
  toolFolderList: "tool_folder_list",
  toolFolderRead: "tool_folder_read",
  toolFolderRelation: "tool_folder_relation",
  toolFolderTarget: "tool_folder_target",
  toolFolderOpen: "tool_folder_open",
  documentOpen: "document_open",
  documentSave: "document_save",
  documentSaveAs: "document_save_as",
  documentClose: "document_close",
  folderAdd: "folder_add",
  folderList: "folder_list",
  folderGrantsReset: "folder_grants_reset",
  folderRemove: "folder_remove",
  folderExecute: "folder_execute",
  folderReadText: "folder_read_text",
  timerStart: "timer_start",
  timerPause: "timer_pause",
  timerResume: "timer_resume",
  timerStop: "timer_stop",
  timerState: "timer_state",
  storeGet: "store_get",
  storeSet: "store_set",
  inboxUnreadCount: "inbox_unread_count",
  inboxSetUnread: "inbox_set_unread",
  /** The quick bar's window only (`capabilities/quick-bar.json`, `src/platform/quickBar.ts`). */
  quickBarClipboard: "quick_bar_clipboard",
  /** Nibdive (`src-tauri/src/screen_agent/`); granted to the agent pill (`agent-pill.json`). */
  screenExecute: "screen_execute",
  screenStop: "screen_stop",
  /** The main window only: opens the pill for a new task. */
  agentPillOpen: "agent_pill_open",
  agentPillSetState: "agent_pill_set_state",
  agentPillHide: "agent_pill_hide",
  agentPillListen: "agent_pill_listen",
  agentPillListenCancel: "agent_pill_listen_cancel",
  agentPillMicrophone: "agent_pill_microphone",
  agentPillMessages: "agent_pill_messages",
  agentPillConfirmKey: "agent_pill_confirm_key",
  agentPillNoticeSeen: "agent_pill_notice_seen",
  agentPillMarkNoticeSeen: "agent_pill_mark_notice_seen",
  agentInkClear: "agent_ink_clear",
  agentInkPreview: "agent_ink_preview",
  /** The agent ink window only (`capabilities/agent-ink.json`). */
  agentInkGet: "agent_ink_get",
  /** Nib's desktop window only (`capabilities/nib-pet.json`, `src/platform/nibPet.ts`). */
  nibPetIdleSeconds: "nib_pet_idle_seconds",
  nibPetStatus: "nib_pet_status",
  nibPetOpen: "nib_pet_open",
  nibPetStep: "nib_pet_step",
  nibPetHide: "nib_pet_hide",
  nibPetBubble: "nib_pet_bubble",
  nibPetBubbleDismiss: "nib_pet_bubble_dismiss",
  nibPetBubbleAct: "nib_pet_bubble_act",
  nibPetExpand: "nib_pet_expand",
  nibTimerStart: "nib_timer_start",
  nibTimerPause: "nib_timer_pause",
  nibTimerResume: "nib_timer_resume",
  nibTimerStop: "nib_timer_stop",
} as const;

/** Events the core emits; keep in sync with `TICK_EVENT` / `STATE_EVENT` in `src-tauri/src/timer.rs`. */
export const EVENTS = {
  timerTick: "timer://tick",
  timerState: "timer://state",
  /** `UNREAD_EVENT` in `src-tauri/src/poller.rs`. */
  inboxUnread: "inbox://unread",
  /** `NAVIGATE_EVENT` in `src-tauri/src/notify.rs`. */
  navigate: "app://navigate",
  /** `REQUESTED_EVENT` in `src-tauri/src/quit.rs`. */
  quitRequested: "app://quit-requested",
  /** `AVAILABLE_EVENT` / `PROGRESS_EVENT` in `src-tauri/src/updater.rs`. */
  updateAvailable: "update://available",
  updateProgress: "update://progress",
  /** `CHANGED_EVENT`, `SHOWN_EVENT`, `CONFIRM_KEY_EVENT` in `screen_agent/pill.rs`; to the pill only. */
  agentPillChanged: "agent-pill:changed",
  agentPillShown: "agent-pill:shown",
  agentPillConfirmKey: "agent-pill:confirm-key",
  agentPillStop: "agent-pill:stop",
  /** `LEVEL_EVENT` in `screen_agent/voice.rs`: the meter while the pill listens. */
  agentPillVoiceLevel: "agent-pill:voice-level",
  /** `INK_EVENT` in `screen_agent/ink.rs`; to the ink window only. */
  agentInkChanged: "agent-ink:changed",
} as const;

/** Window labels: `PILL_WINDOW` and `INK_WINDOW` in `src-tauri/src/screen_agent/`. */
const PILL_WINDOW = "agent-pill";
const INK_WINDOW = "agent-ink";

/**
 * `listen` is async; this hands back a plain unsubscribe that also works
 * before it settled. The core emits these events to the main window only.
 */
function subscribe<T>(event: string, listener: (payload: T) => void): () => void {
  let stopped = false;
  let unlisten: UnlistenFn | undefined;
  void listen<T>(event, (e) => listener(e.payload), { target: MAIN_WINDOW })
    .then((stop) => {
      if (stopped) stop();
      else unlisten = stop;
    })
    .catch((error: unknown) => console.warn(`cannot listen to ${event}`, error));
  return () => {
    stopped = true;
    unlisten?.();
  };
}

/** Carries the save token next to the raw bytes; see `SAVE_TOKEN_HEADER` in commands.rs. */
const SAVE_TOKEN_HEADER = "x-save-token";

export function createTauriBridge(): PlatformBridge {
  let info: Promise<AppInfo> | undefined;
  return {
    kind: "tauri",
    appInfo: () => {
      // A failed read is not kept: the next call asks again.
      info ??= invoke<AppInfo>(COMMANDS.appInfo).catch((error: unknown) => {
        info = undefined;
        throw error;
      });
      return info;
    },
    fetch: (request) => tauriFetch(request),
    auth: {
      getAccessToken: () => invoke<string | null>(COMMANDS.accessToken),
      refreshAccessToken: () => invoke<string | null>(COMMANDS.refresh),
      hasSession: () => invoke<boolean>(COMMANDS.hasSession),
      signIn: () => invoke<void>(COMMANDS.signIn),
      cancelSignIn: () => invoke<void>(COMMANDS.cancelSignIn),
      signOut: () => invoke<void>(COMMANDS.signOut),
    },
    instance: {
      probe: (address) => invoke<InstanceCandidate>(COMMANDS.instanceProbe, { url: address }),
      select: (address) => invoke<void>(COMMANDS.instanceSelect, { url: address }),
    },
    files: {
      chooseSaveTarget: (suggestedName, formats) =>
        invoke<SaveTarget | null>(COMMANDS.saveChoose, { suggestedName, formats }),
      // Raw bytes, not JSON: results can be megabytes of .docx or .pdf.
      write: (target, bytes) =>
        invoke<SavedFile>(COMMANDS.saveWrite, bytes, {
          headers: { [SAVE_TOKEN_HEADER]: target.token },
        }),
      reveal: (file) => invoke<void>(COMMANDS.saveReveal, { id: file.id }),
    },
    toolFolders: {
      pick: (toolId, role, title) =>
        invoke<ToolFolder | null>(COMMANDS.toolFolderPick, { toolId, role, title }),
      remembered: (toolId) =>
        invoke<{ input: ToolFolder | null; output: ToolFolder | null }>(
          COMMANDS.toolFolderRemembered,
          { toolId },
        ),
      list: (folder, { recursive, extensions }) =>
        invoke<ToolFolderListing>(COMMANDS.toolFolderList, {
          token: folder.token,
          recursive,
          extensions,
        }),
      // A raw response: a PDF can be megabytes.
      read: async (folder, path) =>
        new Uint8Array(
          await invoke<ArrayBuffer>(COMMANDS.toolFolderRead, { token: folder.token, path }),
        ),
      relation: (input, output) =>
        invoke<ToolFolderRelation>(COMMANDS.toolFolderRelation, {
          input: input.token,
          output: output.token,
        }),
      target: (output, fileName) =>
        invoke<SaveTarget>(COMMANDS.toolFolderTarget, { token: output.token, fileName }),
      open: (folder) => invoke<void>(COMMANDS.toolFolderOpen, { token: folder.token }),
    },
    documents: {
      open: (filterLabel) => invoke<OpenedDocument | null>(COMMANDS.documentOpen, { filterLabel }),
      save: (handle, text, expectedStamp) =>
        invoke<SavedDocument>(COMMANDS.documentSave, { handle, text, expectedStamp }),
      saveAs: (suggestedName, formats, text, like, others) =>
        invoke<SavedDocument | null>(COMMANDS.documentSaveAs, {
          suggestedName,
          formats,
          text,
          like,
          others,
        }),
      close: (handle) => invoke<void>(COMMANDS.documentClose, { handle }),
    },
    // The core runs the tool and posts the answer itself: a read file's
    // bytes never pass through the web view.
    folders: {
      add: (writable) => invoke<LocalFolderGrant | null>(COMMANDS.folderAdd, { writable }),
      list: () => invoke<LocalFolderGrant[]>(COMMANDS.folderList),
      grantsWereReset: () => invoke<boolean>(COMMANDS.folderGrantsReset),
      remove: (grant) => invoke<void>(COMMANDS.folderRemove, { grant }),
      execute: (request) => invoke<LocalToolOutcome>(COMMANDS.folderExecute, { request }),
      readText: (grant, path) => invoke<string | null>(COMMANDS.folderReadText, { grant, path }),
    },
    // The core executes a `screen_act` and answers the platform itself; no frame reaches the web view.
    screen: {
      execute: (request) => invoke<LocalToolOutcome>(COMMANDS.screenExecute, { request }),
      stop: () => invoke<void>(COMMANDS.screenStop),
    },
    agentPill: {
      setState: (state, height) =>
        invoke<void>(COMMANDS.agentPillSetState, { state, height: height ?? null }),
      open: () => invoke<boolean>(COMMANDS.agentPillOpen),
      hide: () => invoke<void>(COMMANDS.agentPillHide),
      listen: (auto) => invoke<AgentVoiceHeard>(COMMANDS.agentPillListen, { auto }),
      cancelListening: () => invoke<void>(COMMANDS.agentPillListenCancel),
      microphone: () => invoke<string | null>(COMMANDS.agentPillMicrophone),
      onVoiceLevel: (listener) =>
        subscribeEvent<number>(
          EVENTS.agentPillVoiceLevel,
          (level) => {
            if (typeof level === "number") listener(level);
          },
          PILL_WINDOW,
        ),
      messages: () => invoke<AgentPillMessages>(COMMANDS.agentPillMessages),
      noticeSeen: () => invoke<boolean>(COMMANDS.agentPillNoticeSeen),
      markNoticeSeen: () => invoke<void>(COMMANDS.agentPillMarkNoticeSeen),
      clearInk: () => invoke<void>(COMMANDS.agentInkClear),
      previewTargets: (args) => invoke<void>(COMMANDS.agentInkPreview, { args }),
      onChanged: (listener) =>
        subscribeEvent<unknown>(EVENTS.agentPillChanged, () => listener(), PILL_WINDOW),
      onShown: (listener) =>
        subscribeEvent<unknown>(EVENTS.agentPillShown, () => listener(), PILL_WINDOW),
      onStop: (listener) =>
        subscribeEvent<unknown>(EVENTS.agentPillStop, () => listener(), PILL_WINDOW),
      // The event only says "look": the answer comes from the core, which
      // recorded the key press, so an emitted event alone approves nothing.
      onConfirmKey: (listener) =>
        subscribeEvent<unknown>(
          EVENTS.agentPillConfirmKey,
          () => {
            void invoke<boolean | null>(COMMANDS.agentPillConfirmKey)
              .then((answer) => {
                if (typeof answer === "boolean") listener(answer);
              })
              .catch(() => {});
          },
          PILL_WINDOW,
        ),
    },
    agentInk: {
      get: () => invoke<{ items: AgentInkItem[] }>(COMMANDS.agentInkGet),
      onChanged: (listener) =>
        subscribeEvent<unknown>(EVENTS.agentInkChanged, () => listener(), INK_WINDOW),
    },
    // The core owns the timer: it keeps counting with the window closed.
    dictation: createTauriDictation(),
    // The recorder lives in the core; the audio never enters the web view.
    meetings: createTauriMeetings(),
    timer: {
      state: () => invoke<LearningTimer | null>(COMMANDS.timerState),
      start: ({ label, minutes, project }) =>
        invoke<LearningTimer | null>(COMMANDS.timerStart, {
          label,
          minutes,
          project: project ?? null,
        }),
      pause: () => invoke<LearningTimer | null>(COMMANDS.timerPause),
      resume: () => invoke<LearningTimer | null>(COMMANDS.timerResume),
      stop: () => invoke<LearningTimer | null>(COMMANDS.timerStop),
      onChange: (listener) => subscribe<LearningTimer | null>(EVENTS.timerState, listener),
      onTick: (listener) => subscribe<LearningTimerTick>(EVENTS.timerTick, listener),
    },
    // Toasts come from the core only, with its own texts; the web view cannot raise one.
    store: {
      get: (key) => invoke<unknown>(COMMANDS.storeGet, { key }),
      set: (key, value) => invoke<void>(COMMANDS.storeSet, { key, value: value ?? null }),
    },
    events: {
      unreadCount: () => invoke<number | null>(COMMANDS.inboxUnreadCount),
      onUnreadCount: (listener) =>
        subscribe<{ count: number | null }>(EVENTS.inboxUnread, (p) => listener(p.count)),
      setUnreadCount: (count) => invoke<void>(COMMANDS.inboxSetUnread, { count }),
      onNavigate: (listener) =>
        subscribe<{ route: string }>(EVENTS.navigate, (p) => listener(p.route)),
      setUnsaved: (unsaved) => invoke<void>(COMMANDS.appSetUnsaved, { unsaved }),
      onQuitRequested: (listener) => subscribe<null>(EVENTS.quitRequested, () => listener()),
      quit: () => invoke<void>(COMMANDS.appQuit),
    },
    // The core checks the signature and runs the installer; no `updater:*` permission here.
    updates: {
      check: () => invoke<UpdateInfo | null>(COMMANDS.updateCheck),
      download: () => invoke<void>(COMMANDS.updateDownload),
      install: () => invoke<void>(COMMANDS.updateInstall),
      onProgress: (listener) => subscribe<UpdateProgress>(EVENTS.updateProgress, listener),
      onAvailable: (listener) =>
        subscribe<{ version: string }>(EVENTS.updateAvailable, (p) => listener(p.version)),
    },
    autostart: {
      isOn: () => invoke<boolean>(COMMANDS.autostartGet),
      set: (on) => invoke<void>(COMMANDS.autostartSet, { on }),
    },
    openExternal: (url) => invoke<void>(COMMANDS.openExternal, { url }),
    openNotices: () => invoke<void>(COMMANDS.openNotices),
  };
}
