/**
 * The Lernbegleitung in the app: the chat with its side
 * panel, the logged Lerneinheiten (`?pane=sessions`) and the learner's
 * switches (`?pane=settings`). The state decides what shows: refused for
 * the person (`403 learning_assistant_disabled`), not set up yet (consent
 * and setup stay on the web: „Im Browser einrichten“), paused, or on. The
 * learner's own name for it heads every pane.
 */
import {
  Body1,
  Button,
  MessageBar,
  MessageBarActions,
  MessageBarBody,
  makeStyles,
  mergeClasses,
  Spinner,
  Tab,
  TabList,
  tokens,
} from "@fluentui/react-components";
import { ArrowClockwiseRegular, OpenRegular } from "@fluentui/react-icons";
import { useNavigate } from "@tanstack/react-router";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { isApiError } from "@/api/errors";
import type { LearningAssistantState } from "@/api/types";
import { ErrorState } from "@/components/ErrorState";
import { useOpenExternal } from "@/components/OpenLink";
import { PageHeader } from "@/components/PageHeader";
import { Surface } from "@/components/Surface";
import { LearningHome } from "./LearningHome";
import { LearningSessions } from "./LearningSessions";
import { LearningSettings } from "./LearningSettings";
import { learningErrorMessage, useLearningState, useUpdateLearningSettings } from "./learning";

export type LearningPane = "chat" | "sessions" | "settings";

const NARROW = "@media (max-width: 900px)";

const useStyles = makeStyles({
  root: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalL },
  // The chat fills the view and scrolls inside. In a window too short for it
  // the page scrolls too, as it does where the panel follows below the chat.
  chatRoot: { height: "100%", minHeight: "min-content", [NARROW]: { minHeight: 0 } },
  chatPanel: { flexGrow: 1, flexShrink: 0, flexBasis: 0, minHeight: "420px" },
  setup: { maxWidth: "640px" },
  actions: { display: "flex", flexWrap: "wrap", gap: tokens.spacingHorizontalS },
});

/** The learner's name for their Lernbegleitung, else „Lernbegleitung“. */
export function learningTitle(state: LearningAssistantState | undefined, fallback: string): string {
  const name = state?.name.trim() ?? "";
  return name === "" ? fallback : name;
}

function NotSetUp({
  state,
  title,
  error,
  onCheck,
}: {
  state: LearningAssistantState;
  title: string;
  /** Why the last check failed, or `null`. */
  error: unknown;
  onCheck: () => void;
}) {
  const styles = useStyles();
  const { t } = useTranslation();
  const openLink = useOpenExternal();
  return (
    <Surface className={styles.setup} aria-label={t("learning.setup.title")}>
      <Body1>{t("learning.setup.body", { name: title })}</Body1>
      {error !== null && <ErrorState error={error} />}
      <div className={styles.actions}>
        <Button
          appearance="primary"
          icon={<OpenRegular />}
          onClick={() => openLink(state.setup_url)}
        >
          {t("learning.setup.open")}
        </Button>
        <Button icon={<ArrowClockwiseRegular />} onClick={onCheck}>
          {t("learning.setup.check")}
        </Button>
      </div>
    </Surface>
  );
}

function StateBanners({ state, title }: { state: LearningAssistantState; title: string }) {
  const { t } = useTranslation();
  const update = useUpdateLearningSettings();
  const [failed, setFailed] = useState<string | null>(null);
  const resume = async () => {
    setFailed(null);
    try {
      await update.mutateAsync({ paused: false });
    } catch (error) {
      setFailed(learningErrorMessage(t, error));
    }
  };
  return (
    <>
      {!state.active && (
        <MessageBar intent="info">
          <MessageBarBody>{t("learning.inactive", { name: title })}</MessageBarBody>
        </MessageBar>
      )}
      {state.paused && (
        <MessageBar intent="warning">
          <MessageBarBody>{t("learning.paused", { name: title })}</MessageBarBody>
          <MessageBarActions>
            <Button size="small" disabled={update.isPending} onClick={() => void resume()}>
              {t("learning.resume")}
            </Button>
          </MessageBarActions>
        </MessageBar>
      )}
      {failed !== null && (
        <MessageBar intent="error" role="alert">
          <MessageBarBody>{failed}</MessageBarBody>
        </MessageBar>
      )}
    </>
  );
}

export function LearningView({ pane = "chat" }: { pane?: LearningPane }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const state = useLearningState();
  const title = learningTitle(state.data, t("nav.learning"));
  const tabsId = useId();
  const tabId = (value: LearningPane) => `${tabsId}-tab-${value}`;
  const panelId = `${tabsId}-panel`;
  const show = (next: unknown) => {
    if (next !== "chat" && next !== "sessions" && next !== "settings") return;
    void navigate({ to: "/lernen", search: next === "chat" ? {} : { pane: next } });
  };

  if (state.isPending) return <Spinner label={t("app.loading")} />;
  // Refused for the person (switched off): the server's sentence, nothing to retry.
  const refused = isApiError(state.error) && state.error.status === 403;
  if (refused || state.data === undefined) {
    return (
      <div className={styles.root}>
        <PageHeader title={title} />
        {refused ? (
          <MessageBar intent="info">
            <MessageBarBody>{learningErrorMessage(t, state.error)}</MessageBarBody>
          </MessageBar>
        ) : (
          <ErrorState error={state.error} onRetry={() => void state.refetch()} />
        )}
      </div>
    );
  }
  const data = state.data;
  if (!data.set_up) {
    return (
      <div className={styles.root}>
        <PageHeader title={title} lead={t("learning.setup.lead")} />
        <NotSetUp
          state={data}
          title={title}
          error={state.error}
          onCheck={() => void state.refetch()}
        />
      </div>
    );
  }

  return (
    <div className={mergeClasses(styles.root, pane === "chat" && styles.chatRoot)}>
      <PageHeader
        title={title}
        {...(data.role_label !== undefined && data.role_label !== "" && { lead: data.role_label })}
      />
      <TabList
        selectedValue={pane}
        onTabSelect={(_, tab) => show(tab.value)}
        aria-label={t("learning.panes", { name: title })}
      >
        {(["chat", "sessions", "settings"] as const).map((value) => (
          <Tab
            key={value}
            value={value}
            id={tabId(value)}
            {...(value === pane && { "aria-controls": panelId })}
          >
            {t(`learning.pane.${value}`)}
          </Tab>
        ))}
      </TabList>
      <StateBanners state={data} title={title} />
      <div
        role="tabpanel"
        id={panelId}
        aria-labelledby={tabId(pane)}
        className={mergeClasses(pane === "chat" && styles.chatPanel)}
      >
        {pane === "chat" && <LearningHome state={data} title={title} />}
        {pane === "sessions" && <LearningSessions />}
        {pane === "settings" && <LearningSettings state={data} title={title} />}
      </div>
    </div>
  );
}
