import { useTranslation } from "react-i18next";
import { PlaceholderView } from "@/components/PlaceholderView";

/** Lernbegleitung: a placeholder until the contract sync brings its routes. */
export function LearningView() {
  const { t } = useTranslation();
  return <PlaceholderView title={t("nav.learning")} />;
}
