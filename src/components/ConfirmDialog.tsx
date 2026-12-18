/**
 * Asks once more before something that cannot be taken back.
 *
 * The dialog opens from state, not from a `DialogTrigger`, so Fluent does not
 * restore focus by itself. This component remembers what had focus when it
 * opened and puts focus back there when it closes (Abbrechen, Esc or the
 * confirm button). When that element is gone (the confirmed action removed
 * it), focus goes to `returnFocusTo`, if given. Destructive confirms start on
 * Abbrechen, so Enter alone never deletes anything.
 */
import {
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
} from "@fluentui/react-components";
import { type ReactNode, useEffect, useId, useRef } from "react";
import { useTranslation } from "react-i18next";

export type ConfirmDialogProps = {
  open: boolean;
  title: string;
  /** The explanation; linked to the dialog with `aria-describedby`. */
  text: ReactNode;
  confirmLabel: string;
  onConfirm: () => void;
  onClose: () => void;
  /** Default true: initial focus on Abbrechen. */
  destructive?: boolean;
  /**
   * Where focus goes after closing when the element that opened the dialog
   * is no longer in the page (for example the row that was just deleted).
   * Asked only then, after the confirmed action has changed the page.
   */
  returnFocusTo?: () => HTMLElement | null | undefined;
  cancelLabel?: string;
};

function focusable(el: Element | null): el is HTMLElement {
  return el instanceof HTMLElement && el.isConnected && el !== document.body;
}

export function ConfirmDialog({
  open,
  title,
  text,
  confirmLabel,
  onConfirm,
  onClose,
  destructive = true,
  returnFocusTo,
  cancelLabel,
}: ConfirmDialogProps) {
  const { t } = useTranslation();
  const textId = useId();
  const cancelId = useId();
  const openerRef = useRef<HTMLElement | null>(null);
  const wasOpen = useRef(false);
  const returnFocusToRef = useRef(returnFocusTo);
  returnFocusToRef.current = returnFocusTo;

  // Remember the opener while the dialog is still closed: by the time an
  // effect runs for `open`, Fluent may already have moved focus inside.
  if (open && !wasOpen.current && typeof document !== "undefined") {
    const active = document.activeElement;
    openerRef.current = focusable(active) ? active : null;
  }

  useEffect(() => {
    if (open) {
      wasOpen.current = true;
      if (destructive) {
        // Runs after Fluent's own "focus the first element" effect (this
        // component is the Dialog's parent), so Abbrechen wins.
        document.getElementById(cancelId)?.focus();
      }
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
  }, [open, destructive, cancelId]);

  return (
    <Dialog open={open} onOpenChange={(_, data) => !data.open && onClose()} modalType="alert">
      <DialogSurface aria-describedby={textId}>
        <DialogBody>
          <DialogTitle>{title}</DialogTitle>
          <DialogContent id={textId}>{text}</DialogContent>
          <DialogActions>
            <Button
              appearance="primary"
              onClick={() => {
                onClose();
                onConfirm();
              }}
            >
              {confirmLabel}
            </Button>
            <Button id={cancelId} onClick={onClose}>
              {cancelLabel ?? t("assistants.cancel")}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
