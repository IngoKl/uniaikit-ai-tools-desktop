/**
 * What an answer already did (`AssistantResult.activities`): one line each,
 * with a link and „Rückgängig machen“ while the server allows it, as on the
 * web (`activities.js`).
 */
import { Body1, Button, Caption1, makeStyles, Spinner, tokens } from "@fluentui/react-components";
import { ArrowUndoRegular, CheckmarkCircleRegular, OpenRegular } from "@fluentui/react-icons";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useServices } from "@/app/services";
import { useOpenExternal } from "@/components/OpenLink";
import { type CardActivity, canUndo, instanceLink } from "./answer";
import { afterUndo, useDecideProposal } from "./decisions";
import { useCardStyles } from "./ProposalCard";
import { useUndoClock } from "./useUndoClock";

const useStyles = makeStyles({
  list: {
    listStyle: "none",
    margin: 0,
    padding: 0,
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalS,
  },
});

function ActivityItem({
  activity,
  onChange,
}: {
  activity: CardActivity;
  onChange: (next: CardActivity) => void;
}) {
  const styles = useCardStyles();
  const { t } = useTranslation();
  const { appInfo } = useServices();
  const openLink = useOpenExternal();
  const decide = useDecideProposal();
  const [undoing, setUndoing] = useState(false);
  const statusRef = useRef<HTMLDivElement>(null);
  const now = useUndoClock(activity.undoUntil);
  const undone = activity.state === "undone";
  const undoable = !undone && canUndo(activity.undoUntil, now);
  // Platform-produced: opened only on the instance.
  const link = instanceLink(activity.link, appInfo.platformUrl);

  const undo = async () => {
    setUndoing(true);
    let result: ReturnType<typeof afterUndo<CardActivity>>;
    try {
      result = afterUndo(t, activity, { ok: await decide(activity.id, { decision: "undo" }) });
    } catch (error) {
      result = afterUndo(t, activity, { error });
    }
    setUndoing(false);
    onChange(
      result.undone
        ? { ...result.item, state: "undone" }
        : result.closed
          ? { ...result.item, undoUntil: null }
          : result.item,
    );
    statusRef.current?.focus();
  };

  return (
    <li className={styles.card}>
      <div ref={statusRef} tabIndex={-1} className={styles.outcome}>
        {!undone && <CheckmarkCircleRegular className={styles.done} aria-hidden />}
        <Body1>
          {activity.summary || t("assistants.proposal.applied")}
          {undone && ` – ${t("assistants.proposal.undone")}`}
        </Body1>
      </div>
      {(link !== null || undoable) && (
        <div className={styles.actions}>
          {link !== null && (
            <Button
              size="small"
              appearance="subtle"
              icon={<OpenRegular />}
              onClick={() => openLink(link)}
            >
              {t("assistants.proposal.open")}
            </Button>
          )}
          {undoable && (
            <Button
              size="small"
              icon={undoing ? <Spinner size="tiny" /> : <ArrowUndoRegular />}
              disabledFocusable={undoing}
              onClick={() => void undo()}
            >
              {t("assistants.proposal.undo")}
            </Button>
          )}
        </div>
      )}
      {activity.notice !== "" && (
        <Caption1 role="alert" className={styles.error}>
          {activity.notice}
        </Caption1>
      )}
    </li>
  );
}

export function ActivityList({
  activities,
  onChange,
}: {
  activities: readonly CardActivity[];
  onChange: (next: CardActivity) => void;
}) {
  const styles = useStyles();
  const { t } = useTranslation();
  if (activities.length === 0) return null;
  return (
    <ul className={styles.list} aria-label={t("assistants.activities")}>
      {activities.map((activity) => (
        <ActivityItem key={activity.id} activity={activity} onChange={onChange} />
      ))}
    </ul>
  );
}
