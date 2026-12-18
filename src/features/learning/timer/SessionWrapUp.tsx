/**
 * The end of a Lerneinheit: the learner notes their key points and keeps
 * it under „Lerneinheiten“ (optionally in the learning journal too), or
 * discards it. The POST is injected (`onLog`), so the card does not know
 * the route; nothing is sent until the learner presses a button.
 */
import {
  Body1,
  Button,
  Checkbox,
  Field,
  MessageBar,
  MessageBarBody,
  makeStyles,
  Textarea,
  tokens,
} from "@fluentui/react-components";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { errorMessage } from "@/lib/errorMessage";
import type { LearningTimer } from "@/platform/bridge";
import { type SessionLogEntry, sessionLogEntry } from "./timerTurn";

const useStyles = makeStyles({
  wrapUp: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalM },
  title: { margin: 0, fontSize: tokens.fontSizeBase400, fontWeight: tokens.fontWeightSemibold },
  actions: { display: "flex", flexWrap: "wrap", gap: tokens.spacingHorizontalS },
});

export interface SessionWrapUpProps {
  /** A `done` timer. */
  timer: LearningTimer;
  /** Keeps the Lerneinheit (`POST …/learning_assistant/sessions/`); rejects on failure. */
  onLog: (entry: SessionLogEntry) => Promise<void>;
  /** Closes the timer, after logging or to discard it. */
  onClose: () => Promise<void>;
}

export function SessionWrapUp({ timer, onLog, onClose }: SessionWrapUpProps) {
  const { t } = useTranslation();
  const styles = useStyles();
  const titleId = useId();
  const [note, setNote] = useState("");
  const [journal, setJournal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const entry = sessionLogEntry(timer, note, journal);

  const keep = async () => {
    setBusy(true);
    setFailure(null);
    try {
      await onLog(entry);
    } catch (error) {
      const message = errorMessage(t, error);
      setFailure(message === t("errors.generic") ? t("learningTimer.wrapUp.failed") : message);
      setBusy(false);
      return;
    }
    await onClose();
  };

  return (
    <section className={styles.wrapUp} aria-labelledby={titleId}>
      <h3 id={titleId} className={styles.title}>
        {t("learningTimer.wrapUp.title")}
      </h3>
      <Body1>{t("learningTimer.wrapUp.body", { minutes: entry.minutes })}</Body1>
      <Field label={t("learningTimer.wrapUp.note")}>
        <Textarea
          value={note}
          placeholder={t("learningTimer.wrapUp.notePlaceholder")}
          resize="vertical"
          onChange={(_, data) => setNote(data.value)}
        />
      </Field>
      <Checkbox
        checked={journal}
        label={t("learningTimer.wrapUp.journal")}
        onChange={(_, data) => setJournal(data.checked === true)}
      />
      {failure !== null && (
        <MessageBar intent="error" role="alert">
          <MessageBarBody>{failure}</MessageBarBody>
        </MessageBar>
      )}
      <div className={styles.actions}>
        <Button appearance="primary" disabled={busy} onClick={() => void keep()}>
          {t("learningTimer.wrapUp.save")}
        </Button>
        <Button disabled={busy} onClick={() => void onClose()}>
          {t("learningTimer.wrapUp.discard")}
        </Button>
      </div>
    </section>
  );
}
