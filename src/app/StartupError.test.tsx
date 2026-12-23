import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { createI18n } from "@/i18n";
import { StartupErrorApp } from "./StartupError";

describe("StartupErrorApp", () => {
  it("says what happened and offers a retry", async () => {
    const onRetry = vi.fn(() => Promise.resolve());
    render(<StartupErrorApp i18n={await createI18n()} onRetry={onRetry} />);

    expect(
      screen.getByRole("heading", { name: "UniAiKit lässt sich nicht starten" }),
    ).toBeVisible();
    expect(screen.getByRole("alert")).toHaveTextContent("Beim Starten ist etwas schiefgegangen");

    await userEvent.setup().click(screen.getByRole("button", { name: "Erneut versuchen" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("is available in English", async () => {
    render(<StartupErrorApp i18n={await createI18n("en")} onRetry={() => Promise.resolve()} />);

    expect(screen.getByRole("heading", { name: "UniAiKit Can't Start" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Try Again" })).toBeEnabled();
  });
});
