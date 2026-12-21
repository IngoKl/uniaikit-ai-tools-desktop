/**
 * The transparency line every AI surface carries (Art. 50 EU-KI-Verordnung),
 * as on the web: `chat` under a conversation's header or above its composer,
 * `result` under a run's result.
 */
import { Caption1, makeStyles, tokens } from "@fluentui/react-components";
import { useTranslation } from "react-i18next";

const useStyles = makeStyles({
  notice: { color: tokens.colorNeutralForeground3 },
});

export function AiNotice({ kind }: { kind: "chat" | "result" }) {
  const { t } = useTranslation();
  const styles = useStyles();
  return (
    <Caption1 className={kind === "chat" ? styles.notice : undefined}>
      {t(kind === "chat" ? "chats.aiNotice" : "result.aiNotice")}
    </Caption1>
  );
}
