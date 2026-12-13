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
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import type {
  AppInfo,
  InstanceCandidate,
  LocalFolderGrant,
  LocalToolOutcome,
  PlatformBridge,
  SavedFile,
  SaveTarget,
} from "./bridge";

/** Command names exposed by the Rust core; keep in sync with `src-tauri/src/commands.rs`. */
export const COMMANDS = {
  appInfo: "app_info",
  instanceProbe: "instance_probe",
  instanceSelect: "instance_select",
  accessToken: "auth_access_token",
  refresh: "auth_refresh",
  hasSession: "auth_has_session",
  signIn: "auth_sign_in",
  signOut: "auth_sign_out",
  openExternal: "open_external",
  saveChoose: "save_choose",
  saveWrite: "save_write",
  saveReveal: "save_reveal",
  folderAdd: "folder_add",
  folderList: "folder_list",
  folderRemove: "folder_remove",
  folderExecute: "folder_execute",
  folderReadText: "folder_read_text",
} as const;

/** Carries the save token next to the raw bytes; see `SAVE_TOKEN_HEADER` in commands.rs. */
const SAVE_TOKEN_HEADER = "x-save-token";

export function createTauriBridge(): PlatformBridge {
  let info: Promise<AppInfo> | undefined;
  return {
    kind: "tauri",
    appInfo: () => {
      info ??= invoke<AppInfo>(COMMANDS.appInfo);
      return info;
    },
    fetch: (request) => tauriFetch(request),
    auth: {
      getAccessToken: () => invoke<string | null>(COMMANDS.accessToken),
      refreshAccessToken: () => invoke<string | null>(COMMANDS.refresh),
      hasSession: () => invoke<boolean>(COMMANDS.hasSession),
      signIn: () => invoke<void>(COMMANDS.signIn),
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
    // The core runs the tool and posts the answer itself: a read file's
    // bytes never pass through the web view.
    folders: {
      add: (writable) => invoke<LocalFolderGrant | null>(COMMANDS.folderAdd, { writable }),
      list: () => invoke<LocalFolderGrant[]>(COMMANDS.folderList),
      remove: (grant) => invoke<void>(COMMANDS.folderRemove, { grant }),
      execute: (request) => invoke<LocalToolOutcome>(COMMANDS.folderExecute, { request }),
      readText: (grant, path) => invoke<string | null>(COMMANDS.folderReadText, { grant, path }),
    },
    openExternal: (url) => invoke<void>(COMMANDS.openExternal, { url }),
  };
}
