/**
 * The last answer's quick replies: short answers sent with one click. Every
 * turn is a paid model call, so only the person's click sends one.
 */
import { Button, makeStyles, tokens } from "@fluentui/react-components";
import { useTranslation } from "react-i18next";
import { visuallyHidden } from "@/components/visuallyHidden";

const useStyles = makeStyles({
  root: {
    display: "flex",
    flexWrap: "wrap",
    gap: tokens.spacingHorizontalS,
    border: "none",
    margin: 0,
    padding: 0,
    minWidth: 0,
  },
  legend: visuallyHidden,
});

export function QuickReplies({
  replies,
  disabled,
  onPick,
}: {
  replies: readonly string[];
  disabled: boolean;
  onPick: (reply: string) => void;
}) {
  const styles = useStyles();
  const { t } = useTranslation();
  if (replies.length === 0) return null;
  return (
    <fieldset className={styles.root}>
      <legend className={styles.legend}>{t("assistants.quickReplies")}</legend>
      {replies.map((reply) => (
        <Button
          key={reply}
          size="small"
          shape="circular"
          disabledFocusable={disabled}
          onClick={() => onPick(reply)}
        >
          {reply}
        </Button>
      ))}
    </fieldset>
  );
}
