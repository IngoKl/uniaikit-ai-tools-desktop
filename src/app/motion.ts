/**
 * Motion as on the web app: short, soft and close. Something arrives,
 * settles and is still; nothing travels more than 8 px, a list staggers its
 * first six items at most, and only a "working" indicator loops.
 *
 * The values mirror the platform's motion tokens (uniaikitutilities/tokens.css
 * in the platform repo) and the shared micro-interactions in the meta repo's
 * design/visual-design/motion.md. Components compose the classes below instead
 * of writing keyframes of their own. Under reduced motion every movement keeps
 * its fade and loses its travel.
 */
import { makeStyles, tokens } from "@fluentui/react-components";
import { useSyncExternalStore } from "react";

export const motion = {
  instant: "90ms",
  fast: "150ms",
  base: "220ms",
  slow: "320ms",
  emphasis: "520ms",
  staggerMs: 40,
  easeStandard: "cubic-bezier(0.2, 0, 0, 1)",
  easeEnter: "cubic-bezier(0.16, 1, 0.3, 1)",
  easeSettle: "cubic-bezier(0.25, 0.8, 0.25, 1)",
  easeExit: "cubic-bezier(0.4, 0, 1, 1)",
  easeOvershoot: "cubic-bezier(0.34, 1.4, 0.64, 1)",
  distance: "8px",
} as const;

/** A list staggers this many items; the rest arrive with the last of them. */
export const MAX_STAGGER = 6;

export const REDUCED_MOTION = "@media (prefers-reduced-motion: reduce)";

const fadeIn = { from: { opacity: 0 }, to: { opacity: 1 } };
const riseIn = {
  from: { opacity: 0, transform: `translateY(${motion.distance})` },
  to: { opacity: 1, transform: "none" },
};
const draw = { from: { strokeDashoffset: 1 }, to: { strokeDashoffset: 0 } };

export const useMotionStyles = makeStyles({
  /** A node arrives: fade and rise. */
  enter: {
    animationName: riseIn,
    animationDuration: motion.base,
    animationTimingFunction: motion.easeEnter,
    animationFillMode: "both",
    [REDUCED_MOTION]: { animationName: fadeIn },
  },
  /** Arrives without travel: streamed or replaced content. */
  fade: {
    animationName: fadeIn,
    animationDuration: motion.base,
    animationTimingFunction: motion.easeStandard,
    animationFillMode: "both",
  },
  /** A control or card that answers a press by sinking 1 px and settling back. */
  press: {
    transitionProperty: "transform, box-shadow, background-color, border-color",
    transitionDuration: motion.base,
    transitionTimingFunction: motion.easeSettle,
    ":active": { transform: "translateY(1px)", transitionDuration: motion.instant },
    [REDUCED_MOTION]: { ":active": { transform: "none" } },
  },
  /** A card that lifts 2 px into a deeper shadow under the pointer. */
  lift: {
    transitionProperty: "transform, box-shadow",
    transitionDuration: motion.base,
    transitionTimingFunction: motion.easeSettle,
    ":hover": { transform: "translateY(-2px)", boxShadow: tokens.shadow8 },
    ":active": {
      transform: "translateY(0)",
      boxShadow: tokens.shadow4,
      transitionDuration: motion.instant,
    },
    [REDUCED_MOTION]: { ":hover": { transform: "none" }, ":active": { transform: "none" } },
  },
  /** An SVG whose paths (pathLength="1") draw themselves once. */
  draw: {
    "& path": {
      strokeDasharray: 1,
      animationName: draw,
      animationDuration: motion.slow,
      animationTimingFunction: motion.easeSettle,
      animationFillMode: "both",
    },
    "& path:nth-of-type(2)": { animationDelay: `${motion.staggerMs * 2}ms` },
    "& path:nth-of-type(3)": { animationDelay: `${motion.staggerMs * 4}ms` },
    "& path:nth-of-type(n+4)": { animationDelay: `${motion.staggerMs * 6}ms` },
    [REDUCED_MOTION]: { "& path": { animationName: "none", strokeDasharray: "none" } },
  },
  stagger0: { animationDelay: "0ms" },
  stagger1: { animationDelay: `${motion.staggerMs}ms` },
  stagger2: { animationDelay: `${motion.staggerMs * 2}ms` },
  stagger3: { animationDelay: `${motion.staggerMs * 3}ms` },
  stagger4: { animationDelay: `${motion.staggerMs * 4}ms` },
  stagger5: { animationDelay: `${motion.staggerMs * 5}ms` },
});

type MotionClasses = ReturnType<typeof useMotionStyles>;

/** The delay class of the `index`-th item of a list; past six, the sixth's. */
export function staggerClass(classes: MotionClasses, index: number): string {
  const step = Math.min(Math.max(index, 0), MAX_STAGGER - 1);
  return [
    classes.stagger0,
    classes.stagger1,
    classes.stagger2,
    classes.stagger3,
    classes.stagger4,
    classes.stagger5,
  ][step] as string;
}

const REDUCED_QUERY = "(prefers-reduced-motion: reduce)";

function subscribe(onChange: () => void): () => void {
  const list = window.matchMedia?.(REDUCED_QUERY);
  if (list === undefined) return () => {};
  list.addEventListener("change", onChange);
  return () => list.removeEventListener("change", onChange);
}

/** Whether Windows asks for reduced motion, live; for motion driven by script. */
export function usePrefersReducedMotion(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia?.(REDUCED_QUERY).matches ?? false,
    () => false,
  );
}
