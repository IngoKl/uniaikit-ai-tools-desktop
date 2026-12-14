/** The route `/settings/dictation`: the dictation settings page. */
import { Body1, Button, makeStyles, Spinner, tokens } from "@fluentui/react-components";
import { ArrowLeftRegular } from "@fluentui/react-icons";
import { useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { ErrorState } from "@/components/ErrorState";
import { PageHeader } from "@/components/PageHeader";
import { Surface } from "@/components/Surface";
import { DictationSection } from "./DictationSection";
import { useDictationState, useRefreshDictationConfig } from "./useDictation";

const useStyles = makeStyles({
  root: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalL,
    maxWidth: "720px",
  },
  back: { alignSelf: "flex-start" },
});

export function DictationSettingsView() {
  const styles = useStyles();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const state = useDictationState();
  useRefreshDictationConfig();
  return (
    <div className={styles.root}>
      <Button
        className={styles.back}
        appearance="subtle"
        icon={<ArrowLeftRegular />}
        onClick={() => void navigate({ to: "/settings" })}
      >
        {t("dictation.back")}
      </Button>
      <PageHeader title={t("dictation.title")} lead={t("dictation.lead")} />
      {state.isPending && <Spinner label={t("dictation.loading")} />}
      {state.isError && <ErrorState error={state.error} onRetry={() => void state.refetch()} />}
      {state.data && !state.data.configured && (
        <Surface compact>
          <Body1>{t("dictation.notConfigured")}</Body1>
        </Surface>
      )}
      {state.data?.configured && <DictationSection state={state.data} />}
    </div>
  );
}
