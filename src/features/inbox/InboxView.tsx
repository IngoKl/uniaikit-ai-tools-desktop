import { useTranslation } from "react-i18next";
import { PlaceholderView } from "@/components/PlaceholderView";

/** Nachrichten (contract 1.2.0, tag `inbox`): a placeholder until the contract sync brings its routes. */
export function InboxView() {
  const { t } = useTranslation();
  return <PlaceholderView title={t("nav.inbox")} />;
}
