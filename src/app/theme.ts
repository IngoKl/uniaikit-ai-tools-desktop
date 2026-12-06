/**
 * Light and dark themes that follow Windows and resemble the web app.
 *
 * The controls are Fluent (native Windows behaviour, Narrator support); the
 * look borrows the platform's design tokens (uniaikitutilities/tokens.css in
 * the platform repo): warm paper surfaces under white cards, hairline warm
 * borders, soft warm shadows, the deployment's primary (default Pico azure),
 * Hanken Grotesk for text and Instrument Serif for page titles. Surface values
 * are copied, not shared at runtime; the primary may come from the platform
 * (a deployment's colour). See docs/decisions/0005-visual-design.md.
 */
import { createDarkTheme, createLightTheme, type Theme } from "@fluentui/react-components";
import { useSyncExternalStore } from "react";
import { brandRamp, DEFAULT_PRIMARY, normalizeHex, textOn, withContrast } from "./brand";

/** Font stacks; also used directly for the display title and the wordmark. */
export const fonts = {
  base: '"Hanken Grotesk", "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif',
  display: '"Instrument Serif", Georgia, "Times New Roman", serif',
  logo: '"Fraunces", Georgia, "Times New Roman", serif',
  mono: '"Cascadia Mono", Consolas, ui-monospace, monospace',
} as const;

/** Shared geometry: platform radii (px, not rem) and shadows. */
const shape: Partial<Theme> = {
  fontFamilyBase: fonts.base,
  fontFamilyMonospace: fonts.mono,
  borderRadiusMedium: "6px",
  borderRadiusLarge: "8px",
  borderRadiusXLarge: "12px",
};

const PAGE_LIGHT = "#F6F3EE";
const CARD_DARK = "#2B2520";

/** Neutral surfaces, text and borders of the light theme. */
const lightNeutrals: Partial<Theme> = {
  // Surfaces: a warm page under white cards.
  colorNeutralBackground1: "#FFFFFF",
  colorNeutralBackground1Hover: "#FAF8F5",
  colorNeutralBackground1Pressed: "#F2EEE8",
  colorNeutralBackground1Selected: "#F6F3EE",
  colorNeutralBackground2: "#F6F3EE",
  colorNeutralBackground2Hover: "#F0ECE5",
  colorNeutralBackground2Pressed: "#EAE5DD",
  colorNeutralBackground2Selected: "#F0ECE5",
  colorNeutralBackground3: "#FAF8F5",
  colorSubtleBackgroundHover: "#F2EEE8",
  colorSubtleBackgroundPressed: "#EAE5DD",
  colorSubtleBackgroundSelected: "#EFEAE3",
  // Text: body 11:1 on a card, muted above 4.5:1 on page and card.
  colorNeutralForeground1: "#373C44",
  colorNeutralForeground1Hover: "#23262C",
  colorNeutralForeground1Pressed: "#23262C",
  colorNeutralForeground1Selected: "#23262C",
  colorNeutralForeground2: "#4A505A",
  colorNeutralForeground3: "#5B616E",
  colorNeutralForeground4: "#5B616E",
  // Borders: controls at 3:1 (WCAG 1.4.11), surface edges decorative.
  colorNeutralStroke1: "#7D838E",
  colorNeutralStroke1Hover: "#6B7180",
  colorNeutralStroke1Pressed: "#5B616E",
  colorNeutralStroke2: "#CCC5B9",
  colorNeutralStroke3: "#E3DDD3",
  colorNeutralStrokeAccessible: "#5B616E",
  // Elevation: warm ink, resting and raised.
  shadow4: "0 8px 22px -8px rgba(54, 70, 78, 0.18)",
  shadow8: "0 18px 40px -10px rgba(54, 70, 78, 0.26)",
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
  shadow4: "0 8px 22px -8px rgba(0, 0, 0, 0.45)",
  shadow8: "0 18px 40px -10px rgba(0, 0, 0, 0.55)",
};

/**
 * Filled controls (primary buttons, selected pills) use the primary itself,
 * with white or black text, whichever reads better; hover moves away from
 * the text colour, as the web app darkens its buttons.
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
}

/**
 * Both themes for a primary colour (`#RRGGBB`); anything else means the
 * default azure. Text-coloured accents keep 4.5:1 and control edges 3:1
 * against their surfaces, whatever colour a deployment picks.
 */
export function createThemes(primary: string | null | undefined): Themes {
  const base = normalizeHex(primary) ?? DEFAULT_PRIMARY;
  const ramp = brandRamp(base);

  const lightText = withContrast(base, PAGE_LIGHT, 4.5, "darker");
  const lightTextStrong = withContrast(base, PAGE_LIGHT, 7, "darker");
  const lightEdge = withContrast(base, "#FFFFFF", 3, "darker");
  const light: Theme = {
    ...createLightTheme(ramp),
    ...shape,
    ...lightNeutrals,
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

  return { light, dark };
}

const DARK_QUERY = "(prefers-color-scheme: dark)";

function subscribe(onChange: () => void): () => void {
  const media = window.matchMedia(DARK_QUERY);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

/** Follows the Windows light/dark setting live. */
export function usePrefersDark(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(DARK_QUERY).matches,
    () => false,
  );
}
