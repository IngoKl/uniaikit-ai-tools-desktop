/**
 * One calm line at the point where files are picked or dropped: which
 * platform instance they go to (by its host name) and that the model
 * processes them there. It describes; it does not judge.
 */
import { Caption1, makeStyles, mergeClasses, tokens } from "@fluentui/react-components";
import { useTranslation } from "react-i18next";
import { useServices } from "@/app/services";
import { instanceHost } from "@/platform/instanceAddress";

const useStyles = makeStyles({
  line: { color: tokens.colorNeutralForeground3 },
});

export function FilesDataLine({ className }: { className?: string }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const { appInfo } = useServices();
  return (
    <Caption1 className={mergeClasses(styles.line, className)}>
      {t("form.dataLine", { host: instanceHost(appInfo.platformUrl) })}
    </Caption1>
  );
}
