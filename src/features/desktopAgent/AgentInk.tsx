/**
 * The agent's ink (its own window, `agent-ink.html`): a transparent, click-
 * through layer over the monitor on which Nibdive points,
 * frames, draws arrows and writes notes. The core keeps the marks and says
 * only that they changed (`agent-ink:changed`, no payload); this view pulls
 * them (`agent_ink_get`), already in this window's CSS pixels.
 *
 * Every text is the model's and is drawn as a React text node: never
 * Markdown, HTML or a link. Lengths are clamped here as well (label 120,
 * note 400) and every label stays inside the window. The layer is purely
 * visual (`aria-hidden`); screen readers get the texts through the pill's
 * live region. Marks are drawn in three layers (dark, light, brand) so they
 * read on any background, whatever the app underneath looks like.
 */
import { makeStyles, mergeClasses, tokens } from "@fluentui/react-components";
import { useEffect, useState } from "react";
import { REDUCED_MOTION } from "@/app/motion";
import type { AgentInkBridge, AgentInkItem } from "@/platform/bridge";

export const MAX_LABEL = 120;
export const MAX_NOTE = 400;
/** The marks on screen at once; the core enforces it, this is the safety net. */
const MAX_ITEMS = 5;
const EDGE = 8;
const LABEL_WIDTH = 240;
const NOTE_WIDTH = 260;
const CHAR_WIDTH = 7.4;
const LINE_HEIGHT = 20;
const PAD = 8;

const pulse = {
  from: { transform: "scale(0.6)", opacity: 0.95 },
  to: { transform: "scale(1.5)", opacity: 0 },
};

const useStyles = makeStyles({
  layer: {
    position: "fixed",
    inset: 0,
    pointerEvents: "none",
    userSelect: "none",
    background: "transparent",
    fontFamily: tokens.fontFamilyBase,
    fontSize: tokens.fontSizeBase300,
  },
  svg: { width: "100%", height: "100%", display: "block", overflow: "hidden" },
  dark: { stroke: tokens.colorNeutralBackgroundStatic, strokeWidth: 9, fill: "none" },
  light: { stroke: tokens.colorNeutralForegroundStaticInverted, strokeWidth: 6, fill: "none" },
  brand: { stroke: tokens.colorBrandBackground, strokeWidth: 3, fill: "none" },
  round: { strokeLinecap: "round", strokeLinejoin: "round" },
  dot: {
    fill: tokens.colorBrandBackground,
    stroke: tokens.colorNeutralForegroundStaticInverted,
    strokeWidth: 3,
  },
  ring: {
    transformBox: "fill-box",
    transformOrigin: "center",
    animationName: pulse,
    animationDuration: "1.4s",
    animationIterationCount: "infinite",
    animationTimingFunction: "ease-out",
    [REDUCED_MOTION]: { animationName: "none", opacity: 0.6, transform: "scale(1.1)" },
  },
  target: {
    stroke: tokens.colorPaletteRedBackground3,
    strokeWidth: 3,
    fill: "none",
  },
  targetNumber: {
    fill: tokens.colorNeutralForegroundOnBrand,
    fontWeight: tokens.fontWeightBold,
    fontSize: tokens.fontSizeBase300,
    textAnchor: "middle",
    dominantBaseline: "central",
  },
  targetDot: {
    fill: tokens.colorPaletteRedBackground3,
    stroke: tokens.colorNeutralForegroundStaticInverted,
    strokeWidth: 2,
  },
  head: {
    fill: tokens.colorBrandBackground,
    stroke: tokens.colorNeutralForegroundStaticInverted,
    strokeWidth: 3,
    paintOrder: "stroke",
    strokeLinejoin: "round",
  },
  label: {
    boxSizing: "border-box",
    padding: "4px 10px",
    borderRadius: tokens.borderRadiusLarge,
    backgroundColor: tokens.colorNeutralBackground1,
    color: tokens.colorNeutralForeground1,
    boxShadow: tokens.shadow8,
    lineHeight: `${LINE_HEIGHT - 4}px`,
    overflowWrap: "anywhere",
    width: "fit-content",
    maxWidth: "100%",
    border: `2px solid ${tokens.colorBrandBackground}`,
  },
  // Static colors: the same dark text on a light card in every theme (a
  // palette yellow turns dark in the dark theme, under themed text). The
  // yellow is only the edge, so contrast never depends on it.
  note: {
    boxSizing: "border-box",
    padding: `${PAD}px 12px`,
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorNeutralForegroundStaticInverted,
    color: tokens.colorNeutralBackgroundStatic,
    boxShadow: tokens.shadow16,
    lineHeight: `${LINE_HEIGHT}px`,
    overflowWrap: "anywhere",
    whiteSpace: "pre-wrap",
    width: "100%",
    border: `2px solid ${tokens.colorNeutralBackgroundStatic}`,
    borderLeft: `6px solid ${tokens.colorPaletteYellowBorderActive}`,
  },
});

/** At most `max` characters, with an ellipsis when cut. */
export function clampText(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : text;
}

function lines(text: string, width: number): number {
  const perLine = Math.max(8, Math.floor((width - 2 * PAD - 8) / CHAR_WIDTH));
  return text
    .split("\n")
    .reduce((sum, line) => sum + Math.max(1, Math.ceil(Array.from(line).length / perLine)), 0);
}

interface Size {
  width: number;
  height: number;
}

/** A box of about this size for `text`, within `max` wide. */
export function estimate(text: string, max: number, view: Size): Size {
  const width = Math.max(40, Math.min(max, view.width - 2 * EDGE));
  const own = Math.min(width, Math.ceil(Array.from(text).length * CHAR_WIDTH) + 2 * PAD + 8);
  const w = text.includes("\n") ? width : Math.max(40, own);
  return { width: w, height: lines(text, w) * LINE_HEIGHT + 2 * PAD };
}

/** Moves a box so it lies inside the window. */
export function keepInside(x: number, y: number, size: Size, view: Size): { x: number; y: number } {
  const clampTo = (value: number, extent: number, limit: number) =>
    Math.max(EDGE, Math.min(value, Math.max(EDGE, limit - extent - EDGE)));
  return { x: clampTo(x, size.width, view.width), y: clampTo(y, size.height, view.height) };
}

function finite(...values: number[]): boolean {
  return values.every((value) => Number.isFinite(value));
}

function Text({
  at,
  text,
  max,
  view,
  className,
}: {
  at: { x: number; y: number };
  text: string;
  max: number;
  view: Size;
  className: string;
}) {
  const size = estimate(text, max, view);
  const pos = keepInside(at.x, at.y, size, view);
  return (
    <foreignObject x={pos.x} y={pos.y} width={size.width} height={size.height}>
      <div className={className}>{text}</div>
    </foreignObject>
  );
}

function arrowHead(x1: number, y1: number, x2: number, y2: number): string {
  const angle = Math.atan2(y2 - y1, x2 - x1);
  const size = 16;
  const spread = Math.PI / 7;
  const a = [x2 - size * Math.cos(angle - spread), y2 - size * Math.sin(angle - spread)];
  const b = [x2 - size * Math.cos(angle + spread), y2 - size * Math.sin(angle + spread)];
  return `${x2},${y2} ${a[0]},${a[1]} ${b[0]},${b[1]}`;
}

/** A numbered red crosshair ring: where an action waiting for a yes would act. */
function Target({ x, y, n }: { x: number; y: number; n: number }) {
  const styles = useStyles();
  const number = Number.isFinite(n) ? Math.max(0, Math.min(99, Math.trunc(n))) : 0;
  return (
    <g>
      <circle className={styles.dark} cx={x} cy={y} r={20} />
      <circle className={styles.light} cx={x} cy={y} r={20} />
      <circle className={styles.target} cx={x} cy={y} r={20} />
      <path
        className={styles.target}
        d={`M${x - 30},${y}H${x - 10}M${x + 10},${y}H${x + 30}M${x},${y - 30}V${y - 10}M${x},${y + 10}V${y + 30}`}
      />
      <circle className={styles.targetDot} cx={x + 22} cy={y - 22} r={11} />
      <text className={styles.targetNumber} x={x + 22} y={y - 22}>
        {number}
      </text>
    </g>
  );
}

function Mark({ item, view }: { item: AgentInkItem; view: Size }) {
  const styles = useStyles();
  const stroke = (children: () => React.ReactNode) =>
    (
      [
        ["dark", styles.dark],
        ["light", styles.light],
        ["brand", styles.brand],
      ] as const
    ).map(([name, cls]) => (
      <g key={name} className={mergeClasses(cls, styles.round)}>
        {children()}
      </g>
    ));
  switch (item.kind) {
    case "point": {
      if (!finite(item.x, item.y)) return null;
      const label = item.label ? clampText(item.label, MAX_LABEL) : "";
      return (
        <g>
          <circle
            className={mergeClasses(styles.ring, styles.brand)}
            cx={item.x}
            cy={item.y}
            r={22}
          />
          <circle className={styles.dot} cx={item.x} cy={item.y} r={7} />
          {label !== "" && (
            <Text
              at={{ x: item.x + 18, y: item.y + 26 }}
              text={label}
              max={LABEL_WIDTH}
              view={view}
              className={styles.label}
            />
          )}
        </g>
      );
    }
    case "box": {
      if (!finite(item.x, item.y, item.w, item.h)) return null;
      const label = item.label ? clampText(item.label, MAX_LABEL) : "";
      const size = label === "" ? null : estimate(label, LABEL_WIDTH, view);
      const above = size !== null && item.y - size.height - 6 >= EDGE;
      return (
        <g>
          {stroke(() => (
            <rect
              x={item.x}
              y={item.y}
              width={Math.max(0, item.w)}
              height={Math.max(0, item.h)}
              rx={10}
            />
          ))}
          {size !== null && (
            <Text
              at={{ x: item.x, y: above ? item.y - size.height - 6 : item.y + item.h + 6 }}
              text={label}
              max={LABEL_WIDTH}
              view={view}
              className={styles.label}
            />
          )}
        </g>
      );
    }
    case "arrow": {
      if (!finite(item.x1, item.y1, item.x2, item.y2)) return null;
      const label = item.label ? clampText(item.label, MAX_LABEL) : "";
      const size = label === "" ? null : estimate(label, LABEL_WIDTH, view);
      const above = item.y2 >= item.y1;
      return (
        <g>
          {stroke(() => (
            <line x1={item.x1} y1={item.y1} x2={item.x2} y2={item.y2} />
          ))}
          <polygon className={styles.head} points={arrowHead(item.x1, item.y1, item.x2, item.y2)} />
          {size !== null && (
            <Text
              at={{
                x: item.x1 - size.width / 2,
                y: above ? item.y1 - size.height - 8 : item.y1 + 8,
              }}
              text={label}
              max={LABEL_WIDTH}
              view={view}
              className={styles.label}
            />
          )}
        </g>
      );
    }
    case "note": {
      if (!finite(item.x, item.y)) return null;
      return (
        <Text
          at={{ x: item.x, y: item.y }}
          text={clampText(item.text, MAX_NOTE)}
          max={NOTE_WIDTH}
          view={view}
          className={styles.note}
        />
      );
    }
    case "target": {
      if (!finite(item.x, item.y)) return null;
      return <Target x={item.x} y={item.y} n={item.n} />;
    }
    case "target_arrow": {
      if (!finite(item.x1, item.y1, item.x2, item.y2)) return null;
      return (
        <g>
          {stroke(() => (
            <line x1={item.x1} y1={item.y1} x2={item.x2} y2={item.y2} strokeDasharray="8 6" />
          ))}
          <polygon className={styles.head} points={arrowHead(item.x1, item.y1, item.x2, item.y2)} />
          <Target x={item.x1} y={item.y1} n={item.n} />
        </g>
      );
    }
    default:
      // Open set: a kind this build does not know is not drawn.
      return null;
  }
}

function useWindowSize(): Size {
  const [size, setSize] = useState<Size>({ width: window.innerWidth, height: window.innerHeight });
  useEffect(() => {
    const onResize = () => setSize({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return size;
}

export function AgentInk({ bridge }: { bridge: AgentInkBridge }) {
  const styles = useStyles();
  const view = useWindowSize();
  const [items, setItems] = useState<AgentInkItem[]>([]);

  useEffect(() => {
    let current = true;
    const pull = () => {
      void bridge
        .get()
        .then((set) => {
          if (current) setItems(set.items.slice(0, MAX_ITEMS));
        })
        .catch(() => {});
    };
    pull();
    const stop = bridge.onChanged(pull);
    return () => {
      current = false;
      stop();
    };
  }, [bridge]);

  return (
    <div className={styles.layer} aria-hidden="true" data-testid="agent-ink">
      <svg className={styles.svg} role="presentation" focusable="false">
        {items.map((item) => (
          // Marks have no identity: a set replaces the previous one.
          <Mark key={JSON.stringify(item)} item={item} view={view} />
        ))}
      </svg>
    </div>
  );
}
