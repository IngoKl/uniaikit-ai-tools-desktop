/**
 * Nib's desktop window's only link to the core (`src-tauri/src/nib_pet.rs`):
 * its status (read once, then `nib-pet://status`, emitted to this window by
 * name), the commands its capability (`nib-pet`) grants and dragging its own
 * window. Outside the app (mock mode, tests) a quiet stand-in: never idle,
 * nothing to report, and nowhere to walk.
 */
import { invoke, isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { COMMANDS } from "./tauri";
import { subscribeEvent } from "./tauriDictation";

/** `PET_WINDOW` in `src-tauri/src/nib_pet.rs`. */
export const NIB_PET_WINDOW = "nib-pet";
/** `STATUS_EVENT` in `src-tauri/src/nib_pet.rs`. */
const STATUS_EVENT = "nib-pet://status";

/** `PetStatus` in `src-tauri/src/nib_pet.rs`: counts, flags and a skin slug. */
export interface NibPetStatus {
  unread: number;
  /** A Lerneinheit that runs or is paused; `remainingSeconds` as of this status. */
  focus: { paused: boolean; remainingSeconds: number } | null;
  /** Grow while the app runs; the window cheers when one grows. */
  sessionsDone: number;
  runsFinished: number;
  lastRunFailed: boolean;
  listening: boolean;
  /** A skin the app has sprites for; `null` is the standard Nib. */
  skin: string | null;
  /** Whether Nib may walk now and then. */
  wander: boolean;
}

export const QUIET_STATUS: NibPetStatus = {
  unread: 0,
  focus: null,
  sessionsDone: 0,
  runsFinished: 0,
  lastRunFailed: false,
  listening: false,
  skin: null,
  wander: true,
};

/** What a click may open in the main window; the core picks the route. */
export type NibPetTarget = "chat" | "inbox" | "result";

export interface NibPetBridge {
  /** Seconds since the mouse cursor last moved anywhere on the PC. */
  idleSeconds(): Promise<number>;
  status(): Promise<NibPetStatus>;
  onStatus(listener: (status: NibPetStatus) => void): () => void;
  /** Shows the main window with Nib's chat, the inbox or the newest result. */
  open(target: NibPetTarget): Promise<void>;
  /** Moves the window `dx` logical pixels along its row; `false` at the edge. */
  step(dx: number): Promise<boolean>;
  /** Turns the desktop window off (its setting too) and closes it. */
  hide(): Promise<void>;
  /** Starts moving the window with the pressed mouse button. */
  startDragging(): Promise<void>;
}

export function createNibPetBridge(): NibPetBridge {
  if (!isTauri()) {
    return {
      idleSeconds: () => Promise.resolve(0),
      status: () => Promise.resolve(QUIET_STATUS),
      onStatus: () => () => {},
      open: () => Promise.resolve(),
      step: () => Promise.resolve(false),
      hide: () => Promise.resolve(),
      startDragging: () => Promise.resolve(),
    };
  }
  return {
    idleSeconds: () => invoke<number>(COMMANDS.nibPetIdleSeconds),
    status: () => invoke<NibPetStatus>(COMMANDS.nibPetStatus),
    onStatus: (listener) => subscribeEvent<NibPetStatus>(STATUS_EVENT, listener, NIB_PET_WINDOW),
    open: (target) => invoke<void>(COMMANDS.nibPetOpen, { target }),
    step: (dx) => invoke<boolean>(COMMANDS.nibPetStep, { dx }),
    hide: () => invoke<void>(COMMANDS.nibPetHide),
    startDragging: () => getCurrentWindow().startDragging(),
  };
}
