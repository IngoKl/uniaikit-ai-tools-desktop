/**
 * Chats (spec: „The Main Window“): the person's conversations on the left,
 * the open one on the right; with none open, the chatbots to start with.
 * Below about 900 px an open chat takes the width; otherwise list and
 * chatbots stack.
 *
 * The address carries the state: `?c=<conversation>` or, for a chat not
 * yet stored, `?bot=<chatbot>`.
 */
import {
  MessageBar,
  MessageBarBody,
  makeStyles,
  mergeClasses,
  tokens,
} from "@fluentui/react-components";
import { useNavigate } from "@tanstack/react-router";
import { useCallback, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useClientConfig } from "@/auth/session";
import { ChatbotPicker } from "./ChatbotPicker";
import { ConversationList } from "./ConversationList";
import { ConversationPane } from "./ConversationPane";

const NARROW = "@media (max-width: 900px)";

const useStyles = makeStyles({
  root: {
    height: "100%",
    display: "grid",
    gridTemplateColumns: "minmax(220px, 280px) minmax(0, 1fr)",
    columnGap: tokens.spacingHorizontalXXL,
    [NARROW]: { gridTemplateColumns: "minmax(0, 1fr)" },
  },
  list: {
    paddingRight: tokens.spacingHorizontalXL,
    borderRight: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
    [NARROW]: { paddingRight: 0, borderRight: "none" },
  },
  pane: { minHeight: 0, minWidth: 0, display: "flex", flexDirection: "column" },
  // Narrow and a chat is open: the chat takes the width.
  hiddenWhenNarrow: { [NARROW]: { display: "none" } },
  // Narrow and none open: the list and the chatbots stack and scroll with the page.
  stackedWhenNarrow: { [NARROW]: { height: "auto", rowGap: tokens.spacingVerticalXXL } },
});

export function ChatsView({
  conversationId,
  chatbotId,
}: {
  conversationId?: string | undefined;
  chatbotId?: string | undefined;
}) {
  const styles = useStyles();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const config = useClientConfig();

  // A new chat is stored with its first message and the address moves to
  // it. The pane keeps its key through that, so the answer keeps streaming.
  const [adopted, setAdopted] = useState<{ id: string; key: string } | null>(null);
  const paneKey =
    conversationId !== undefined
      ? adopted?.id === conversationId
        ? adopted.key
        : conversationId
      : chatbotId !== undefined
        ? `new:${chatbotId}`
        : null;
  const paneKeyRef = useRef(paneKey);
  paneKeyRef.current = paneKey;

  const onCreated = useCallback(
    (id: string) => {
      setAdopted({ id, key: paneKeyRef.current ?? id });
      void navigate({ to: "/chats", search: { c: id }, replace: true });
    },
    [navigate],
  );

  if (config.isSuccess && config.data.features?.chats !== true) {
    return (
      <MessageBar intent="info">
        <MessageBarBody>
          {t("chats.disabled", { platform: config.data.platform_name })}
        </MessageBarBody>
      </MessageBar>
    );
  }

  return (
    <div className={mergeClasses(styles.root, paneKey === null && styles.stackedWhenNarrow)}>
      <ConversationList
        className={mergeClasses(styles.list, paneKey !== null && styles.hiddenWhenNarrow)}
        selectedId={conversationId ?? null}
      />
      <div className={styles.pane}>
        {paneKey === null ? (
          <ChatbotPicker />
        ) : (
          <ConversationPane
            key={paneKey}
            conversationId={conversationId ?? null}
            chatbotId={chatbotId ?? null}
            onCreated={onCreated}
          />
        )}
      </div>
    </div>
  );
}
