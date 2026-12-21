import { act, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { createFakeScreenAgent } from "@/platform/fakeScreenAgent";
import { renderAgentInk } from "@/test/renderApp";
import { clampText, estimate, keepInside } from "./AgentInk";

describe("Agent ink", () => {
  it("draws every kind of mark with its text as plain text, never as markup", async () => {
    const agent = createFakeScreenAgent({
      ink: [
        { kind: "point", x: 100, y: 100, label: "<b>Hier</b> klicken" },
        { kind: "box", x: 200, y: 200, w: 120, h: 60, label: "**Bereich**" },
        {
          kind: "arrow",
          x1: 400,
          y1: 300,
          x2: 300,
          y2: 200,
          label: "[Dorthin](https://example.org)",
        },
        { kind: "note", x: 50, y: 400, text: "<img src=x onerror=alert(1)> Notiz" },
      ],
    });
    const { container } = renderAgentInk(agent);

    expect(await screen.findByText("<b>Hier</b> klicken")).toBeInTheDocument();
    expect(screen.getByText("**Bereich**")).toBeInTheDocument();
    expect(screen.getByText("[Dorthin](https://example.org)")).toBeInTheDocument();
    expect(screen.getByText("<img src=x onerror=alert(1)> Notiz")).toBeInTheDocument();
    expect(container.querySelector("b, img, a, strong")).toBeNull();
    // A ring and a dot, a frame, a line with its head: the shapes are there.
    expect(container.querySelectorAll("circle").length).toBeGreaterThan(1);
    expect(container.querySelectorAll("rect").length).toBeGreaterThan(0);
    expect(container.querySelectorAll("line").length).toBeGreaterThan(0);
    expect(container.querySelectorAll("polygon").length).toBeGreaterThan(0);
    // Visual only: the pill's live region speaks it.
    expect(screen.getByTestId("agent-ink")).toHaveAttribute("aria-hidden", "true");
  });

  it("pulls the marks again when told they changed, and draws a confirmation's targets", async () => {
    const agent = createFakeScreenAgent({ ink: [] });
    const { container } = renderAgentInk(agent);
    expect(container.querySelectorAll("foreignObject")).toHaveLength(0);

    act(() =>
      agent.setInk([
        { kind: "target", x: 80, y: 90, n: 1 },
        { kind: "target_arrow", x1: 10, y1: 10, x2: 200, y2: 120, n: 2 },
      ]),
    );

    await waitFor(() => expect(container.textContent).toContain("1"));
    expect(container.textContent).toContain("2");
    expect(container.querySelectorAll("polygon")).toHaveLength(1);
    act(() => agent.setInk([]));
    await waitFor(() => expect(container.querySelectorAll("circle")).toHaveLength(0));
  });

  it("clamps long texts and keeps boxes inside the window", () => {
    expect(Array.from(clampText("x".repeat(500), 120))).toHaveLength(120);
    expect(clampText("kurz", 120)).toBe("kurz");
    const view = { width: 800, height: 600 };
    const size = estimate("Eine Notiz", 260, view);
    expect(keepInside(790, 590, size, view)).toEqual({
      x: 800 - size.width - 8,
      y: 600 - size.height - 8,
    });
    expect(keepInside(-50, -50, size, view)).toEqual({ x: 8, y: 8 });
  });

  it("does not draw a mark it does not know or with a broken number", () => {
    const agent = createFakeScreenAgent({
      ink: [
        { kind: "spiral", x: 1, y: 1 } as never,
        { kind: "point", x: Number.NaN, y: 1, label: "kaputt" },
      ],
    });
    const { container } = renderAgentInk(agent);
    expect(container.querySelectorAll("circle")).toHaveLength(0);
    expect(screen.queryByText("kaputt")).not.toBeInTheDocument();
  });
});
