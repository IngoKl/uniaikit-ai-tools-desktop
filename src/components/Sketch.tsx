/**
 * The empty-state sketches: small line drawings in the text's color, copies
 * of the meta repo's assets/graphics/sketches/ (byte-identical, so a hash
 * check against the meta copy stays possible). Each SVG is read as text at
 * build time and its paths become React elements; no markup is injected.
 */
import { mergeClasses } from "@fluentui/react-components";
import { useMotionStyles } from "@/app/motion";

export const SKETCHES = [
  "blank-page",
  "empty-folder",
  "empty-shelf",
  "favorites",
  "nothing-found",
  "quiet-chat",
  "quiet-inbox",
  "seedling",
] as const;

export type SketchName = (typeof SKETCHES)[number];

export interface SketchPath {
  d: string;
  width: string;
}

const SOURCES = import.meta.glob<string>("../assets/sketches/*.svg", {
  query: "?raw",
  import: "default",
  eager: true,
});

/** The paths of one sketch file, in drawing order. */
export function parseSketch(source: string): SketchPath[] {
  return [...source.matchAll(/<path d="([^"]+)" stroke-width="([^"]+)"/g)].map((match) => ({
    d: match[1] as string,
    width: match[2] as string,
  }));
}

export function sketchPaths(name: SketchName): SketchPath[] {
  const source = SOURCES[`../assets/sketches/${name}.svg`];
  return source === undefined ? [] : parseSketch(source);
}

/** A sketch that draws itself once when it mounts (static under reduced motion). */
export function Sketch({ name, className }: { name: SketchName; className?: string }) {
  const motionStyles = useMotionStyles();
  return (
    <svg
      viewBox="0 0 96 96"
      width={96}
      height={96}
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className={mergeClasses(motionStyles.draw, className)}
    >
      {sketchPaths(name).map((path) => (
        <path key={path.d} d={path.d} strokeWidth={path.width} pathLength={1} />
      ))}
    </svg>
  );
}
