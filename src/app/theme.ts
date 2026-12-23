/**
 * Light, dark and high-contrast themes that follow Windows and resemble the
 * web app.
 *
 * The controls are Fluent (native Windows behavior, Narrator support); the
 * look borrows the platform's design tokens (uniaikitutilities/tokens.css in
 * the platform repo): warm paper surfaces under white cards, hairline warm
 * borders, soft two-layer warm shadows, the deployment's primary (default Pico
 * azure), Hanken Grotesk for text and Instrument Serif for page titles. The
 * high-contrast theme is the platform's: black, white and yellow, square
 * corners, no shadows. Surface values are copied, not shared at runtime; the
 * primary may come from the platform (a deployment's color). See
 * docs/architecture.md#look-and-feel.
 */
import {
  createDarkTheme,
  createLightTheme,
  type Theme,
  teamsHighContrastTheme,
} from "@fluentui/react-components";
import { useSyncExternalStore } from "react";
import { brandRamp, DEFAULT_PRIMARY, normalizeHex, textOn, withContrast } from "./brand";

/** Font stacks; also used directly for the display title and the wordmark. */
export const fonts = {
  base: '"Hanken Grotesk", "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif',
  display: '"Instrument Serif", Georgia, "Times New Roman", serif',
  logo: '"Fraunces", Georgia, "Times New Roman", serif',
  mono: '"JetBrains Mono", "Cascadia Mono", Consolas, ui-monospace, monospace',
} as const;

/** Shared geometry: platform radii (px, not rem) and shadows. */
const shape: Partial<Theme> = {
  fontFamilyBase: fonts.base,
  fontFamilyMonospace: fonts.mono,
  borderRadiusMedium: "6px",
  borderRadiusLarge: "8px",
  borderRadiusXLarge: "12px",
};

const PAGE_LIGHT = "#F4EEE2";
const CARD_LIGHT = "#FCF9F1";
const CARD_DARK = "#2B2520";

/** Neutral surfaces, text and borders of the light theme. */
const lightNeutrals: Partial<Theme> = {
  // Surfaces: a parchment page under cream cards.
  colorNeutralBackground1: "#FCF9F1",
  colorNeutralBackground1Hover: "#F8F3E8",
  colorNeutralBackground1Pressed: "#F1EADA",
  colorNeutralBackground1Selected: "#F4EEE2",
  colorNeutralBackground2: "#F4EEE2",
  colorNeutralBackground2Hover: "#ECE4D3",
  colorNeutralBackground2Pressed: "#E5DCC9",
  colorNeutralBackground2Selected: "#ECE4D3",
  colorNeutralBackground3: "#F6EFE2",
  colorSubtleBackgroundHover: "#EFE7D6",
  colorSubtleBackgroundPressed: "#E8DFCC",
  colorSubtleBackgroundSelected: "#ECE4D2",
  // Text: body 10.6:1 on a card, muted above 5.9:1 on page and card.
  colorNeutralForeground1: "#373C44",
  colorNeutralForeground1Hover: "#23262C",
  colorNeutralForeground1Pressed: "#23262C",
  colorNeutralForeground1Selected: "#23262C",
  colorNeutralForeground2: "#4A505A",
  colorNeutralForeground3: "#50565F",
  colorNeutralForeground4: "#50565F",
  // Borders: controls at 3:1 (WCAG 1.4.11), surface edges decorative.
  colorNeutralStroke1: "#7D838E",
  colorNeutralStroke1Hover: "#6B7180",
  colorNeutralStroke1Pressed: "#50565F",
  colorNeutralStroke2: "#C6BBA3",
  colorNeutralStroke3: "#DDD3BF",
  colorNeutralStrokeAccessible: "#50565F",
};

/** Neutral surfaces, text and borders of the dark theme. */
const darkNeutrals: Partial<Theme> = {
  // Surfaces: deep warm brown rather than cool charcoal.
  colorNeutralBackground1: "#2B2520",
  colorNeutralBackground1Hover: "#332C26",
  colorNeutralBackground1Pressed: "#3A332C",
  colorNeutralBackground1Selected: "#362F29",
  colorNeutralBackground2: "#1F1A15",
  colorNeutralBackground2Hover: "#26201B",
  colorNeutralBackground2Pressed: "#2B2520",
  colorNeutralBackground2Selected: "#26201B",
  colorNeutralBackground3: "#25201B",
  colorSubtleBackgroundHover: "#3A332C",
  colorSubtleBackgroundPressed: "#443C34",
  colorSubtleBackgroundSelected: "#3F372F",
  // Text: warm cream.
  colorNeutralForeground1: "#F2EBE0",
  colorNeutralForeground1Hover: "#FBF6EE",
  colorNeutralForeground1Pressed: "#FBF6EE",
  colorNeutralForeground1Selected: "#FBF6EE",
  colorNeutralForeground2: "#D6CDBD",
  colorNeutralForeground3: "#A39A8A",
  colorNeutralForeground4: "#A39A8A",
  colorNeutralStroke1: "#857A6B",
  colorNeutralStroke1Hover: "#9A8F7F",
  colorNeutralStroke1Pressed: "#A39A8A",
  colorNeutralStroke2: "#4A4138",
  colorNeutralStroke3: "#3A332C",
  colorNeutralStrokeAccessible: "#A39A8A",
};

/**
 * Shadow strengths in percent of the ink, per layer (contact, ambient). Each
 * pair mirrors one platform token: `card` is `--atm-card-shadow`, `raised`
 * `--atm-card-shadow-hover`, `dialog` `--elev-3` (src/app/tokens.test.ts).
 */
interface ShadowAlphas {
  card: readonly [number, number];
  raised: readonly [number, number];
  dialog: readonly [number, number];
}

const LIGHT_SHADOW_ALPHAS: ShadowAlphas = { card: [10, 14], raised: [10, 22], dialog: [12, 28] };
const DARK_SHADOW_ALPHAS: ShadowAlphas = { card: [40, 40], raised: [45, 50], dialog: [12, 28] };

/**
 * The shadow ink, as the platform's `--atm-shadow-ink`: a warm brown (light)
 * or black (dark) mixed with the primary.
 */
export const SHADOW_INK = {
  light: { base: "#52381C", share: 65 },
  dark: { base: "#000000", share: 75 },
} as const;

export function shadowInk(mode: "light" | "dark", primary: string): string {
  const { base, share } = SHADOW_INK[mode];
  return `color-mix(in oklab, ${base} ${share}%, ${primary} ${100 - share}%)`;
}

/**
 * Two-layer shadows, as on the web app: a tight contact shadow under a long,
 * faint ambient one, so a card reads as paper resting on paper. shadow4,
 * shadow8 and shadow28 are the platform's card, raised and dialog shadows;
 * the steps between are interpolated.
 */
function warmShadows(ink: string, alphas: ShadowAlphas): Partial<Theme> {
  const a = (alpha: number) => `color-mix(in srgb, ${ink} ${alpha}%, transparent)`;
  const { card, raised, dialog } = alphas;
  const ramp = {
    shadow2: `0 1px 2px ${a(card[0])}`,
    shadow4: `0 1px 2px ${a(card[0])}, 0 8px 24px -10px ${a(card[1])}`,
    shadow8: `0 2px 4px ${a(raised[0])}, 0 18px 40px -12px ${a(raised[1])}`,
    shadow16: `0 2px 5px ${a(raised[0])}, 0 22px 50px -12px ${a(raised[1])}`,
    shadow28: `0 2px 6px ${a(dialog[0])}, 0 24px 60px -12px ${a(dialog[1])}`,
    shadow64: `0 4px 10px ${a(dialog[0])}, 0 36px 80px -18px ${a(dialog[1])}`,
  };
  return {
    ...ramp,
    shadow2Brand: ramp.shadow2,
    shadow4Brand: ramp.shadow4,
    shadow8Brand: ramp.shadow8,
    shadow16Brand: ramp.shadow16,
    shadow28Brand: ramp.shadow28,
    shadow64Brand: ramp.shadow64,
  };
}

/** The high-contrast palette: black, white and a yellow accent, no depth. */
const contrastTheme: Theme = {
  ...teamsHighContrastTheme,
  fontFamilyBase: fonts.base,
  fontFamilyMonospace: fonts.mono,
  borderRadiusSmall: "0px",
  borderRadiusMedium: "0px",
  borderRadiusLarge: "0px",
  borderRadiusXLarge: "0px",
  colorNeutralBackground1: "#000000",
  colorNeutralBackground2: "#000000",
  colorNeutralBackground3: "#000000",
  colorNeutralForeground1: "#FFFFFF",
  colorNeutralForeground2: "#FFFFFF",
  colorNeutralForeground3: "#FFFFFF",
  colorNeutralForeground4: "#FFFFFF",
  colorNeutralStroke1: "#FFFFFF",
  colorNeutralStroke2: "#FFFFFF",
  colorNeutralStrokeAccessible: "#FFFFFF",
  colorBrandBackground: "#FFFF00",
  colorBrandBackgroundHover: "#FFFF66",
  colorBrandBackgroundPressed: "#FFFF66",
  colorBrandBackgroundSelected: "#FFFF00",
  colorNeutralForegroundOnBrand: "#000000",
  colorBrandForeground1: "#FFFF00",
  colorBrandForeground2: "#FFFF00",
  colorBrandForegroundLink: "#FFFF00",
  colorBrandForegroundLinkHover: "#FFFF66",
  colorBrandForegroundLinkPressed: "#FFFF66",
  colorBrandStroke1: "#FFFF00",
  colorCompoundBrandStroke: "#FFFF00",
  colorCompoundBrandBackground: "#FFFF00",
  shadow2: "none",
  shadow4: "none",
  shadow8: "none",
  shadow16: "none",
  shadow28: "none",
  shadow64: "none",
  shadow2Brand: "none",
  shadow4Brand: "none",
  shadow8Brand: "none",
  shadow16Brand: "none",
  shadow28Brand: "none",
  shadow64Brand: "none",
};

/**
 * Filled controls (primary buttons, selected pills) use the primary itself,
 * with white or black text, whichever reads better; hover moves away from
 * the text color, as the web app darkens its buttons.
 */
function filledBrand(primary: string, ramp: ReturnType<typeof brandRamp>): Partial<Theme> {
  const onBrand = textOn(primary);
  const [hover, pressed] = onBrand === "#FFFFFF" ? [ramp[70], ramp[60]] : [ramp[90], ramp[100]];
  return {
    colorBrandBackground: primary,
    colorBrandBackgroundHover: hover,
    colorBrandBackgroundPressed: pressed,
    colorBrandBackgroundSelected: hover,
    colorNeutralForegroundOnBrand: onBrand,
  };
}

export interface Themes {
  light: Theme;
  dark: Theme;
  contrast: Theme;
}

/** The theme Windows asks for. */
export type ThemeMode = "light" | "dark" | "contrast";

/**
 * Both themes for a primary color (`#RRGGBB`); anything else means the
 * default azure. Text-colored accents keep 4.5:1 and control edges 3:1
 * against their surfaces, whatever color a deployment picks.
 */
export function createThemes(primary: string | null | undefined): Themes {
  const base = normalizeHex(primary) ?? DEFAULT_PRIMARY;
  const ramp = brandRamp(base);

  const lightText = withContrast(base, PAGE_LIGHT, 4.5, "darker");
  const lightTextStrong = withContrast(base, PAGE_LIGHT, 7, "darker");
  const lightEdge = withContrast(base, CARD_LIGHT, 3, "darker");
  const light: Theme = {
    ...createLightTheme(ramp),
    ...shape,
    ...lightNeutrals,
    ...warmShadows(shadowInk("light", base), LIGHT_SHADOW_ALPHAS),
    ...filledBrand(base, ramp),
    colorBrandForeground1: lightText,
    colorBrandForeground2: lightTextStrong,
    colorBrandForegroundLink: lightText,
    colorBrandForegroundLinkHover: lightTextStrong,
    colorBrandForegroundLinkPressed: lightTextStrong,
    colorBrandStroke1: lightEdge,
    colorCompoundBrandStroke: lightEdge,
    colorCompoundBrandStrokeHover: lightTextStrong,
    colorCompoundBrandBackground: lightEdge,
    colorCompoundBrandBackgroundHover: lightTextStrong,
  };

  const darkText = withContrast(base, CARD_DARK, 4.5, "lighter");
  const darkTextStrong = withContrast(base, CARD_DARK, 7, "lighter");
  const dark: Theme = {
    ...createDarkTheme(ramp),
    ...shape,
    ...darkNeutrals,
    ...warmShadows(shadowInk("dark", base), DARK_SHADOW_ALPHAS),
    ...filledBrand(base, ramp),
    colorBrandForeground1: darkText,
    colorBrandForeground2: darkTextStrong,
    colorBrandForegroundLink: darkText,
    colorBrandForegroundLinkHover: darkTextStrong,
    colorBrandForegroundLinkPressed: darkTextStrong,
    colorBrandStroke1: darkText,
    colorCompoundBrandStroke: darkText,
    colorCompoundBrandStrokeHover: darkTextStrong,
    colorCompoundBrandBackground: darkText,
    colorCompoundBrandBackgroundHover: darkTextStrong,
  };

  return { light, dark, contrast: contrastTheme };
}

const DARK_QUERY = "(prefers-color-scheme: dark)";
/** A Windows contrast theme; the same query the web app and stylesheets use. */
export const CONTRAST_QUERY = "(forced-colors: active), (prefers-contrast: more)";

function currentMode(): ThemeMode {
  if (window.matchMedia(CONTRAST_QUERY).matches) return "contrast";
  return window.matchMedia(DARK_QUERY).matches ? "dark" : "light";
}

function subscribe(onChange: () => void): () => void {
  const lists = [window.matchMedia(DARK_QUERY), window.matchMedia(CONTRAST_QUERY)];
  for (const list of lists) list.addEventListener("change", onChange);
  return () => {
    for (const list of lists) list.removeEventListener("change", onChange);
  };
}

/** Follows the Windows light, dark and contrast settings live. */
export function useThemeMode(): ThemeMode {
  return useSyncExternalStore(subscribe, currentMode, () => "light");
}
