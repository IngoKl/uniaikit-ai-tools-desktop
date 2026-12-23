/**
 * „Neuer Chat“: the platform's chatbots and the person's own. Picking one
 * opens an empty chat; the conversation is stored with the first message.
 */
import {
  Body1,
  makeStyles,
  Spinner,
  Subtitle2,
  shorthands,
  Text,
  tokens,
} from "@fluentui/react-components";
import { BotRegular } from "@fluentui/react-icons";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useId } from "react";
import { useTranslation } from "react-i18next";
import type { Chatbot } from "@/api/types";
import { SURFACE_GRAIN } from "@/app/atmosphere";
import { useClientConfig } from "@/auth/session";
import { ErrorState } from "@/components/ErrorState";
import { PageHeader } from "@/components/PageHeader";
import { ToolIconChip } from "@/components/ToolIcon";
import { groupChatbots, useChatbots } from "./chats";

const useStyles = makeStyles({
  root: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalXL,
    maxWidth: "820px",
    overflowY: "auto",
    minHeight: 0,
    // Room for focus outlines at the edges.
    padding: tokens.spacingHorizontalXXS,
  },
  section: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalM },
  heading: { margin: 0 },
  list: {
    listStyle: "none",
    margin: 0,
    padding: 0,
    display: "grid",
    gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 260px), 1fr))",
    gap: tokens.spacingHorizontalM,
  },
  card: {
    boxSizing: "border-box",
    height: "100%",
    display: "flex",
    alignItems: "flex-start",
    gap: tokens.spacingHorizontalM,
    padding: tokens.spacingHorizontalL,
    textDecoration: "none",
    color: tokens.colorNeutralForeground1,
    backgroundColor: tokens.colorNeutralBackground1,
    backgroundImage: SURFACE_GRAIN,
    border: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusXLarge,
    boxShadow: tokens.shadow2,
    transitionProperty: "box-shadow, border-color",
    transitionDuration: tokens.durationNormal,
    ":hover": { boxShadow: tokens.shadow8, ...shorthands.borderColor(tokens.colorBrandStroke2) },
    ":focus-visible": {
      outline: `${tokens.strokeWidthThick} solid ${tokens.colorStrokeFocus2}`,
      outlineOffset: "2px",
    },
    "@media (prefers-reduced-motion: reduce)": { transitionDuration: "0s" },
  },
  text: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalXXS, minWidth: 0 },
  description: { color: tokens.colorNeutralForeground3 },
  note: { color: tokens.colorNeutralForeground3 },
});

export function ChatbotPicker() {
  const styles = useStyles();
  const { t } = useTranslation();
  const config = useClientConfig();
  const chatbots = useChatbots();
  const platform = config.data?.platform_name ?? t("app.name");

  return (
    <div className={styles.root}>
      <PageHeader title={t("chats.newChat")} lead={t("chats.pickLead", { platform })} />
      {chatbots.isPending ? (
        <Spinner label={t("app.loading")} />
      ) : chatbots.data === undefined ? (
        <ErrorState error={chatbots.error} onRetry={() => void chatbots.refetch()} />
      ) : chatbots.data.length === 0 ? (
        <Body1 className={styles.note}>{t("chats.noBots")}</Body1>
      ) : (
        <Groups chatbots={chatbots.data} />
      )}
    </div>
  );
}

function Groups({ chatbots }: { chatbots: readonly Chatbot[] }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const { platform, custom } = groupChatbots(chatbots);
  return (
    <>
      {platform.length > 0 && <BotSection title={t("chats.platformBots")} chatbots={platform} />}
      <BotSection title={t("chats.customBots")} chatbots={custom}>
        <Body1 className={styles.note}>{t("chats.noCustomBots")}</Body1>
      </BotSection>
    </>
  );
}

function BotSection({
  title,
  chatbots,
  children,
}: {
  title: string;
  chatbots: readonly Chatbot[];
  /** Shown when the section is empty. */
  children?: ReactNode;
}) {
  const styles = useStyles();
  const id = useId();
  return (
    <section className={styles.section} aria-labelledby={id}>
      <Subtitle2 as="h2" id={id} className={styles.heading}>
        {title}
      </Subtitle2>
      {chatbots.length === 0 ? (
        children
      ) : (
        <ul className={styles.list}>
          {chatbots.map((bot) => (
            <li key={bot.id}>
              <BotCard bot={bot} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function BotCard({ bot }: { bot: Chatbot }) {
  const styles = useStyles();
  const id = useId();
  return (
    <Link
      to="/chats"
      search={{ bot: bot.id }}
      className={styles.card}
      aria-labelledby={`${id}-name`}
      aria-describedby={`${id}-description`}
    >
      <ToolIconChip icon={bot.icon} fallback={BotRegular} small />
      <span className={styles.text}>
        <Text id={`${id}-name`} weight="semibold">
          {bot.name}
        </Text>
        <Body1 id={`${id}-description`} className={styles.description}>
          {bot.description}
        </Body1>
      </span>
    </Link>
  );
}
