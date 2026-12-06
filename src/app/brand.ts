/**
 * Colour maths for the brand: a Fluent ramp around any primary colour, WCAG
 * contrast, and contrast-safe variants of the primary.
 *
 * The platform may send a deployment's primary (`ClientConfig.theme.primary`,
 * agreed with the platform team); it can be any colour an operator picks, so
 * every colour that carries text or a control edge is checked here rather
 * than trusted.
 */
import type { BrandVariants } from "@fluentui/react-components";
import type { ClientConfig } from "@/api/types";

/** The default Pico azure, used when the platform sends no colour. */
export const DEFAULT_PRIMARY = "#0172AD";

type Rgb = [number, number, number];
type Lab = [number, number, number];

const HEX = /^#[0-9a-f]{6}$/i;

/** `#RRGGBB` in upper case, or null for anything else. */
export function normalizeHex(value: string | null | undefined): string | null {
  if (typeof value !== "string" || !HEX.test(value.trim())) return null;
  return value.trim().toUpperCase();
}

function toRgb(hex: string): Rgb {
  return [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255) as Rgb;
}

function toHex(rgb: Rgb): string {
  const byte = (c: number) =>
    Math.round(Math.min(1, Math.max(0, c)) * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${rgb.map(byte).join("")}`.toUpperCase();
}

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const fromLinear = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

function toOklab(hex: string): Lab {
  const [r, g, b] = toRgb(hex).map(toLinear) as Rgb;
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function fromOklab([L, a, b]: Lab): string {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return toHex(
    [
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
    ].map(fromLinear) as Rgb,
  );
}

/** WCAG 2 contrast ratio of two colours (1 to 21). */
export function contrast(a: string, b: string): number {
  const luminance = (hex: string) => {
    const [r, g, bl] = toRgb(hex).map(toLinear) as Rgb;
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * The colour itself if it reaches `min` against `background`, otherwise the
 * nearest darker or lighter shade (same hue) that does.
 */
export function withContrast(
  color: string,
  background: string,
  min: number,
  direction: "darker" | "lighter",
): string {
  const [L, a, b] = toOklab(color);
  const step = direction === "darker" ? -0.01 : 0.01;
  for (let next = L; next >= 0 && next <= 1; next += step) {
    // Fade the chroma towards the ends so the shade stays inside sRGB.
    const fade = Math.min(1, Math.min(next, 1 - next) / 0.25);
    const candidate = fromOklab([next, a * fade, b * fade]);
    if (contrast(candidate, background) >= min) return candidate;
  }
  return direction === "darker" ? "#000000" : "#FFFFFF";
}

/** White or black, whichever reads better on the colour. */
export function textOn(color: string): string {
  return contrast("#FFFFFF", color) >= contrast("#000000", color) ? "#FFFFFF" : "#000000";
}

/** A 16-step Fluent ramp with the primary at step 80, even OKLab steps either side. */
export function brandRamp(primary: string): BrandVariants {
  const [L0, a0, b0] = toOklab(primary);
  const chroma = Math.hypot(a0, b0);
  const hue = Math.atan2(b0, a0);
  const steps = {} as Record<number, string>;
  for (let i = 1; i <= 16; i += 1) {
    const step = i * 10;
    let L: number;
    let c: number;
    if (step <= 80) {
      const t = (step - 10) / 70;
      L = 0.16 + (L0 - 0.16) * t;
      c = chroma * (0.35 + 0.65 * t);
    } else {
      const t = (step - 80) / 80;
      L = L0 + (0.95 - L0) * t;
      c = chroma * (1 - 0.85 * t);
    }
    steps[step] = step === 80 ? primary : fromOklab([L, c * Math.cos(hue), c * Math.sin(hue)]);
  }
  return steps as BrandVariants;
}

/**
 * The deployment's primary from the client config.
 *
 * `ClientConfig.theme.primary` is agreed with the platform team and arrives
 * in their contract with the `/client/config/` route (`npm run
 * contract:sync`). Until then the generated type has no `theme`, so the
 * default applies; after the sync this returns `config?.theme?.primary ?? null`.
 */
export function primaryFromConfig(_config: ClientConfig | undefined): string | null {
  return null;
}
