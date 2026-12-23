/**
 * Einstellungen → Updates (docs/architecture.md#updates): whether a newer
 * version is out, its notes, and „Jetzt aktualisieren“. The core reads the
 * release, checks the installer's signature and runs it; the installer
 * restarts the app. Unsaved documents are asked about right before that, not
 * before the download, during which the person may go on writing. A locked
 * build does not update itself and says so.
 */
import {
  Body1,
  Button,
  Caption1,
  Field,
  makeStyles,
  ProgressBar,
  Subtitle2,
  Text,
  tokens,
} from "@fluentui/react-components";
import { ArrowDownloadRegular, ArrowSyncRegular } from "@fluentui/react-icons";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { queryKeys } from "@/app/queryClient";
import { useServices } from "@/app/services";
import { Surface } from "@/components/Surface";
import { useMayLeave } from "@/features/editor/UnsavedGuard";
import { updateErrorMessage } from "@/lib/errorMessage";
import type { UpdateProgress } from "@/platform/bridge";

const useStyles = makeStyles({
  muted: { color: tokens.colorNeutralForeground3 },
  action: { alignSelf: "flex-start" },
  notes: { whiteSpace: "pre-wrap" },
});

/** The share downloaded, 0 to 1; `null` while the size is unknown. */
export function progressShare(progress: UpdateProgress | null): number | null {
  if (progress === null || progress.total === null || progress.total <= 0) return null;
  return Math.min(1, progress.downloaded / progress.total);
}

export function UpdateSettings() {
  const styles = useStyles();
  const { t } = useTranslation();
  const { appInfo, bridge } = useServices();
  const queryClient = useQueryClient();
  const mayLeave = useMayLeave();
  const [progress, setProgress] = useState<UpdateProgress | null>(null);
  const enabled = appInfo.updatesEnabled;

  const check = useQuery({
    queryKey: queryKeys.update,
    queryFn: () => bridge.updates.check(),
    enabled,
    staleTime: 5 * 60 * 1000,
  });
  const install = useMutation({
    mutationFn: async () => {
      setProgress(null);
      await bridge.updates.download();
      if (await mayLeave("update")) await bridge.updates.install();
    },
    // What was found may be gone or changed: ask again, so the view does not
    // offer an update next to an error that says there is none.
    onError: () => void queryClient.invalidateQueries({ queryKey: queryKeys.update }),
  });

  useEffect(() => {
    if (!enabled) return;
    const stopProgress = bridge.updates.onProgress(setProgress);
    // A background check found a version: ask again, so this view shows it.
    const stopAvailable = bridge.updates.onAvailable(() => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.update });
    });
    return () => {
      stopProgress();
      stopAvailable();
    };
  }, [bridge, enabled, queryClient]);

  const update = check.data ?? null;
  const share = progressShare(progress);

  return (
    <Surface compact aria-labelledby="settings-updates">
      <Subtitle2 id="settings-updates">{t("updates.title")}</Subtitle2>
      <Caption1 className={styles.muted}>
        {t("updates.current", { version: appInfo.version })}
      </Caption1>
      {!enabled ? (
        <Body1>{t("updates.disabled")}</Body1>
      ) : (
        <>
          <Body1 role="status">
            {check.isFetching
              ? t("updates.checking")
              : update
                ? t("updates.available", { version: update.version })
                : check.isSuccess
                  ? t("updates.upToDate")
                  : ""}
          </Body1>
          {check.isError && !check.isFetching && (
            <Text role="alert">{updateErrorMessage(t, check.error)}</Text>
          )}
          {update?.notes && (
            <>
              <Body1 id="settings-update-notes">{t("updates.notes")}</Body1>
              <Text className={styles.notes} aria-labelledby="settings-update-notes" role="note">
                {update.notes}
              </Text>
            </>
          )}
          {update ? (
            <>
              <Caption1 id="settings-update-hint" className={styles.muted}>
                {t("updates.restartHint")}
              </Caption1>
              {/* Stays mounted while installing, so focus does not fall to the page. */}
              <Button
                className={styles.action}
                appearance="primary"
                icon={<ArrowDownloadRegular />}
                aria-describedby="settings-update-hint"
                disabledFocusable={install.isPending}
                onClick={() => install.mutate()}
              >
                {t("updates.install")}
              </Button>
              {install.isPending && (
                <Field
                  label={t("updates.installing")}
                  hint={
                    share === null
                      ? null
                      : t("updates.progress", { percent: Math.round(share * 100) })
                  }
                >
                  {/* Without a value the bar runs indeterminate, until the size is known. */}
                  <ProgressBar max={1} {...(share !== null && { value: share })} />
                </Field>
              )}
            </>
          ) : (
            <Button
              className={styles.action}
              icon={<ArrowSyncRegular />}
              disabledFocusable={check.isFetching}
              onClick={() => void check.refetch()}
            >
              {t("updates.check")}
            </Button>
          )}
          {install.isError && <Text role="alert">{updateErrorMessage(t, install.error)}</Text>}
        </>
      )}
    </Surface>
  );
}
