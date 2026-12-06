import { useTranslation } from "react-i18next";
import { PlaceholderView } from "@/components/PlaceholderView";

export function HistoryView() {
  const { t } = useTranslation();
  return <PlaceholderView title={t("nav.history")} />;
}
