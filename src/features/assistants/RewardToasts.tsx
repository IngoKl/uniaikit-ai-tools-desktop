/**
 * Achievements a turn unlocked and levels reached, as toasts inside the app
 * (the web's `showAchievementUnlock`). The view renders `toaster` once and
 * calls `show` with an answer's rewards; they appear one after another.
 */
import {
  Toast,
  ToastBody,
  Toaster,
  ToastTitle,
  useId,
  useToastController,
} from "@fluentui/react-components";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import type { Reward } from "./answer";

const STAGGER_MS = 600;

export function useRewardToasts() {
  const { t } = useTranslation();
  const toasterId = useId("assistant-rewards");
  const { dispatchToast } = useToastController(toasterId);

  const show = useCallback(
    (rewards: readonly Reward[]) => {
      rewards.forEach((reward, index) => {
        const toast = () =>
          dispatchToast(
            <Toast>
              <ToastTitle media={<span aria-hidden>{reward.icon ?? "🏆"}</span>}>
                {reward.label ?? t("assistants.reward")}: {reward.title}
              </ToastTitle>
              {reward.description !== null && <ToastBody>{reward.description}</ToastBody>}
            </Toast>,
            {
              intent: "success",
              politeness: "polite",
              timeout: 6000,
              // Time to read it (WCAG 2.2.1): the clock stops while it is hovered or the app is in the background.
              pauseOnHover: true,
              pauseOnWindowBlur: true,
            },
          );
        if (index === 0) toast();
        else setTimeout(toast, index * STAGGER_MS);
      });
    },
    [dispatchToast, t],
  );

  return { toaster: <Toaster toasterId={toasterId} position="top-end" />, show };
}
