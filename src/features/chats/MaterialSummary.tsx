/**
 * What a material chat was started with: the label and file name of each
 * document, on a row of its own below the title. Never the text itself.
 */
import { Caption1, makeStyles, tokens } from "@fluentui/react-components";
import { AttachRegular } from "@fluentui/react-icons";
import { useTranslation } from "react-i18next";
import type { Conversation } from "@/api/types";

const useStyles = makeStyles({
  list: {
    listStyle: "none",
    margin: 0,
    padding: 0,
    display: "flex",
    flexWrap: "wrap",
    columnGap: tokens.spacingHorizontalL,
    rowGap: tokens.spacingVerticalXXS,
    color: tokens.colorNeutralForeground3,
  },
  item: { display: "inline-flex", alignItems: "center", gap: tokens.spacingHorizontalXS },
});

export function MaterialSummary({ material }: { material: Conversation["material"] }) {
  const styles = useStyles();
  const { t } = useTranslation();
  if (material === undefined || material.length === 0) return null;
  return (
    <ul className={styles.list} aria-label={t("chats.material.listLabel")}>
      {material.map((item) => (
        <li key={item.label} className={styles.item}>
          <AttachRegular aria-hidden />
          <Caption1>
            {item.filename === ""
              ? t("chats.material.itemText", { label: item.label })
              : t("chats.material.item", { label: item.label, filename: item.filename })}
          </Caption1>
        </li>
      ))}
    </ul>
  );
}
