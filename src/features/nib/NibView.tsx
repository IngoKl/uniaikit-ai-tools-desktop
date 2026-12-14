import { useTranslation } from "react-i18next";
import { PlaceholderView } from "@/components/PlaceholderView";

/** Nib: a placeholder until the contract sync brings its routes. */
export function NibView() {
  const { t } = useTranslation();
  return <PlaceholderView title={t("nav.nib")} />;
}
