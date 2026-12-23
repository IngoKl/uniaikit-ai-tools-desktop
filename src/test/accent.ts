import { tokens } from "@fluentui/react-components";
import { within } from "@testing-library/react";

/**
 * The buttons of `view` in the accent color, which marks the view's one main
 * action. A button that waits is grey and does not count. Fluent keeps a
 * button's `appearance` in its styles only, so the color is what a test can see.
 */
export function accentButtons(view: HTMLElement): HTMLElement[] {
  const probe = document.createElement("span");
  probe.style.backgroundColor = tokens.colorBrandBackground;
  view.append(probe);
  const accent = getComputedStyle(probe).backgroundColor;
  probe.remove();
  return within(view)
    .queryAllByRole("button")
    .filter((button) => getComputedStyle(button).backgroundColor === accent);
}
