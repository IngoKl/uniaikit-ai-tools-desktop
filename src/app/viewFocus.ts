/**
 * Where a view starts after a navigation. The next view starts at its top, not
 * where the last one was scrolled to.
 *
 * A navigation often takes the focused element away with the old view (a
 * tool's card, the back button). The browser then leaves the focus on the page
 * body: a screen reader says nothing and Tab starts over at the top of the
 * window. So the title of the view that opened takes it. An element that is
 * still there keeps the focus (the rail's tab), and so does one the view
 * focuses itself.
 */
import { useRouterState } from "@tanstack/react-router";
import { type RefObject, useEffect, useRef } from "react";

/** Nothing has the focus, or something that no longer shows (a narrow window hides the chat list). */
function focusIsLost(): boolean {
  const active = document.activeElement;
  return active === null || active === document.body || !active.checkVisibility();
}

/** Focuses an element that is no control: focusable from script, and only while it has the focus. */
function focusText(element: HTMLElement) {
  if (!element.hasAttribute("tabindex")) {
    element.tabIndex = -1;
    element.addEventListener("blur", function release() {
      // Still the active element: the window lost the focus, not the element.
      if (document.activeElement === element) return;
      element.removeEventListener("blur", release);
      element.removeAttribute("tabindex");
    });
  }
  element.focus({ preventScroll: true });
}

/** Whether the title shows while the view is at its top; a narrow window has the chat list above it. */
function isInSight(title: HTMLElement, view: HTMLElement): boolean {
  return title.getBoundingClientRect().top <= view.getBoundingClientRect().bottom;
}

/**
 * Shows the next view from its top and keeps the focus in it; the ref goes on
 * the shell's `main`, which scrolls. While the view has no title yet, or has it
 * further down, `main` holds the focus.
 */
export function useViewFocus(): RefObject<HTMLElement | null> {
  const main = useRef<HTMLElement>(null);
  // Set after the new view has rendered and run its own effects.
  const arrived = useRouterState({ select: (state) => state.resolvedLocation?.href });
  const previous = useRef<string | undefined>(undefined);
  useEffect(() => {
    const from = previous.current;
    previous.current = arrived;
    const view = main.current;
    // The view the app starts with leaves the focus at the top of the window.
    if (view === null || from === undefined || from === arrived) return;
    const lost = focusIsLost();
    // The person is still in the view: on another page of a list, in another tab.
    if (!lost && view.contains(document.activeElement)) return;
    view.scrollTop = 0;
    if (!lost) return;
    const title = view.querySelector("h1");
    focusText(title !== null && isInSight(title, view) ? title : view);
  }, [arrived]);
  return main;
}

/** The ref of a view's title: one that comes with the view's data takes the focus over from `main`. */
export function viewTitle(title: HTMLHeadingElement | null) {
  const main = title?.closest("main");
  if (title && main && main === document.activeElement) focusText(title);
}
