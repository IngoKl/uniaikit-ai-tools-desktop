import { FluentProvider, webLightTheme } from "@fluentui/react-components";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { StrictMode, useState } from "react";
import { I18nextProvider } from "react-i18next";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createI18n } from "@/i18n";
import { KeptView, KeptViewsProvider } from "./keptViews";

const i18n = await createI18n("de");

const shell = (view: ReactNode) => (
  <StrictMode>
    <I18nextProvider i18n={i18n}>
      <FluentProvider theme={webLightTheme}>
        <KeptViewsProvider>
          <header>Rahmen</header>
          <main>{view}</main>
        </KeptViewsProvider>
      </FluentProvider>
    </I18nextProvider>
  </StrictMode>
);

function Counter({ label }: { label: string }) {
  const [count, setCount] = useState(0);
  return (
    <button type="button" onClick={() => setCount(count + 1)}>
      {`${label} ${count}`}
    </button>
  );
}

function Broken(): ReactNode {
  throw new Error("kaputt");
}

const counter = (id: string, label = id) => (
  <KeptView id={id}>
    <Counter label={label} />
  </KeptView>
);
const elsewhere = <p>Andere Ansicht</p>;

describe("KeptView", () => {
  afterEach(() => vi.restoreAllMocks());

  it("stands in its place and is as it was left when the person comes back", async () => {
    const user = userEvent.setup();
    const { rerender } = render(shell(counter("a")));
    expect(screen.getByRole("main")).toContainElement(screen.getByRole("button", { name: "a 0" }));
    await user.click(screen.getByRole("button", { name: "a 0" }));

    rerender(shell(elsewhere));
    expect(screen.queryByRole("button")).not.toBeInTheDocument();

    rerender(shell(counter("a")));
    expect(screen.getByRole("main")).toContainElement(screen.getByRole("button", { name: "a 1" }));
  });

  it("keeps every view for itself", async () => {
    const user = userEvent.setup();
    const { rerender } = render(shell(counter("a")));
    await user.click(screen.getByRole("button", { name: "a 0" }));

    rerender(shell(counter("b")));
    expect(screen.getAllByRole("button")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "b 0" })).toBeVisible();

    rerender(shell(counter("a")));
    expect(screen.getAllByRole("button")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "a 1" })).toBeVisible();
  });

  it("shows what it is given now, without starting over", async () => {
    const user = userEvent.setup();
    const { rerender } = render(shell(counter("a", "alt")));
    await user.click(screen.getByRole("button", { name: "alt 0" }));
    rerender(shell(counter("a", "neu")));
    expect(screen.getByRole("button", { name: "neu 1" })).toBeVisible();
  });

  it("says in its own place that it cannot be shown, and leaves the rest alone", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { rerender } = render(
      shell(
        <KeptView id="a">
          <Broken />
        </KeptView>,
      ),
    );
    expect(screen.getByRole("main")).toContainElement(screen.getByRole("alert"));
    expect(screen.getByText("Rahmen")).toBeVisible();

    rerender(shell(elsewhere));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByText("Andere Ansicht")).toBeVisible();
  });
});
