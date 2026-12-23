import { Badge, type BadgeProps } from "@fluentui/react-components";
import { useTranslation } from "react-i18next";
import { phaseOfStatus, type RunPhase } from "@/runs/runState";

// The words and the colors are those of the platform's own task list.
const COLOR: Partial<Record<RunPhase, BadgeProps["color"]>> = {
  queued: "warning",
  succeeded: "success",
  failed: "danger",
  canceled: "subtle",
};

/** A run's status as a word and a color; unknown statuses read as running. */
export function RunStatusBadge({ status }: { status: string }) {
  const { t } = useTranslation();
  const phase = phaseOfStatus(status);
  return (
    <Badge appearance="tint" color={COLOR[phase] ?? "informative"}>
      {t(`history.status.${phase}`, { defaultValue: t("history.status.running") })}
    </Badge>
  );
}
