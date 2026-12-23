/**
 * The folder pickers of a tool page: an input folder next to the single
 * files, and an output folder for the result files. Most people run single
 * files, so the pickers wait in a disclosure that opens by itself only when a
 * folder is in use (the last ones are offered again) or keeps a run from
 * starting.
 *
 * Info and controls sit on separate rows; every action is a button. The
 * listing shows what would be sent against the upload limits before anything
 * is sent. The core holds the paths; this view shows them and holds tokens.
 */
import {
  Accordion,
  AccordionHeader,
  AccordionItem,
  AccordionPanel,
  Button,
  Caption1,
  Checkbox,
  MessageBar,
  MessageBarBody,
  makeStyles,
  mergeClasses,
  Spinner,
  Text,
  tokens,
} from "@fluentui/react-components";
import { ArrowSyncRegular, DismissRegular, FolderOpenRegular } from "@fluentui/react-icons";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useServices } from "@/app/services";
import { visuallyHidden } from "@/components/visuallyHidden";
import type { ToolFolder, ToolFolderRole } from "@/platform/bridge";
import { instanceHost } from "@/platform/instanceAddress";
import { type BatchPlan, formatSize } from "./plan";
import type { FolderSelection } from "./useFolderSelection";

const useStyles = makeStyles({
  root: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalM,
    margin: 0,
    minWidth: 0,
    padding: tokens.spacingHorizontalL,
    border: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusLarge,
    backgroundColor: tokens.colorNeutralBackground2,
  },
  bare: { border: "none", margin: 0, padding: 0, minWidth: 0 },
  legend: { padding: 0, marginBottom: tokens.spacingVerticalXS },
  group: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalS },
  info: { color: tokens.colorNeutralForeground3, overflowWrap: "anywhere" },
  path: { overflowWrap: "anywhere" },
  controls: { display: "flex", flexWrap: "wrap", gap: tokens.spacingHorizontalS },
  names: { overflowWrap: "anywhere" },
  // The disclosure's button shows the same words.
  srOnly: visuallyHidden,
});

export interface FolderPanelProps {
  selection: FolderSelection;
  plan: BatchPlan;
  /** Files one run takes. */
  perRun: number;
  maxFileBytes: number | undefined;
  /** What the files of one run may have together. */
  maxPartBytes: number | undefined;
  /** The tool's types, like `.pdf`. */
  extensions: readonly string[];
  /** A run is going: the pickers wait. */
  busy: boolean;
  /** The folders, as they are, keep the run from starting: the person must see them. */
  blocksRun: boolean;
}

export function FolderPanel({
  selection,
  plan,
  perRun,
  maxFileBytes,
  maxPartBytes,
  extensions,
  busy,
  blocksRun,
}: FolderPanelProps) {
  const styles = useStyles();
  const { t, i18n } = useTranslation();
  const { appInfo } = useServices();
  const { listing } = selection;
  const tooDeep = listing?.skipped.filter((entry) => entry.reason === "too_deep").length ?? 0;
  const inUse = selection.input !== null || selection.output !== null;
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (inUse || blocksRun) setOpen(true);
  }, [inUse, blocksRun]);

  const choose = (role: ToolFolderRole) =>
    void selection.pick(
      role,
      t(role === "input" ? "toolFolders.dialogInput" : "toolFolders.dialogOutput"),
    );

  const pickers = (
    <fieldset className={styles.root} disabled={busy}>
      <legend className={styles.srOnly}>{t("toolFolders.legend")}</legend>

      <Caption1 className={styles.info}>
        {t("toolFolders.privacy", { host: instanceHost(appInfo.platformUrl) })}
      </Caption1>

      <FolderRow
        which="input"
        label={t("toolFolders.input")}
        folder={selection.input}
        chooseLabel={t("toolFolders.chooseInput")}
        removeLabel={t("toolFolders.removeInput")}
        onChoose={() => choose("input")}
        onRemove={() => selection.clear("input")}
      >
        {selection.input !== null && (
          <>
            <Checkbox
              label={t("toolFolders.recursive")}
              checked={selection.recursive}
              onChange={(_, data) => selection.setRecursive(data.checked === true)}
            />
            <div role="status" aria-live="polite" className={styles.group}>
              {selection.loading && (
                <Spinner size="tiny" label={t("toolFolders.loading")} labelPosition="after" />
              )}
              {!selection.loading && listing !== null && (
                <>
                  <Text>
                    {t("toolFolders.listing", {
                      count: listing.files.length,
                      size: formatSize(
                        listing.files.reduce((sum, file) => sum + file.size, 0),
                        i18n.language,
                      ),
                    })}
                  </Text>
                  <Caption1 className={styles.info}>
                    {maxFileBytes === undefined
                      ? t("toolFolders.listingLimitsCount", { count: perRun })
                      : t("toolFolders.listingLimits", {
                          size: formatSize(maxFileBytes, i18n.language),
                          count: perRun,
                        })}
                  </Caption1>
                  {listing.files.length === 0 && (
                    <Caption1 className={styles.info}>
                      {t("toolFolders.empty", { types: extensions.join(", ") })}
                    </Caption1>
                  )}
                  {listing.ignored > 0 && (
                    <Caption1 className={styles.info}>
                      {t("toolFolders.ignored", { count: listing.ignored })}
                    </Caption1>
                  )}
                  {listing.skipped.length > tooDeep && (
                    <Caption1 className={styles.info}>
                      {t("toolFolders.skipped", { count: listing.skipped.length - tooDeep })}
                    </Caption1>
                  )}
                  {tooDeep > 0 && (
                    <Caption1 className={styles.info}>
                      {t("toolFolders.tooDeep", { count: tooDeep })}
                    </Caption1>
                  )}
                </>
              )}
            </div>
            <div className={styles.controls}>
              <Button
                size="small"
                appearance="subtle"
                icon={<ArrowSyncRegular />}
                onClick={selection.refresh}
              >
                {t("toolFolders.refresh")}
              </Button>
            </div>
          </>
        )}
      </FolderRow>

      {selection.listingError !== null && (
        <MessageBar intent="error" role="alert">
          <MessageBarBody>{t("toolFolders.listFailed")}</MessageBarBody>
        </MessageBar>
      )}
      {listing?.truncated === true && (
        <MessageBar intent="warning">
          <MessageBarBody>
            {t("toolFolders.truncated", { count: listing.files.length })}
          </MessageBarBody>
        </MessageBar>
      )}
      {plan.tooLarge.length > 0 && maxFileBytes !== undefined && (
        <MessageBar intent="warning">
          <MessageBarBody className={styles.names}>
            {t("toolFolders.tooLarge", {
              count: plan.tooLarge.length,
              size: formatSize(maxFileBytes, i18n.language),
              names: plan.tooLarge.map((file) => file.name).join(", "),
            })}
          </MessageBarBody>
        </MessageBar>
      )}
      {listing !== null && listing.files.length > 0 && plan.count === 0 && (
        <MessageBar intent="error" role="alert">
          <MessageBarBody>{t("toolFolders.nothingToSend")}</MessageBarBody>
        </MessageBar>
      )}
      {plan.parts.length > 1 && (
        <MessageBar intent="info">
          <MessageBarBody>
            {plan.splitBySize && maxPartBytes !== undefined
              ? t("toolFolders.partsBySize", {
                  size: formatSize(maxPartBytes, i18n.language),
                  count: plan.count,
                  parts: plan.parts.length,
                })
              : perRun === 1
                ? t("toolFolders.partsOfOne", { count: plan.count, parts: plan.parts.length })
                : t("toolFolders.parts", {
                    max: perRun,
                    count: plan.count,
                    parts: plan.parts.length,
                  })}
          </MessageBarBody>
        </MessageBar>
      )}

      <FolderRow
        which="output"
        label={t("toolFolders.output")}
        folder={selection.output}
        chooseLabel={t("toolFolders.chooseOutput")}
        removeLabel={t("toolFolders.removeOutput")}
        onChoose={() => choose("output")}
        onRemove={() => selection.clear("output")}
      >
        <Caption1 className={styles.info}>{t("toolFolders.outputHint")}</Caption1>
      </FolderRow>

      {selection.relation === "same" && (
        <MessageBar intent="error" role="alert">
          <MessageBarBody>{t("toolFolders.same")}</MessageBarBody>
        </MessageBar>
      )}
      {selection.relation === "inside" && (
        <MessageBar intent="warning">
          <MessageBarBody>{t("toolFolders.inside")}</MessageBarBody>
        </MessageBar>
      )}
    </fieldset>
  );

  return (
    <Accordion
      collapsible
      openItems={open ? ["folders"] : []}
      onToggle={() => setOpen((current) => !current)}
    >
      <AccordionItem value="folders">
        <AccordionHeader>{t("toolFolders.legend")}</AccordionHeader>
        <AccordionPanel>{pickers}</AccordionPanel>
      </AccordionItem>
    </Accordion>
  );
}

interface FolderRowProps {
  which: ToolFolderRole;
  label: string;
  folder: ToolFolder | null;
  chooseLabel: string;
  removeLabel: string;
  onChoose: () => void;
  onRemove: () => void;
  children?: React.ReactNode;
}

/** One folder: its name, the path, then the buttons; what follows is about this folder. */
function FolderRow({
  which,
  label,
  folder,
  chooseLabel,
  removeLabel,
  onChoose,
  onRemove,
  children,
}: FolderRowProps) {
  const styles = useStyles();
  const { t } = useTranslation();
  return (
    <fieldset className={mergeClasses(styles.group, styles.bare)} data-folder={which}>
      <legend className={styles.legend}>
        <Text weight="semibold">{label}</Text>
      </legend>
      <Text className={folder === null ? styles.info : styles.path}>
        {folder === null ? t("toolFolders.none") : folder.path}
      </Text>
      <div className={styles.controls}>
        <Button icon={<FolderOpenRegular />} onClick={onChoose}>
          {chooseLabel}
        </Button>
        {folder !== null && (
          <Button appearance="subtle" icon={<DismissRegular />} onClick={onRemove}>
            {removeLabel}
          </Button>
        )}
      </div>
      {children}
    </fieldset>
  );
}
