/**
 * Nib on the desktop (`nib-pet.html`, `src-tauri/src/nib_pet.rs`): the
 * mascot in a small transparent window.
 *
 * - Mood follows how long the PC has been quiet; a click (or Enter, Space,
 *   Arrow Down) opens Nib's menu (`NibMenu`: the chat and Nib's timer), a
 *   double click opens Nib's chat, dragging moves the window, stroking it
 *   back and forth pets it (hearts), the small button hides it.
 * - Nib's timer (`src-tauri/src/nib_timer.rs`) shows as a small countdown;
 *   the core says when it ends, through the speech bubble.
 * - The speech bubble (`SpeechBubble`) shows what the core says
 *   (`nib-pet://bubble`, read by command) before Nib's own remarks. It goes
 *   after a while unless it waits for the person (`sticky`); × or Escape
 *   closes it. While a bubble, the menu or the timer form shows, the core
 *   grows the window (`expand`) and keeps Nib on its spot. Nothing here
 *   takes the focus from other apps.
 * - It reacts to the core's status (`NibPetStatus`): it cheers when a tool
 *   run finishes (puzzled when it failed) with a bubble that opens the
 *   result, holds an envelope while messages are unread, sits still with a
 *   countdown during a Lerneinheit (no bubbles then but the session's end)
 *   and leans in while dictation listens.
 * - Now and then it walks a few steps along its row, unless the person
 *   turned that off, motion is reduced, or something else is going on.
 */
import { Button, makeStyles, mergeClasses, tokens } from "@fluentui/react-components";
import { DismissRegular, MailRegular, MicRegular } from "@fluentui/react-icons";
import { type PointerEvent, useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type {
  NibPetBridge,
  NibPetBubble,
  NibPetCountdown,
  NibPetStatus,
  NibPetTarget,
} from "@/platform/nibPet";
import { clock, IDLE_POLL_MS, moodForIdle, type NibMood, POKE_MS, spritesFor } from "./mood";
import { NibMenu, TimerForm } from "./NibMenu";
import { PettingDetector } from "./petting";
import { bubbleText, SpeechBubble } from "./SpeechBubble";

/** Pointer travel (px) before a press becomes a drag. */
const DRAG_THRESHOLD = 4;
/** How long a bubble that does not wait for the person stays. */
export const BUBBLE_MS = 8000;
/** Nib's stage: its size and its distance from the window's bottom. */
const STAGE_PX = 112;
const CHEER_MS = 1400;
const PUZZLED_MS = 2600;
const PET_MS = 1800;
/** A walk: steps of `STEP_PX` every `STEP_MS`, between `WALK_STEPS` long. */
const STEP_PX = 3;
const STEP_MS = 50;
const WALK_STEPS: [number, number] = [30, 80];
/** The pause before the next walk. */
export const WALK_EVERY_MS: [number, number] = [40_000, 110_000];
const HEARTS = [12, 30, 50, 68, 84];

type Reaction = { kind: "poke" | "cheer" | "puzzled" | "pet"; id: number };
type Bubble = { text: string; target: NibPetTarget | null; id: number };

const between = ([low, high]: [number, number]) => low + Math.random() * (high - low);

/** Seconds left of a countdown received at `at` (ms), as of `now`. */
function remainingOf(countdown: NibPetCountdown | null, at: number, now: number): number {
  if (countdown === null) return 0;
  if (countdown.paused) return countdown.remainingSeconds;
  return Math.max(0, countdown.remainingSeconds - Math.floor((now - at) / 1000));
}

function usePrefersReducedMotion(): boolean {
  const query = "(prefers-reduced-motion: reduce)";
  const [reduced, setReduced] = useState(() => window.matchMedia?.(query).matches ?? false);
  useEffect(() => {
    const list = window.matchMedia?.(query);
    if (list === undefined) return;
    const change = () => setReduced(list.matches);
    list.addEventListener("change", change);
    return () => list.removeEventListener("change", change);
  }, []);
  return reduced;
}

const hop = {
  "0%": { transform: "translateY(0) rotate(0)" },
  "30%": { transform: "translateY(-10px) rotate(-6deg)" },
  "60%": { transform: "translateY(0) rotate(4deg)" },
  "100%": { transform: "translateY(0) rotate(0)" },
};

const useStyles = makeStyles({
  root: {
    position: "relative",
    width: "100%",
    height: "100%",
    backgroundColor: "transparent",
    userSelect: "none",
    overflow: "hidden",
  },
  // Above Nib, growing upward; the window grows while something shows.
  bubbleArea: {
    position: "absolute",
    bottom: `${STAGE_PX + 10}px`,
    left: "6px",
    right: "6px",
    maxHeight: `calc(100% - ${STAGE_PX + 14}px)`,
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "flex-end",
    // `display: flex` would beat the browser's `[hidden] { display: none }`.
    "&[hidden]": { display: "none" },
  },
  stage: {
    position: "absolute",
    bottom: 0,
    left: "50%",
    marginLeft: `-${STAGE_PX / 2}px`,
    width: `${STAGE_PX}px`,
    height: `${STAGE_PX}px`,
  },
  pet: {
    width: "100%",
    height: "100%",
    padding: 0,
    border: "none",
    borderRadius: tokens.borderRadiusCircular,
    backgroundColor: "transparent",
    cursor: "grab",
    ":focus-visible": {
      outline: `${tokens.strokeWidthThick} solid ${tokens.colorStrokeFocus2}`,
    },
  },
  facing: { width: "100%", height: "100%" },
  mirrored: { transform: "scaleX(-1)" },
  sprite: {
    display: "block",
    width: "100%",
    height: "100%",
    pointerEvents: "none",
    filter: `drop-shadow(0 2px 3px ${tokens.colorNeutralShadowKey})`,
  },
  bob: {
    animationName: {
      "0%": { transform: "translateY(0)" },
      "50%": { transform: "translateY(-4px)" },
      "100%": { transform: "translateY(0)" },
    },
    animationDuration: "2.4s",
    animationIterationCount: "infinite",
    animationTimingFunction: "ease-in-out",
  },
  breathe: {
    animationName: {
      "0%": { transform: "scale(1, 1)" },
      "50%": { transform: "scale(1.03, 0.97)" },
      "100%": { transform: "scale(1, 1)" },
    },
    animationDuration: "4s",
    animationIterationCount: "infinite",
    animationTimingFunction: "ease-in-out",
    transformOrigin: "50% 85%",
  },
  hop: {
    animationName: hop,
    animationDuration: "0.5s",
    animationIterationCount: 1,
    animationTimingFunction: "ease-out",
  },
  cheer: {
    animationName: hop,
    animationDuration: "0.45s",
    animationIterationCount: 3,
    animationTimingFunction: "ease-out",
  },
  waddle: {
    animationName: {
      "0%": { transform: "translateY(0) rotate(-4deg)" },
      "50%": { transform: "translateY(-3px) rotate(0)" },
      "100%": { transform: "translateY(0) rotate(4deg)" },
    },
    animationDuration: "0.3s",
    animationIterationCount: "infinite",
    animationDirection: "alternate",
    animationTimingFunction: "ease-in-out",
  },
  lean: {
    transform: "rotate(-8deg)",
    transformOrigin: "50% 90%",
    transitionProperty: "transform",
    transitionDuration: tokens.durationNormal,
  },
  reduced: {
    "@media (prefers-reduced-motion: reduce)": { animationName: "none", transitionDuration: "0s" },
  },
  envelope: {
    position: "absolute",
    top: "2px",
    left: "-6px",
    minWidth: "auto",
    boxShadow: tokens.shadow4,
  },
  mic: {
    position: "absolute",
    top: "30px",
    left: "-6px",
    width: "28px",
    height: "28px",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    borderRadius: tokens.borderRadiusCircular,
    backgroundColor: tokens.colorBrandBackground,
    color: tokens.colorNeutralForegroundOnBrand,
    boxShadow: tokens.shadow4,
    fontSize: "16px",
  },
  nibTimer: {
    position: "absolute",
    top: "6px",
    right: "-10px",
    padding: `0 ${tokens.spacingHorizontalS}`,
    borderRadius: tokens.borderRadiusCircular,
    border: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
    backgroundColor: tokens.colorNeutralBackground1,
    color: tokens.colorNeutralForeground1,
    boxShadow: tokens.shadow4,
    fontFamily: tokens.fontFamilyNumeric,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase300,
    fontVariantNumeric: "tabular-nums",
  },
  nibTimerPaused: { color: tokens.colorNeutralForeground3 },
  timer: {
    position: "absolute",
    bottom: "2px",
    left: "50%",
    transform: "translateX(-50%)",
    padding: `0 ${tokens.spacingHorizontalS}`,
    borderRadius: tokens.borderRadiusCircular,
    border: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
    backgroundColor: tokens.colorNeutralBackground1,
    color: tokens.colorNeutralForeground1,
    boxShadow: tokens.shadow4,
    fontFamily: tokens.fontFamilyNumeric,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase300,
    fontVariantNumeric: "tabular-nums",
  },
  hearts: { position: "absolute", inset: 0, pointerEvents: "none" },
  heart: {
    position: "absolute",
    top: "28%",
    color: tokens.colorPaletteRedForeground1,
    fontSize: "18px",
    opacity: 0,
    animationName: {
      "0%": { transform: "translateY(0) scale(0.6)", opacity: 0 },
      "20%": { opacity: 1 },
      "100%": { transform: "translateY(-44px) scale(1.1)", opacity: 0 },
    },
    animationDuration: "1.4s",
    animationFillMode: "forwards",
    animationTimingFunction: "ease-out",
    "@media (prefers-reduced-motion: reduce)": { animationName: "none", opacity: 1 },
  },
  hide: {
    position: "absolute",
    top: "60px",
    right: "4px",
    opacity: 0,
    transitionProperty: "opacity",
    transitionDuration: tokens.durationFast,
    backgroundColor: tokens.colorNeutralBackground1,
    boxShadow: tokens.shadow4,
    ":focus-visible": { opacity: 1 },
  },
  shown: { opacity: 1 },
});

export function NibPet({ bridge }: { bridge: NibPetBridge }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const reducedMotion = usePrefersReducedMotion();
  const [status, setStatus] = useState<NibPetStatus | null>(null);
  const [idleMood, setIdleMood] = useState<NibMood>("excited");
  const [reaction, setReaction] = useState<Reaction | null>(null);
  const [bubble, setBubble] = useState<Bubble | null>(null);
  const [said, setSaid] = useState<NibPetBubble | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [timerForm, setTimerForm] = useState(false);
  const [shift, setShift] = useState(0);
  const [hovering, setHovering] = useState(false);
  const [walking, setWalking] = useState<-1 | 1 | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const counter = useRef(0);
  const previous = useRef<NibPetStatus | null>(null);
  const focusAt = useRef(Date.now());
  const timerAt = useRef(Date.now());
  const petButton = useRef<HTMLButtonElement>(null);
  const justDragged = useRef(false);
  const press = useRef<{ x: number; y: number; dragging: boolean } | null>(null);
  const petting = useRef(new PettingDetector());
  const heading = useRef<-1 | 1>(Math.random() < 0.5 ? -1 : 1);

  const react = useCallback((kind: Reaction["kind"]) => {
    counter.current += 1;
    setReaction({ kind, id: counter.current });
  }, []);
  const say = useCallback((text: string, target: NibPetTarget | null) => {
    counter.current += 1;
    setBubble({ text, target, id: counter.current });
  }, []);

  // The status: read once, then every change the core sends.
  useEffect(() => {
    let alive = true;
    const stop = bridge.onStatus((next) => {
      if (alive) setStatus(next);
    });
    bridge.status().then(
      (first) => {
        if (alive) setStatus((current) => current ?? first);
      },
      () => {},
    );
    return () => {
      alive = false;
      stop();
    };
  }, [bridge]);

  // What the core says: read once, then whenever a bubble comes or goes.
  useEffect(() => {
    let alive = true;
    let asked = 0;
    const read = () => {
      asked += 1;
      const mine = asked;
      bridge.bubble().then(
        (next) => {
          if (alive && mine === asked) setSaid(next);
        },
        () => {},
      );
    };
    const stop = bridge.onBubble((signal) => {
      if (!alive) return;
      if (signal === null) {
        asked += 1;
        setSaid(null);
      } else {
        read();
      }
    });
    read();
    return () => {
      alive = false;
      stop();
    };
  }, [bridge]);

  useEffect(() => {
    if (said?.kind === "timer_done") react("cheer");
  }, [said, react]);

  // What changed since the last status; the first one only sets the scene.
  useEffect(() => {
    if (status === null) return;
    const before = previous.current;
    previous.current = status;
    if (before === status) return;
    if (
      status.focus?.remainingSeconds !== before?.focus?.remainingSeconds ||
      status.focus?.paused !== before?.focus?.paused
    ) {
      focusAt.current = Date.now();
      setNow(Date.now());
    }
    if (
      status.timer?.remainingSeconds !== before?.timer?.remainingSeconds ||
      status.timer?.paused !== before?.timer?.paused
    ) {
      timerAt.current = Date.now();
      setNow(Date.now());
    }
    if (before === null) return;
    if (status.sessionsDone > before.sessionsDone) {
      react("cheer");
      say(t("nibPet.sessionDone"), null);
      return;
    }
    // A Lerneinheit is for working: no news then.
    if (status.focus !== null) return;
    if (status.runsFinished > before.runsFinished) {
      react(status.lastRunFailed ? "puzzled" : "cheer");
      say(t(status.lastRunFailed ? "nibPet.runFailed" : "nibPet.runDone"), "result");
    } else if (status.unread > before.unread) {
      react("cheer");
      say(t("nibPet.newMessage"), "inbox");
    }
  }, [status, react, say, t]);

  useEffect(() => {
    let alive = true;
    const ask = () =>
      bridge.idleSeconds().then(
        (seconds) => {
          if (alive) setIdleMood(moodForIdle(seconds));
        },
        () => {},
      );
    void ask();
    const timer = window.setInterval(() => void ask(), IDLE_POLL_MS);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [bridge]);

  useEffect(() => {
    if (reaction === null) return;
    const ms = { poke: POKE_MS, cheer: CHEER_MS, puzzled: PUZZLED_MS, pet: PET_MS }[reaction.kind];
    const timer = window.setTimeout(() => setReaction(null), ms);
    return () => window.clearTimeout(timer);
  }, [reaction]);

  const saidText = said === null ? null : bubbleText(t, said);
  // The core's bubble comes first; Nib's own remarks wait behind it.
  const shown =
    said !== null && saidText !== null
      ? {
          key: `core-${said.id}`,
          text: saidText,
          sticky: said.sticky,
          action: said.action ? () => void bridge.actOnBubble(said.id).catch(() => {}) : undefined,
          dismiss: () => {
            setSaid(null);
            void bridge.dismissBubble(said.id).catch(() => {});
          },
        }
      : bubble !== null
        ? {
            key: `own-${bubble.id}`,
            text: bubble.text,
            sticky: false,
            action:
              bubble.target === null
                ? undefined
                : () => {
                    if (bubble.target !== null) open(bubble.target);
                    setBubble(null);
                  },
            dismiss: () => setBubble(null),
          }
        : null;
  const dismissShown = useRef<(() => void) | null>(null);
  dismissShown.current = shown?.dismiss ?? null;

  // A bubble that does not wait for the person goes after a while.
  const shownKey = shown?.key ?? null;
  const shownSticky = shown?.sticky ?? true;
  useEffect(() => {
    if (shownKey === null || shownSticky) return;
    const timer = window.setTimeout(() => dismissShown.current?.(), BUBBLE_MS);
    return () => window.clearTimeout(timer);
  }, [shownKey, shownSticky]);

  // A core bubble the window cannot word (an unknown kind without text) is closed.
  useEffect(() => {
    if (said !== null && saidText === null) {
      setSaid(null);
      void bridge.dismissBubble(said.id).catch(() => {});
    }
  }, [said, saidText, bridge]);

  // Escape closes the bubble (the menu and the form handle their own).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (event.target instanceof Element && event.target.closest('[role="menu"]') !== null) return;
      dismissShown.current?.();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // The window grows while something shows above Nib, and shrinks back.
  const expanded = shown !== null || menuOpen || timerForm;
  useEffect(() => {
    let alive = true;
    bridge.expand(expanded).then(
      (offset) => {
        if (alive) setShift(expanded ? offset : 0);
      },
      () => {},
    );
    return () => {
      alive = false;
    };
  }, [expanded, bridge]);

  // The countdown runs here between the core's changes.
  const running =
    (status?.focus != null && !status.focus.paused) ||
    (status?.timer != null && !status.timer.paused);
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [running]);

  const focus = status?.focus ?? null;
  const listening = status?.listening === true;
  const remaining = remainingOf(focus, focusAt.current, now);
  const nibTimer = status?.timer ?? null;
  const nibTimerLeft = remainingOf(nibTimer, timerAt.current, now);

  // Walking now and then, when nothing else is going on.
  const mayWander =
    status?.wander === true &&
    focus === null &&
    !listening &&
    !hovering &&
    !reducedMotion &&
    reaction === null &&
    shown === null &&
    !menuOpen &&
    !timerForm &&
    idleMood === "excited";
  useEffect(() => {
    if (!mayWander) return;
    let stopped = false;
    let timer: number | undefined;
    const walk = () => {
      const direction = heading.current;
      let left = Math.round(between(WALK_STEPS));
      setWalking(direction);
      const next = () => {
        if (stopped) return;
        if (left <= 0) {
          setWalking(null);
          timer = window.setTimeout(walk, between(WALK_EVERY_MS));
          return;
        }
        left -= 1;
        bridge.step(direction * STEP_PX).then(
          (moved) => {
            if (!moved) {
              heading.current = direction === 1 ? -1 : 1;
              left = 0;
            }
            if (!stopped) timer = window.setTimeout(next, STEP_MS);
          },
          () => {
            left = 0;
            if (!stopped) timer = window.setTimeout(next, STEP_MS);
          },
        );
      };
      next();
    };
    timer = window.setTimeout(walk, between(WALK_EVERY_MS));
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      setWalking(null);
    };
  }, [mayWander, bridge]);

  const open = (target: NibPetTarget) => void bridge.open(target).catch(() => {});

  const onPointerDown = (event: PointerEvent) => {
    justDragged.current = false;
    if (event.button === 0) press.current = { x: event.clientX, y: event.clientY, dragging: false };
  };
  const onPointerMove = (event: PointerEvent) => {
    const start = press.current;
    if (event.buttons === 0) {
      if (petting.current.move(event.clientX, event.timeStamp)) {
        setIdleMood("excited");
        react("pet");
      }
      return;
    }
    if (start === null || start.dragging) return;
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) >= DRAG_THRESHOLD) {
      start.dragging = true;
      void bridge.startDragging().catch(() => {});
    }
  };
  const onClick = () => {
    // A drag ends in a click; that one does not open the menu.
    justDragged.current = press.current?.dragging === true;
    press.current = null;
    // A click also shows that someone is here.
    if (!justDragged.current) setIdleMood("excited");
  };
  const onMenuOpenChange = (next: boolean) => {
    if (next && justDragged.current) {
      justDragged.current = false;
      return;
    }
    setMenuOpen(next);
  };
  const timerCall = (call: () => Promise<void>) => {
    setMenuOpen(false);
    void call().catch(() => {});
  };
  const closeForm = () => {
    setTimerForm(false);
    petButton.current?.focus();
  };

  const kind = reaction?.kind;
  const mood: NibMood =
    kind === "poke" || kind === "puzzled"
      ? "confused"
      : kind !== undefined || focus !== null || listening
        ? "excited"
        : idleMood;
  const motion =
    kind === "poke" || kind === "puzzled"
      ? styles.hop
      : kind === "cheer"
        ? styles.cheer
        : walking !== null
          ? styles.waddle
          : focus !== null || listening
            ? undefined
            : mood === "excited"
              ? styles.bob
              : styles.breathe;
  const sprites = spritesFor(status?.skin ?? null);
  const unread = status?.unread ?? 0;

  return (
    <div
      className={styles.root}
      onPointerEnter={() => setHovering(true)}
      onPointerLeave={() => {
        setHovering(false);
        petting.current.reset();
      }}
    >
      {timerForm && (
        <div className={styles.bubbleArea}>
          <TimerForm
            onStart={(minutes) => {
              closeForm();
              void bridge.timerStart(minutes).catch(() => {});
            }}
            onCancel={closeForm}
          />
        </div>
      )}
      <div className={styles.bubbleArea} role="status" aria-live="polite" hidden={timerForm}>
        {shown !== null && !timerForm && (
          <SpeechBubble
            key={shown.key}
            text={shown.text}
            closeLabel={t("nibPet.bubble.close")}
            tailOffset={shift}
            onAction={shown.action}
            onDismiss={shown.dismiss}
          />
        )}
      </div>

      <div className={styles.stage} style={{ transform: `translateX(${shift}px)` }}>
        <NibMenu
          open={menuOpen}
          onOpenChange={onMenuOpenChange}
          timer={nibTimer}
          onChat={() => {
            setMenuOpen(false);
            open("chat");
          }}
          onStart={(minutes) => timerCall(() => bridge.timerStart(minutes))}
          onCustom={() => {
            setMenuOpen(false);
            setTimerForm(true);
          }}
          onPause={() => timerCall(() => bridge.timerPause())}
          onResume={() => timerCall(() => bridge.timerResume())}
          onStop={() => timerCall(() => bridge.timerStop())}
          trigger={
            <button
              ref={petButton}
              type="button"
              className={styles.pet}
              aria-label={t("nibPet.menuButton")}
              title={t("nibPet.hint")}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onClick={onClick}
              onDoubleClick={() => {
                setMenuOpen(false);
                open("chat");
              }}
            >
              <div
                className={mergeClasses(
                  styles.facing,
                  walking === -1 && styles.mirrored,
                  listening && styles.lean,
                  styles.reduced,
                )}
              >
                <img
                  // A new key restarts the hop on every reaction.
                  key={reaction?.id ?? 0}
                  src={sprites[mood]}
                  alt=""
                  draggable={false}
                  data-mood={mood}
                  className={mergeClasses(styles.sprite, motion, styles.reduced)}
                />
              </div>
            </button>
          }
        />

        {kind === "pet" && (
          <div className={styles.hearts} aria-hidden="true" data-testid="hearts">
            {HEARTS.map((left, index) => (
              <span
                key={left}
                className={styles.heart}
                style={{ left: `${left}%`, animationDelay: `${index * 120}ms` }}
              >
                ♥
              </span>
            ))}
          </div>
        )}

        {unread > 0 && (
          <Button
            className={styles.envelope}
            size="small"
            shape="circular"
            appearance="primary"
            icon={<MailRegular />}
            aria-label={t("nibPet.openInbox", { count: unread })}
            title={t("nibPet.openInbox", { count: unread })}
            onClick={() => open("inbox")}
          >
            {unread > 99 ? "99+" : unread}
          </Button>
        )}

        {listening && (
          <span className={styles.mic} role="img" aria-label={t("nibPet.listening")}>
            <MicRegular />
          </span>
        )}

        {focus !== null && (
          <span
            className={styles.timer}
            role="timer"
            aria-label={
              focus.paused ? t("nibPet.focusPaused") : t("nibPet.focus", { time: clock(remaining) })
            }
          >
            {focus.paused ? t("nibPet.paused") : clock(remaining)}
          </span>
        )}

        {nibTimer !== null && (
          <span
            className={mergeClasses(styles.nibTimer, nibTimer.paused && styles.nibTimerPaused)}
            role="timer"
            aria-label={t(nibTimer.paused ? "nibPet.timerPaused" : "nibPet.timer", {
              time: clock(nibTimerLeft),
            })}
          >
            {clock(nibTimerLeft)}
          </span>
        )}
      </div>

      <Button
        className={mergeClasses(styles.hide, hovering && styles.shown)}
        size="small"
        shape="circular"
        appearance="subtle"
        icon={<DismissRegular />}
        aria-label={t("nibPet.hide")}
        title={t("nibPet.hide")}
        onClick={() => void bridge.hide().catch(() => {})}
      />
    </div>
  );
}
