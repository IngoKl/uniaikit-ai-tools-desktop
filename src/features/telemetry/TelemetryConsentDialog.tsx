/**
 * Asks once, after sign-in, whether the app may send pseudonymous usage
 * reports. Only while the platform collects them and the person has not
 * answered yet; either button answers, and closing the dialog declines.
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
import { useId } from "react";
import { useTranslation } from "react-i18next";
import { useTelemetryConsent, useTelemetryOffered } from "./telemetry";

export function TelemetryConsentDialog() {
  const { t } = useTranslation();
  const textId = useId();
  const offered = useTelemetryOffered();
  const { query, mutation } = useTelemetryConsent();
  const open = offered && query.isSuccess && query.data === null && !mutation.isPending;

  return (
    <Dialog
      open={open}
      modalType="alert"
      onOpenChange={(_, data) => {
        if (!data.open) mutation.mutate(false);
      }}
    >
      <DialogSurface aria-describedby={textId}>
        <DialogBody>
          <DialogTitle>{t("telemetry.askTitle")}</DialogTitle>
          <DialogContent id={textId}>
            <p>{t("telemetry.askText")}</p>
            <p>{t("telemetry.askChange")}</p>
          </DialogContent>
          <DialogActions>
            <Button appearance="primary" onClick={() => mutation.mutate(true)}>
              {t("telemetry.agree")}
            </Button>
            <Button onClick={() => mutation.mutate(false)}>{t("telemetry.decline")}</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
