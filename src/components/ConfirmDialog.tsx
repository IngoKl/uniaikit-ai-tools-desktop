/**
 * Asks once more before something that cannot be taken back. Closed
 * (Abbrechen, Esc or the confirm button), it puts focus back where it was
 * (`useReturnFocus`). Destructive confirms start on Abbrechen, so Enter alone
 * never deletes anything.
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
import { type ReactNode, useEffect, useId } from "react";
import { useTranslation } from "react-i18next";
import { useReturnFocus } from "./useReturnFocus";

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
  useReturnFocus(open, returnFocusTo);

  useEffect(() => {
    // Runs after Fluent's own "focus the first element" effect (this
    // component is the Dialog's parent), so Abbrechen wins.
    if (open && destructive) document.getElementById(cancelId)?.focus();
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
