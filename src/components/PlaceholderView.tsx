import { makeStyles, tokens } from "@fluentui/react-components";
import { useTranslation } from "react-i18next";
import { PageHeader } from "./PageHeader";

const useStyles = makeStyles({
  root: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalM },
});

/** Stands in for a view that a later milestone builds (spec/v1.md, „Phasing“). */
export function PlaceholderView({ title }: { title: string }) {
  const styles = useStyles();
  const { t } = useTranslation();
  return (
    <div className={styles.root}>
      <PageHeader title={title} lead={t("placeholder.comingSoon")} />
    </div>
  );
}
