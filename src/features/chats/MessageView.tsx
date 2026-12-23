/**
 * One message in a conversation: the person's question as a bubble, an
 * answer as Markdown with Kopieren and Als Datei speichern, and the answer
 * that is streaming right now.
 */
import { Caption1, makeStyles, Spinner, tokens } from "@fluentui/react-components";
import { AttachRegular } from "@fluentui/react-icons";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { Message } from "@/api/types";
import { MarkdownView } from "@/components/MarkdownView";
import { ResultActions } from "@/components/ResultActions";
import { ProgressStatus, RunBody } from "@/components/RunResultView";
import { runErrorMessage } from "@/lib/errorMessage";
import { isRunActive, type RunState } from "@/runs/runState";
import { isBeingWritten } from "./chats";

const useStyles = makeStyles({
  question: {
    alignSelf: "flex-end",
    maxWidth: "80%",
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalXS,
    padding: `${tokens.spacingVerticalS} ${tokens.spacingHorizontalL}`,
    borderRadius: tokens.borderRadiusXLarge,
    backgroundColor: tokens.colorBrandBackground2,
    color: tokens.colorNeutralForeground1,
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
  },
  attachments: {
    listStyle: "none",
    margin: 0,
    padding: 0,
    display: "flex",
    flexWrap: "wrap",
    gap: tokens.spacingHorizontalS,
  },
  attachment: {
    display: "inline-flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalXXS,
    color: tokens.colorNeutralForeground2,
  },
  answer: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalS,
    minWidth: 0,
  },
  who: { color: tokens.colorNeutralForeground3 },
  whoRow: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalM,
    minHeight: "20px",
  },
  writing: { justifyContent: "flex-start" },
  note: { color: tokens.colorNeutralForeground3, fontStyle: "italic" },
});

export interface SentAttachment {
  filename: string;
}

export function QuestionView({
  text,
  attachments,
}: {
  text: string;
  attachments: readonly SentAttachment[];
}) {
  const styles = useStyles();
  const { t } = useTranslation();
  return (
    <article className={styles.question} aria-label={t("chats.yourMessage")}>
      {text}
      {attachments.length > 0 && (
        <ul className={styles.attachments} aria-label={t("chats.attachmentsLabel")}>
          {attachments.map((attachment, index) => (
            // Two attachments may share a name.
            // biome-ignore lint/suspicious/noArrayIndexKey: the list never reorders
            <li key={index}>
              <Caption1 className={styles.attachment}>
                <AttachRegular aria-hidden />
                {attachment.filename}
              </Caption1>
            </li>
          ))}
        </ul>
      )}
    </article>
  );
}

export function StoredMessageView({
  message,
  botName,
  fileName,
}: {
  message: Message;
  botName: string;
  fileName: string | undefined;
}) {
  const styles = useStyles();
  const { t } = useTranslation();
  if (message.role === "user") {
    return <QuestionView text={message.markdown} attachments={message.attachments} />;
  }
  let body: ReactNode;
  if (isBeingWritten(message)) {
    body = (
      <Spinner
        className={styles.writing}
        size="tiny"
        labelPosition="after"
        label={t("chats.stillWriting")}
      />
    );
  } else if (message.markdown === "") {
    // Its turn failed or was stopped elsewhere; there is nothing to show.
    body = <Caption1 className={styles.note}>{t("chats.noAnswer")}</Caption1>;
  } else {
    body = (
      <>
        <MarkdownView markdown={message.markdown} />
        <ResultActions
          size="small"
          result={{ markdown: message.markdown, files: [] }}
          fileName={fileName}
        />
      </>
    );
  }
  return (
    <article className={styles.answer} aria-label={t("chats.answerFrom", { name: botName })}>
      <Caption1 className={styles.who} aria-hidden>
        {botName}
      </Caption1>
      {body}
    </article>
  );
}

/** The answer that is streaming now, with progress, notices and the outcome. */
export function LiveAnswerView({
  state,
  botName,
  fileName,
}: {
  state: RunState;
  botName: string;
  fileName: string | undefined;
}) {
  const styles = useStyles();
  const { t } = useTranslation();
  return (
    <article
      className={styles.answer}
      aria-label={t("chats.answerFrom", { name: botName })}
      aria-busy={isRunActive(state.phase)}
    >
      <div className={styles.whoRow}>
        <Caption1 className={styles.who} aria-hidden>
          {botName}
        </Caption1>
        <ProgressStatus state={state} />
      </div>
      <RunBody
        state={state}
        errorText={
          state.stillRunning ? t("chats.answerContinues") : runErrorMessage(t, state.error)
        }
        fileName={fileName}
        actionsSize="small"
      />
    </article>
  );
}
