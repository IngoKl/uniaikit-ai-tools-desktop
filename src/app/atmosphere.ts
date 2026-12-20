/**
 * The atmosphere behind and on the content, as on the web app: a fine paper
 * grain on the page and on every surface, a dot grid and a soft glow tinted
 * with the primary. Felt more than seen; none in high contrast.
 *
 * The SVGs are copies of the meta repo's assets/graphics/grain/ and
 * dot-grid.svg. The grain's strength is baked into each file (a background
 * layer has no opacity of its own); at the worst speck muted text keeps 5:1.
 * The theme root sets the grain per mode as two custom properties, so every
 * surface takes the right one without knowing the mode.
 *
 * It also sets the page's ink, the values of the platform's tokens.css:
 * selected text takes a warm highlighter, never the primary, so a selection
 * never reads as a link or a pressed control; the scrollbar takes the
 * paper's edge color. Forced colors replace both with the system's own.
 */
import { makeStyles, tokens } from "@fluentui/react-components";
import dotGrid from "@/assets/atmosphere/dot-grid.svg";
import pageDark from "@/assets/atmosphere/page-dark.svg";
import pageLight from "@/assets/atmosphere/page-light.svg";
import surfaceDark from "@/assets/atmosphere/surface-dark.svg";
import surfaceLight from "@/assets/atmosphere/surface-light.svg";

/** The page's grain layer: `backgroundImage: PAGE_GRAIN` over the page color. */
export const PAGE_GRAIN = "var(--uak-page-grain, none)";
/** A surface's grain layer: `backgroundImage: SURFACE_GRAIN` over the card color. */
export const SURFACE_GRAIN = "var(--uak-surface-grain, none)";

export const useAtmosphereStyles = makeStyles({
  light: {
    "--uak-page-grain": `url("${pageLight}")`,
    "--uak-surface-grain": `url("${surfaceLight}")`,
    scrollbarColor: "#C9BFAF transparent",
    "& ::selection": { backgroundColor: "#F2E2B6", color: "#23262C" },
  },
  dark: {
    "--uak-page-grain": `url("${pageDark}")`,
    "--uak-surface-grain": `url("${surfaceDark}")`,
    scrollbarColor: "#5A4C3E transparent",
    "& ::selection": { backgroundColor: "#5C4626", color: "#F5EDE0" },
  },
  contrast: {
    "--uak-page-grain": "none",
    "--uak-surface-grain": "none",
    scrollbarColor: "#FFFFFF transparent",
    "& ::selection": { backgroundColor: "#FFFF00", color: "#000000" },
  },
  /** Fixed behind everything in the window; render it only outside high contrast. */
  layers: {
    position: "fixed",
    inset: 0,
    zIndex: -1,
    pointerEvents: "none",
    "@media print": { display: "none" },
  },
  dots: {
    position: "absolute",
    inset: 0,
    backgroundColor: tokens.colorBrandBackground,
    maskImage: `url("${dotGrid}")`,
    maskRepeat: "repeat",
    maskSize: "24px 24px",
    opacity: 0.1,
  },
  glow: {
    position: "absolute",
    top: "-25vh",
    left: "50%",
    width: "140vw",
    height: "90vh",
    transform: "translateX(-50%)",
    backgroundImage: `radial-gradient(ellipse at center top, color-mix(in srgb, ${tokens.colorBrandBackground} 10%, transparent) 0%, color-mix(in srgb, ${tokens.colorBrandBackground} 4%, transparent) 35%, transparent 72%)`,
    filter: "blur(40px)",
  },
  dotsDark: { opacity: 0.14 },
  glowDark: {
    backgroundImage: `radial-gradient(ellipse at center top, color-mix(in srgb, ${tokens.colorBrandBackground} 14%, transparent) 0%, color-mix(in srgb, ${tokens.colorBrandBackground} 6%, transparent) 35%, transparent 72%)`,
  },
});
