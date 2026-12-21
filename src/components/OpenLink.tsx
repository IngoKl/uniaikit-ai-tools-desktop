import { Toast, Toaster, ToastTitle, useToastController } from "@fluentui/react-components";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { useServices } from "@/app/services";
import { openLinkErrorMessage } from "@/lib/errorMessage";

const LINK_TOASTER_ID = "open-link";

/**
 * Where a link that would not open says so. Rendered once per window, inside
 * its theme provider; without it {@link useOpenExternal} still works, but a
 * failure is not shown.
 */
export function LinkToaster() {
  return <Toaster toasterId={LINK_TOASTER_ID} position="bottom-end" />;
}

/**
 * Opens a link in the system browser. The core refuses anything but http,
 * https and mailto; a refused or failed link shows a toast instead of doing
 * nothing.
 */
export function useOpenExternal(): (url: string) => void {
  const { bridge } = useServices();
  const { t } = useTranslation();
  const { dispatchToast } = useToastController(LINK_TOASTER_ID);
  return useCallback(
    (url: string) => {
      bridge.openExternal(url).catch((error: unknown) => {
        dispatchToast(
          <Toast>
            <ToastTitle>{openLinkErrorMessage(t, error)}</ToastTitle>
          </Toast>,
          { intent: "error", politeness: "assertive", timeout: 6000, pauseOnHover: true },
        );
      });
    },
    [bridge, t, dispatchToast],
  );
}
