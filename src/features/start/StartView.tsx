import { useTranslation } from "react-i18next";
import { PlaceholderView } from "@/components/PlaceholderView";

export function StartView() {
  const { t } = useTranslation();
  return <PlaceholderView title={t("nav.start")} />;
}
