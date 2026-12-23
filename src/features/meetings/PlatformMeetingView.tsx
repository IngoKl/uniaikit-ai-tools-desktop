/**
 * A meeting that lives only on the platform (recorded in the web app, or
 * shared from another PC): read here, edited on the web. Speakers are named
 * per turn on the web page; this view shows who spoke.
 */
import {
  Button,
  Caption1,
  makeStyles,
  Spinner,
  Subtitle1,
  Subtitle2,
  Text,
  tokens,
} from "@fluentui/react-components";
import { OpenRegular } from "@fluentui/react-icons";
import { useTranslation } from "react-i18next";
import { SURFACE_GRAIN } from "@/app/atmosphere";
import { AiNotice } from "@/components/AiNotice";
import { ErrorState } from "@/components/ErrorState";
import { MarkdownView } from "@/components/MarkdownView";
import { useOpenExternal } from "@/components/OpenLink";
import { formatDuration } from "./meetings";
import { type MeetingSummary, usePlatformMeeting } from "./sync";

const useStyles = makeStyles({
  root: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalL, minWidth: 0 },
  header: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalXS },
  meta: { color: tokens.colorNeutralForeground3 },
  inset: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalM,
    padding: tokens.spacingHorizontalL,
    borderRadius: tokens.borderRadiusXLarge,
    backgroundColor: tokens.colorNeutralBackground3,
    backgroundImage: SURFACE_GRAIN,
  },
  turns: {
    listStyleType: "none",
    margin: 0,
    padding: 0,
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalS,
  },
  turn: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalXXS },
  speaker: { color: tokens.colorNeutralForeground2 },
  text: { whiteSpace: "pre-wrap", overflowWrap: "anywhere" },
});

export function PlatformMeetingView({ summary }: { summary: MeetingSummary }) {
  const styles = useStyles();
  const { t, i18n } = useTranslation();
  const openLink = useOpenExternal();
  const meeting = usePlatformMeeting(summary.id);
  const when = new Intl.DateTimeFormat(i18n.language, {
    dateStyle: "full",
    timeStyle: "short",
  }).format(new Date(summary.recorded_at ?? summary.created_at));
  const duration =
    summary.duration_seconds != null ? ` · ${formatDuration(summary.duration_seconds)}` : "";

  return (
    <div className={styles.root}>
      <header className={styles.header}>
        <Subtitle1 as="h2">{summary.title}</Subtitle1>
        <Caption1 className={styles.meta}>
          {`${when}${duration} · ${
            summary.origin_app === "web"
              ? t("meetings.platform.fromWeb")
              : t("meetings.platform.fromDesktop")
          }`}
        </Caption1>
      </header>
      <div>
        <Button icon={<OpenRegular />} onClick={() => openLink(summary.web_url)}>
          {t("meetings.share.openWeb")}
        </Button>
      </div>
      <Text>{t("meetings.platform.readOnly")}</Text>
      {meeting.isPending ? (
        <Spinner size="tiny" label={t("app.loading")} labelPosition="after" />
      ) : meeting.data === undefined ? (
        <ErrorState error={meeting.error} onRetry={() => void meeting.refetch()} />
      ) : (
        <>
          {meeting.data.notes.map((note) => (
            <section key={note.id} className={styles.inset} aria-label={note.title}>
              <Subtitle2 as="h3">{note.title}</Subtitle2>
              <MarkdownView markdown={note.markdown} />
              {/* Only a note a tool wrote names one; a typed note has none. */}
              {Boolean(note.tool_id) && <AiNotice kind="result" />}
            </section>
          ))}
          <section className={styles.inset} aria-labelledby={`platform-transcript-${summary.id}`}>
            <Subtitle2 as="h3" id={`platform-transcript-${summary.id}`}>
              {t("meetings.transcript.title")}
            </Subtitle2>
            <ol className={styles.turns}>
              {meeting.data.transcript.turns.map((turn) => {
                const speaker = meeting.data.speakers.find((s) => s.id === turn.speaker);
                return (
                  <li key={turn.id} className={styles.turn}>
                    {speaker !== undefined && (
                      <Text weight="semibold" size={200} className={styles.speaker}>
                        {speaker.label}
                      </Text>
                    )}
                    <Text className={styles.text}>{turn.text}</Text>
                  </li>
                );
              })}
            </ol>
          </section>
        </>
      )}
    </div>
  );
}
