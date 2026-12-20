import { describe, expect, it } from "vitest";
import { clientConfig } from "@/mocks/fixtures";
import {
  brandRamp,
  contrast,
  DEFAULT_PRIMARY,
  normalizeHex,
  primaryFromConfig,
  textOn,
  withContrast,
} from "./brand";
import { createThemes } from "./theme";

// Pico variants the platform ships, plus colors an operator might pick.
const PRIMARIES = [
  DEFAULT_PRIMARY,
  "#00B478", // jade
  "#E48500", // pumpkin
  "#D47DE4", // purple
  "#F5F5F0", // nearly white
  "#111111", // nearly black
  "#FFEE00", // bright yellow
];

describe("normalizeHex", () => {
  it("accepts #RRGGBB in any case and rejects everything else", () => {
    expect(normalizeHex(" #0172ad ")).toBe("#0172AD");
    for (const bad of [null, undefined, "", "0172AD", "#0172A", "#0172ADFF", "red", "#GGGGGG"]) {
      expect(normalizeHex(bad)).toBeNull();
    }
  });
});

describe("primaryFromConfig", () => {
  it("takes the platform's color, and null for the stock azure or a bad value", () => {
    expect(primaryFromConfig({ ...clientConfig, theme: { primary: "#00b478" } })).toBe("#00B478");
    expect(primaryFromConfig({ ...clientConfig, theme: { primary: null } })).toBeNull();
    expect(primaryFromConfig({ ...clientConfig, theme: { primary: "teal" } })).toBeNull();
    expect(primaryFromConfig(undefined)).toBeNull();
  });
});

describe("contrast", () => {
  it("matches the WCAG reference values", () => {
    expect(contrast("#FFFFFF", "#000000")).toBeCloseTo(21, 5);
    expect(contrast("#777777", "#FFFFFF")).toBeCloseTo(4.48, 2);
    expect(contrast("#ABCDEF", "#ABCDEF")).toBe(1);
  });
});

describe("brandRamp", () => {
  it("pins the primary at step 80 and runs from dark to light", () => {
    const ramp = brandRamp(DEFAULT_PRIMARY);
    const steps = Object.keys(ramp).map(Number);
    expect(steps).toEqual([10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120, 130, 140, 150, 160]);
    expect(ramp[80]).toBe(DEFAULT_PRIMARY);
    for (const value of Object.values(ramp)) expect(value).toMatch(/^#[0-9A-F]{6}$/);
    expect(contrast(ramp[10], "#000000")).toBeLessThan(contrast(ramp[160], "#000000"));
  });
});

describe("withContrast", () => {
  it("keeps a color that already reaches the ratio", () => {
    expect(withContrast("#0172AD", "#FFFFFF", 4.5, "darker")).toBe("#0172AD");
  });

  it("darkens or lightens until it does", () => {
    const darker = withContrast("#E48500", "#FFFFFF", 4.5, "darker");
    expect(contrast(darker, "#FFFFFF")).toBeGreaterThanOrEqual(4.5);
    const lighter = withContrast("#0172AD", "#2B2520", 4.5, "lighter");
    expect(contrast(lighter, "#2B2520")).toBeGreaterThanOrEqual(4.5);
  });
});

describe("createThemes", () => {
  it.each(PRIMARIES)("keeps brand text and edges readable for %s", (primary) => {
    const { light, dark } = createThemes(primary);

    expect(
      contrast(light.colorNeutralForegroundOnBrand, light.colorBrandBackground),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      contrast(light.colorBrandForeground1, light.colorNeutralBackground2),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      contrast(light.colorBrandForegroundLink, light.colorNeutralBackground1),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      contrast(light.colorCompoundBrandStroke, light.colorNeutralBackground1),
    ).toBeGreaterThanOrEqual(3);

    expect(
      contrast(dark.colorNeutralForegroundOnBrand, dark.colorBrandBackground),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      contrast(dark.colorBrandForeground1, dark.colorNeutralBackground1),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      contrast(dark.colorBrandForegroundLink, dark.colorNeutralBackground2),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      contrast(dark.colorCompoundBrandStroke, dark.colorNeutralBackground1),
    ).toBeGreaterThanOrEqual(3);
  });

  it("falls back to the default azure for a missing or malformed color", () => {
    const fallback = createThemes(null);
    expect(fallback.light.colorBrandBackground).toBe(DEFAULT_PRIMARY);
    expect(createThemes("not a color").light).toEqual(fallback.light);
  });

  it("puts black text on a light primary", () => {
    expect(textOn("#E48500")).toBe("#000000");
    expect(createThemes("#E48500").light.colorNeutralForegroundOnBrand).toBe("#000000");
  });
  it.each(PRIMARIES)("keeps the high-contrast theme black, white and yellow for %s", (primary) => {
    const { contrast: hc } = createThemes(primary);
    // The deployment's color never reaches the high-contrast theme.
    expect(hc.colorBrandBackground).toBe("#FFFF00");
    expect(contrast(hc.colorNeutralForeground1, hc.colorNeutralBackground1)).toBe(21);
    expect(contrast(hc.colorNeutralForeground3, hc.colorNeutralBackground2)).toBe(21);
    expect(
      contrast(hc.colorNeutralForegroundOnBrand, hc.colorBrandBackground),
    ).toBeGreaterThanOrEqual(7);
    expect(
      contrast(hc.colorBrandForegroundLink, hc.colorNeutralBackground1),
    ).toBeGreaterThanOrEqual(7);
    expect(contrast(hc.colorNeutralStroke1, hc.colorNeutralBackground1)).toBe(21);
    expect(hc.borderRadiusXLarge).toBe("0px");
    expect(hc.shadow4).toBe("none");
  });

  it("draws every shadow in two warm layers in light and dark", () => {
    const { light, dark } = createThemes(null);
    for (const theme of [light, dark]) {
      for (const shadow of [theme.shadow4, theme.shadow8, theme.shadow16, theme.shadow28]) {
        expect(shadow.split("),").length).toBe(2);
        expect(shadow).toContain("color-mix");
      }
    }
    expect(light.shadow4).toContain("#52381C");
  });
});
