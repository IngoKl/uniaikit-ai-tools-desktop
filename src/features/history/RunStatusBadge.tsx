import { Badge, type BadgeProps } from "@fluentui/react-components";
import { useTranslation } from "react-i18next";
import { phaseOfStatus, type RunPhase } from "@/runs/runState";

const COLOR: Partial<Record<RunPhase, BadgeProps["color"]>> = {
  succeeded: "success",
  failed: "danger",
  cancelled: "subtle",
};

/** A run's status as a word and a colour; unknown statuses read as running. */
export function RunStatusBadge({ status }: { status: string }) {
  const { t } = useTranslation();
  const phase = phaseOfStatus(status);
  return (
    <Badge appearance="tint" color={COLOR[phase] ?? "informative"}>
      {t(`history.status.${phase}`, { defaultValue: t("history.status.running") })}
    </Badge>
  );
}
