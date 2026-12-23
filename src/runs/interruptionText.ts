import type { TFunction } from "i18next";
import type { RunState } from "./runState";

/**
 * What a view says about a running run before anything the run does: that it is
 * being stopped, or that the platform is out of reach. `null` for neither.
 */
export function interruptionText(t: TFunction, state: RunState): string | null {
  if (state.canceling) return t("result.stopping");
  if (state.reconnecting) return t("result.reconnecting");
  return null;
}
