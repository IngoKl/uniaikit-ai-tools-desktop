import { useTranslation } from "react-i18next";
import { PlaceholderView } from "@/components/PlaceholderView";

/** Apps (App Builder): a placeholder until the contract sync brings its routes. */
export function AppsView() {
  const { t } = useTranslation();
  return <PlaceholderView title={t("nav.apps")} />;
}
