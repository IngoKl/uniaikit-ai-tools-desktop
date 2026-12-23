/**
 * The end of a Lerneinheit: the learner notes their key points and keeps
 * it under „Lerneinheiten“ (optionally in the learning journal too), or
 * discards it. The POST is injected (`onLog`), so the card does not know
 * the route; nothing is sent until the learner presses a button. What they
 * typed is kept as drafts until then (`app/drafts.tsx`). When an earlier
 * press counted although its answer was lost, what it sent stands: the card
 * says so and only closes.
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
import { isAlreadyRecorded } from "@/api/idempotency";
import { useDraft, useDrafts } from "@/app/drafts";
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
  const drafts = useDrafts();
  const [noteDraft, setNote] = useDraft(`session/${timer.startedAtMs}/note`);
  const [journalDraft, setJournal] = useDraft(`session/${timer.startedAtMs}/journal`);
  const note = typeof noteDraft === "string" ? noteDraft : "";
  const journal = journalDraft === true;
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [recorded, setRecorded] = useState(false);
  const entry = sessionLogEntry(timer, note, journal);

  const close = async () => {
    await onClose();
    drafts.forget("session/");
  };

  const keep = async () => {
    setBusy(true);
    setFailure(null);
    try {
      await onLog(entry);
    } catch (error) {
      if (isAlreadyRecorded(error)) {
        setRecorded(true);
      } else {
        const message = errorMessage(t, error);
        setFailure(message === t("errors.generic") ? t("learningTimer.wrapUp.failed") : message);
      }
      setBusy(false);
      return;
    }
    await close();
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
          readOnly={recorded}
          onChange={(_, data) => setNote(data.value)}
        />
      </Field>
      <Checkbox
        checked={journal}
        disabled={recorded}
        label={t("learningTimer.wrapUp.journal")}
        onChange={(_, data) => setJournal(data.checked === true)}
      />
      {failure !== null && (
        <MessageBar intent="error" role="alert">
          <MessageBarBody>{failure}</MessageBarBody>
        </MessageBar>
      )}
      {recorded && (
        <MessageBar intent="warning" role="alert">
          <MessageBarBody>{t("learningTimer.wrapUp.recorded")}</MessageBarBody>
        </MessageBar>
      )}
      <div className={styles.actions}>
        <Button
          appearance="primary"
          disabledFocusable={busy}
          onClick={() => void (recorded ? close() : keep())}
        >
          {t(recorded ? "learningTimer.wrapUp.close" : "learningTimer.wrapUp.save")}
        </Button>
        {!recorded && (
          <Button disabledFocusable={busy} onClick={() => void close()}>
            {t("learningTimer.wrapUp.discard")}
          </Button>
        )}
      </div>
    </section>
  );
}
