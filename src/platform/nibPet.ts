/**
 * Nib's desktop window's only link to the core (`src-tauri/src/nib_pet.rs`):
 * its status (read once, then `nib-pet://status`, emitted to this window by
 * name), its speech bubble (`nib-pet://bubble` says that one came; the
 * window reads it by command), Nib's timer (`src-tauri/src/nib_timer.rs`),
 * the commands its capability (`nib-pet`) grants and dragging its own
 * window. Outside the app (mock mode, tests) a quiet stand-in: never idle,
 * nothing to report, nowhere to walk, and a timer that does nothing.
 */
import { invoke, isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { COMMANDS } from "./tauri";
import { subscribeEvent } from "./tauriDictation";

/** `PET_WINDOW` in `src-tauri/src/nib_pet.rs`. */
export const NIB_PET_WINDOW = "nib-pet";
/** `STATUS_EVENT` in `src-tauri/src/nib_pet.rs`. */
const STATUS_EVENT = "nib-pet://status";
/** `BUBBLE_EVENT` in `src-tauri/src/nib_pet.rs`: `{id, kind}` or `null`. */
const BUBBLE_EVENT = "nib-pet://bubble";

/** A countdown while it runs or is paused; `remainingSeconds` as of this status. */
export interface NibPetCountdown {
  paused: boolean;
  remainingSeconds: number;
}

/** `PetStatus` in `src-tauri/src/nib_pet.rs`: counts, flags and a skin slug. */
export interface NibPetStatus {
  unread: number;
  /** A Lerneinheit that runs or is paused. */
  focus: NibPetCountdown | null;
  /** Grow while the app runs; the window cheers when one grows. */
  sessionsDone: number;
  runsFinished: number;
  lastRunFailed: boolean;
  listening: boolean;
  /** A skin the app has sprites for; `null` is the standard Nib. */
  skin: string | null;
  /** Whether Nib may walk now and then. */
  wander: boolean;
  /** Nib's own timer while it runs or is paused; once done, a bubble says it. */
  timer: NibPetCountdown | null;
}

/**
 * `BubbleView` in `src-tauri/src/nib_pet.rs`: what Nib says. `kind` is an
 * open set (`timer_done`, `timer_running`, `reminder`, …); an unknown one
 * shows its `text`, or nothing. `action` says that a click opens something
 * in the main window; the core keeps where.
 */
export interface NibPetBubble {
  id: number;
  kind: string;
  /** Shown as is (e.g. an appointment's title); `null`: worded from `kind`. */
  text: string | null;
  minutes: number | null;
  action: boolean;
  /** Stays until closed; otherwise it goes after a while. */
  sticky: boolean;
}

/** `MINUTES_MIN`/`MINUTES_MAX` in `src-tauri/src/nib_timer.rs`. */
export const NIB_TIMER_MINUTES = { min: 1, max: 240 } as const;

export const QUIET_STATUS: NibPetStatus = {
  unread: 0,
  focus: null,
  sessionsDone: 0,
  runsFinished: 0,
  lastRunFailed: false,
  listening: false,
  skin: null,
  wander: true,
  timer: null,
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
  /** The bubble Nib shows now, if any. */
  bubble(): Promise<NibPetBubble | null>;
  /** Called when a bubble comes (then read it with `bubble()`) or goes (`null`). */
  onBubble(listener: (signal: { id: number; kind: string } | null) => void): () => void;
  /** Closes the bubble (×, Escape, or its time ran out). */
  dismissBubble(id: number): Promise<void>;
  /** The bubble's action: the core opens it in the main window. */
  actOnBubble(id: number): Promise<void>;
  /**
   * Grows the window for a bubble or the menu, or shrinks it back. Answers
   * how far (px) Nib now sits right of the window's middle.
   */
  expand(expanded: boolean): Promise<number>;
  timerStart(minutes: number): Promise<void>;
  timerPause(): Promise<void>;
  timerResume(): Promise<void>;
  timerStop(): Promise<void>;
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
      bubble: () => Promise.resolve(null),
      onBubble: () => () => {},
      dismissBubble: () => Promise.resolve(),
      actOnBubble: () => Promise.resolve(),
      expand: () => Promise.resolve(0),
      timerStart: () => Promise.resolve(),
      timerPause: () => Promise.resolve(),
      timerResume: () => Promise.resolve(),
      timerStop: () => Promise.resolve(),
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
    bubble: () => invoke<NibPetBubble | null>(COMMANDS.nibPetBubble),
    onBubble: (listener) =>
      subscribeEvent<{ id: number; kind: string } | null>(BUBBLE_EVENT, listener, NIB_PET_WINDOW),
    dismissBubble: (id) => invoke<void>(COMMANDS.nibPetBubbleDismiss, { id }),
    actOnBubble: (id) => invoke<void>(COMMANDS.nibPetBubbleAct, { id }),
    expand: (expanded) => invoke<number>(COMMANDS.nibPetExpand, { expanded }),
    timerStart: (minutes) => invoke<void>(COMMANDS.nibTimerStart, { minutes }),
    timerPause: () => invoke<void>(COMMANDS.nibTimerPause),
    timerResume: () => invoke<void>(COMMANDS.nibTimerResume),
    timerStop: () => invoke<void>(COMMANDS.nibTimerStop),
  };
}
