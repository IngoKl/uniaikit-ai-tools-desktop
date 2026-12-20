/**
 * The theme follows the platform's design tokens.
 *
 * contract/tokens.css is the platform's tokens.css as committed
 * (`npm run tokens:sync`). The theme copies its values rather than loading
 * them, so this test is what keeps the two in step: when the platform changes
 * a surface, text, edge, shadow or the text selection, sync and this test
 * names what the theme must follow.
 */
import { describe, expect, it } from "vitest";
import tokensCss from "../../contract/tokens.css?raw";
import { INK_DETAILS } from "./atmosphere";
import { DEFAULT_PRIMARY } from "./brand";
import { createThemes, SHADOW_INK, shadowInk } from "./theme";

const LIGHT_DEFAULTS = ":root";
const LIGHT = ':root[data-theme="light"]';
const DARK = '[data-theme="dark"]';
const CONTRAST = ':root[data-theme="high-contrast"]';

const CSS = tokensCss.replace(/\/\*[\s\S]*?\*\//g, "");

/** The custom properties a top-level rule declares, whitespace collapsed. */
function declarations(selector: string): Map<string, string> {
  const escaped = selector.replace(/[[\]().*+?^$|\\"]/g, "\\$&");
  const start = CSS.search(new RegExp(`^${escaped}\\s*\\{`, "m"));
  if (start < 0) throw new Error(`contract/tokens.css has no rule ${selector}`);
  const body = CSS.slice(CSS.indexOf("{", start) + 1, CSS.indexOf("}", start));
  const found = new Map<string, string>();
  for (const match of body.matchAll(/--([\w-]+)\s*:\s*([^;]+);/g)) {
    found.set(`--${match[1]}`, (match[2] ?? "").replace(/\s+/g, " ").trim());
  }
  return found;
}

function token(selector: string, name: string): string {
  const value = declarations(selector).get(name);
  if (value === undefined) throw new Error(`${selector} does not declare ${name}`);
  return value;
}

/** `#fff`, `#F6F3EE`, `rgb(82, 56, 28)` or `black` as `#RRGGBB`. */
function hex(color: string): string {
  const named: Record<string, string> = { black: "#000000", white: "#FFFFFF" };
  const value = named[color.toLowerCase()] ?? color;
  const rgb = value.match(/^rgb\(\s*(\d+),\s*(\d+),\s*(\d+)\s*\)$/);
  if (rgb) {
    return `#${rgb
      .slice(1, 4)
      .map((part) => Number(part).toString(16).padStart(2, "0"))
      .join("")}`.toUpperCase();
  }
  const short = value.match(/^#([0-9a-f]{3})$/i);
  if (short) return `#${[...(short[1] ?? "")].map((d) => d + d).join("")}`.toUpperCase();
  return value.toUpperCase();
}

const themes = createThemes(null);

/** Platform token → Fluent token, for both the light and the dark theme. */
const NEUTRALS = [
  ["--pico-background-color", "colorNeutralBackground2"],
  ["--pico-card-background-color", "colorNeutralBackground1"],
  ["--pico-card-sectioning-background-color", "colorNeutralBackground3"],
  ["--pico-color", "colorNeutralForeground1"],
  ["--pico-muted-color", "colorNeutralForeground3"],
  ["--pico-card-border-color", "colorNeutralStroke2"],
  ["--pico-form-element-border-color", "colorNeutralStroke1"],
] as const;

describe("the theme follows the platform's tokens", () => {
  it.each([
    ["light", LIGHT],
    ["dark", DARK],
  ] as const)("%s surfaces, text and edges", (mode, selector) => {
    for (const [platform, fluent] of NEUTRALS) {
      expect(themes[mode][fluent], `${fluent} ← ${platform}`).toBe(hex(token(selector, platform)));
    }
  });

  it("high-contrast surfaces, text, edges and accent", () => {
    const { contrast } = themes;
    const pairs = [
      ["--pico-background-color", "colorNeutralBackground1"],
      ["--pico-card-background-color", "colorNeutralBackground1"],
      ["--pico-color", "colorNeutralForeground1"],
      ["--pico-muted-color", "colorNeutralForeground3"],
      ["--pico-card-border-color", "colorNeutralStroke2"],
      ["--pico-form-element-border-color", "colorNeutralStroke1"],
      ["--pico-primary-background", "colorBrandBackground"],
      ["--pico-form-element-focus-color", "colorBrandStroke1"],
    ] as const;
    for (const [platform, fluent] of pairs) {
      expect(contrast[fluent], `${fluent} ← ${platform}`).toBe(hex(token(CONTRAST, platform)));
    }
    expect(token(CONTRAST, "--atm-card-shadow")).toBe("none");
    expect(contrast.shadow4).toBe("none");
    expect(contrast.shadow8).toBe("none");
  });

  it.each([
    ["light", LIGHT_DEFAULTS],
    ["dark", DARK],
  ] as const)("the %s shadow ink", (mode, selector) => {
    const ink = token(selector, "--atm-shadow-ink").match(/^color-mix\(in oklab, (.+?) (\d+)%,/);
    expect(ink, "--atm-shadow-ink is a color-mix of a base and the primary").not.toBeNull();
    expect(SHADOW_INK[mode].base).toBe(hex(ink?.[1] ?? ""));
    expect(SHADOW_INK[mode].share).toBe(Number(ink?.[2]));
  });

  it.each([
    ["light", LIGHT_DEFAULTS],
    ["dark", DARK],
  ] as const)("the %s card, raised and dialog shadows", (mode, selector) => {
    const ink = shadowInk(mode, DEFAULT_PRIMARY);
    const expected = (value: string) => value.replaceAll("var(--atm-shadow-ink)", ink);
    const theme = themes[mode];
    expect(theme.shadow4).toBe(expected(token(selector, "--atm-card-shadow")));
    expect(theme.shadow8).toBe(expected(token(selector, "--atm-card-shadow-hover")));
    // --elev-3 is declared once; each theme fills in its own ink.
    expect(theme.shadow28).toBe(expected(token(LIGHT_DEFAULTS, "--elev-3")));
  });

  it.each([
    ["light", LIGHT_DEFAULTS],
    ["dark", DARK],
    ["contrast", CONTRAST],
  ] as const)("the %s text selection and scrollbar", (mode, selector) => {
    const details = INK_DETAILS[mode];
    expect(details.selectionBg).toBe(hex(token(selector, "--selection-bg")));
    expect(details.selectionInk).toBe(hex(token(selector, "--selection-ink")));
    expect(details.scrollbarThumb).toBe(hex(token(selector, "--scrollbar-thumb")));
  });
});
