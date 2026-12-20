/**
 * Sharing one recording with the platform: the switch,
 * where the meeting is now, and the choice when both versions changed.
 * The audio is never shared; only the transcript and the analyses.
 */
import {
  Button,
  Caption1,
  MessageBar,
  MessageBarActions,
  MessageBarBody,
  MessageBarTitle,
  makeStyles,
  Switch,
  tokens,
} from "@fluentui/react-components";
import { OpenRegular } from "@fluentui/react-icons";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { SURFACE_GRAIN } from "@/app/atmosphere";
import { useServices } from "@/app/services";
import { meetingErrorMessage } from "@/lib/errorMessage";
import type { MeetingRecording } from "@/platform/meetings";
import type { Conflict, ConflictChoice, MeetingSummary } from "./sync";

const useStyles = makeStyles({
  inset: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalS,
    padding: tokens.spacingHorizontalL,
    borderRadius: tokens.borderRadiusXLarge,
    backgroundColor: tokens.colorNeutralBackground3,
    backgroundImage: SURFACE_GRAIN,
  },
  row: { display: "flex", flexWrap: "wrap", gap: tokens.spacingHorizontalS, alignItems: "center" },
});

export function SharePanel({
  recording,
  platform,
  conflict,
  onResolve,
}: {
  recording: MeetingRecording;
  /** The meeting in the platform's list; `undefined` while it is not there (yet). */
  platform: MeetingSummary | undefined;
  conflict: Conflict | undefined;
  onResolve: (choice: ConflictChoice) => Promise<void>;
}) {
  const styles = useStyles();
  const { t } = useTranslation();
  const { bridge } = useServices();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const { shared } = recording.share;

  const act = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (caught) {
      setError(caught);
    } finally {
      setBusy(false);
    }
  };

  const status = !shared
    ? recording.share.platformId !== null && platform !== undefined
      ? t("meetings.share.stopped")
      : t("meetings.share.localOnly")
    : recording.transcript.chars === 0 || recording.transcript.status === "running"
      ? t("meetings.share.waiting")
      : platform !== undefined
        ? t("meetings.share.onPlatform")
        : t("meetings.share.syncing");

  return (
    <section className={styles.inset} aria-label={t("meetings.share.title")}>
      <Switch
        label={t("meetings.share.label")}
        checked={shared}
        disabled={busy}
        onChange={(_, data) =>
          void act(() => bridge.meetings.setShared(recording.id, data.checked))
        }
      />
      <Caption1 role="status">{status}</Caption1>
      {platform !== undefined && (
        <div className={styles.row}>
          <Button
            size="small"
            icon={<OpenRegular />}
            onClick={() => void act(() => bridge.openExternal(platform.web_url))}
          >
            {t("meetings.share.openWeb")}
          </Button>
        </div>
      )}
      {conflict !== undefined && (
        <MessageBar intent="warning" layout="multiline">
          <MessageBarBody>
            <MessageBarTitle>{t("meetings.share.conflictTitle")}</MessageBarTitle>
            {t("meetings.share.conflictText")}
          </MessageBarBody>
          <MessageBarActions>
            <Button disabled={busy} onClick={() => void act(() => onResolve("platform"))}>
              {t("meetings.share.takePlatform")}
            </Button>
            <Button disabled={busy} onClick={() => void act(() => onResolve("mine"))}>
              {t("meetings.share.keepMine")}
            </Button>
          </MessageBarActions>
        </MessageBar>
      )}
      {error !== null && (
        <MessageBar intent="error" role="alert">
          <MessageBarBody>{meetingErrorMessage(t, error)}</MessageBarBody>
        </MessageBar>
      )}
    </section>
  );
}
