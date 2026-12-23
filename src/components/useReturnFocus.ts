/**
 * Puts focus back when a dialog closes that opens from state, not from a
 * `DialogTrigger`: Fluent does not restore focus for those by itself. What
 * had focus when the dialog opened gets it again; when that element is gone,
 * `returnFocusTo` says where focus goes, if given.
 */
import { useEffect, useRef } from "react";

function focusable(el: Element | null): el is HTMLElement {
  return el instanceof HTMLElement && el.isConnected && el !== document.body;
}

/** What has focus. A menu closes with the click on its item, so there it is the menu's button. */
function currentOpener(): HTMLElement | null {
  const active = document.activeElement;
  const menu = active?.closest("[role='menu']");
  const opener = menu
    ? document.getElementById(menu.getAttribute("aria-labelledby") ?? "")
    : active;
  return focusable(opener) ? opener : null;
}

export function useReturnFocus(
  open: boolean,
  returnFocusTo?: () => HTMLElement | null | undefined,
): void {
  const openerRef = useRef<HTMLElement | null>(null);
  const wasOpen = useRef(false);
  const returnFocusToRef = useRef(returnFocusTo);
  returnFocusToRef.current = returnFocusTo;

  // Remember the opener while the dialog is still closed: by the time an
  // effect runs for `open`, Fluent may already have moved focus inside.
  if (open && !wasOpen.current) openerRef.current = currentOpener();

  useEffect(() => {
    if (open) {
      wasOpen.current = true;
      return;
    }
    if (!wasOpen.current) return;
    wasOpen.current = false;
    const opener = openerRef.current;
    openerRef.current = null;
    // After Fluent has taken the surface down; only when focus was lost, so
    // a confirmed action that moved focus on purpose keeps it there. Not
    // cleared on unmount: the confirmed action may remove this very dialog.
    window.setTimeout(() => {
      const active = document.activeElement;
      if (focusable(active) && !active.closest("[role='alertdialog'],[role='dialog']")) return;
      if (focusable(opener)) opener.focus();
      else returnFocusToRef.current?.()?.focus();
    }, 0);
  }, [open]);
}
