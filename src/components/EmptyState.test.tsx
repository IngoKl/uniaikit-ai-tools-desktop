import { FluentProvider, webLightTheme } from "@fluentui/react-components";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { EmptyState } from "./EmptyState";
import { parseSketch, SKETCHES, sketchPaths } from "./Sketch";

describe("sketches", () => {
  it.each(SKETCHES)("draws %s from its bundled file", (name) => {
    const paths = sketchPaths(name);
    expect(paths.length).toBeGreaterThan(0);
    for (const path of paths) {
      expect(path.d).toMatch(/^M/);
      expect(Number(path.width)).toBeGreaterThan(0);
    }
  });

  it("reads the paths of a sketch file in drawing order", () => {
    const source =
      '<svg><path d="M1 1 L2 2" stroke-width="2.25" pathLength="1"/><path d="M3 3" stroke-width="1.25" pathLength="1"/></svg>';
    expect(parseSketch(source)).toEqual([
      { d: "M1 1 L2 2", width: "2.25" },
      { d: "M3 3", width: "1.25" },
    ]);
  });
});

describe("EmptyState", () => {
  it("is a status with its title, text and action, and a hidden sketch", () => {
    render(
      <FluentProvider theme={webLightTheme}>
        <EmptyState
          sketch="seedling"
          title="Noch keine Läufe"
          text="Wenn du ein Werkzeug ausführst, erscheint es hier."
          action={<button type="button">Los</button>}
        />
      </FluentProvider>,
    );
    const status = screen.getByRole("status");
    expect(status).toHaveTextContent("Noch keine Läufe");
    expect(status).toHaveTextContent("Wenn du ein Werkzeug ausführst, erscheint es hier.");
    expect(screen.getByRole("button", { name: "Los" })).toBeVisible();
    const svg = status.querySelector("svg");
    expect(svg).toHaveAttribute("aria-hidden", "true");
    expect(svg?.querySelectorAll("path").length).toBeGreaterThan(0);
    // The title is not a heading: an empty state stays out of the outline.
    expect(screen.queryByRole("heading")).toBeNull();
  });
});
