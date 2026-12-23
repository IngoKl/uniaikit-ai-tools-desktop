/** Switching instance from the sign-in screen or settings. */
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
} from "@fluentui/react-components";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useServices } from "@/app/services";
import { useReturnFocus } from "@/components/useReturnFocus";
import { useMayLeave } from "@/features/editor/UnsavedGuard";
import type { InstanceBridge } from "@/platform";
import { InstancePicker } from "./InstancePicker";

export function InstanceSwitchDialog({
  open,
  onClose,
  currentName,
}: {
  open: boolean;
  onClose: () => void;
  /** The current instance's name, for „You will be signed out of …“. */
  currentName: string;
}) {
  const { t } = useTranslation();
  const { bridge, appInfo } = useServices();
  const mayLeave = useMayLeave();
  useReturnFocus(open);
  const instance = useMemo<InstanceBridge>(
    () => ({
      probe: bridge.instance.probe,
      select: async (address) => {
        if (await mayLeave("switchInstance")) await bridge.instance.select(address);
      },
    }),
    [bridge, mayLeave],
  );
  return (
    <Dialog open={open} onOpenChange={(_, data) => (data.open ? undefined : onClose())}>
      <DialogSurface>
        <DialogBody>
          <DialogTitle>{t("instance.change")}</DialogTitle>
          <DialogContent>
            <InstancePicker
              instance={instance}
              current={{ url: appInfo.platformUrl, name: currentName }}
              onCancel={onClose}
            />
          </DialogContent>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
