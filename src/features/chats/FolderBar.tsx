/**
 * The KI-Chat's working-folder bar for folders on this PC:
 * the folders this chat may use as chips, „Ordner hinzufügen“ (whose menu
 * also takes a grant back) and whether the chat asks before it acts. The paths stay in the native core; the bar
 * knows only each grant's name and whether it may be changed.
 */
import {
  Badge,
  Button,
  Caption1,
  Menu,
  MenuDivider,
  MenuGroup,
  MenuGroupHeader,
  MenuItem,
  MenuList,
  MenuPopover,
  MenuTrigger,
  makeStyles,
  Radio,
  RadioGroup,
  tokens,
} from "@fluentui/react-components";
import { AddRegular, DismissRegular, FolderRegular } from "@fluentui/react-icons";
import { useId } from "react";
import { useTranslation } from "react-i18next";
import type { LocalFolderGrant } from "@/platform/bridge";
import type { FolderMode } from "./localFolders";

const useStyles = makeStyles({
  root: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalXS,
    padding: `${tokens.spacingVerticalS} ${tokens.spacingHorizontalM}`,
    borderRadius: tokens.borderRadiusLarge,
    backgroundColor: tokens.colorNeutralBackground3,
  },
  row: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
  },
  chips: {
    listStyle: "none",
    margin: 0,
    padding: 0,
    display: "contents",
  },
  chip: {
    display: "inline-flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalXS,
    paddingLeft: tokens.spacingHorizontalS,
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorNeutralBackground1,
    border: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
  },
  label: { overflowWrap: "anywhere" },
  mode: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
    border: "none",
    margin: 0,
    padding: 0,
  },
  legend: { padding: 0, color: tokens.colorNeutralForeground2 },
  hint: { color: tokens.colorNeutralForeground3 },
  menuNote: { maxWidth: "280px", height: "auto", whiteSpace: "normal", fontWeight: "normal" },
});

export interface FolderBarProps {
  /** Every folder this account granted on this PC. */
  grants: readonly LocalFolderGrant[];
  /** The folders this chat uses. */
  active: readonly LocalFolderGrant[];
  mode: FolderMode;
  busy: boolean;
  onAdd: (writable: boolean) => void;
  onUse: (grant: LocalFolderGrant) => void;
  /** This chat stops using the folder; it stays granted. */
  onRemove: (grant: string) => void;
  /** Takes the grant back, for every chat. */
  onRevoke: (grant: string) => void;
  onModeChange: (mode: FolderMode) => void;
  /** The browser cannot open real folders: „Ordner hinzufügen“ adds a sample folder. */
  sampleOnly?: boolean;
}

export function FolderBar({
  grants,
  active,
  mode,
  busy,
  onAdd,
  onUse,
  onRemove,
  onRevoke,
  onModeChange,
  sampleOnly = false,
}: FolderBarProps) {
  const styles = useStyles();
  const { t } = useTranslation();
  const legendId = useId();
  const hintId = useId();
  const inUse = new Set(active.map((folder) => folder.grant));
  const unused = grants.filter((folder) => !inUse.has(folder.grant));

  return (
    <section className={styles.root} aria-label={t("chats.folders.barLabel")}>
      <div className={styles.row}>
        <ul className={styles.chips} aria-label={t("chats.folders.barLabel")}>
          {active.map((folder) => (
            <li key={folder.grant} className={styles.chip}>
              <FolderRegular aria-hidden />
              <span className={styles.label}>{folder.label}</span>
              <Badge appearance="tint" color={folder.writable ? "brand" : "informative"}>
                {folder.writable ? t("chats.folders.writable") : t("chats.folders.readOnly")}
              </Badge>
              <Button
                appearance="subtle"
                size="small"
                icon={<DismissRegular />}
                aria-label={t("chats.folders.remove", { label: folder.label })}
                disabled={busy}
                onClick={() => onRemove(folder.grant)}
              />
            </li>
          ))}
        </ul>
        <Menu>
          <MenuTrigger disableButtonEnhancement>
            <Button appearance="subtle" size="small" icon={<AddRegular />} disabled={busy}>
              {t("chats.folders.add")}
            </Button>
          </MenuTrigger>
          <MenuPopover>
            <MenuList>
              {unused.length > 0 && (
                <>
                  <MenuGroup>
                    <MenuGroupHeader>{t("chats.folders.known")}</MenuGroupHeader>
                    {unused.map((folder) => (
                      <MenuItem key={folder.grant} onClick={() => onUse(folder)}>
                        {t("chats.folders.useKnown", { label: folder.label })}
                      </MenuItem>
                    ))}
                  </MenuGroup>
                  <MenuDivider />
                </>
              )}
              {sampleOnly && (
                <MenuGroupHeader className={styles.menuNote}>
                  {t("chats.folders.noPicker")}
                </MenuGroupHeader>
              )}
              <MenuItem onClick={() => onAdd(false)}>{t("chats.folders.addReadOnly")}</MenuItem>
              <MenuItem onClick={() => onAdd(true)}>{t("chats.folders.addWritable")}</MenuItem>
              {grants.length > 0 && (
                <>
                  <MenuDivider />
                  <MenuGroup>
                    <MenuGroupHeader>{t("chats.folders.revokeTitle")}</MenuGroupHeader>
                    {grants.map((folder) => (
                      <MenuItem
                        key={folder.grant}
                        secondaryContent={
                          folder.writable
                            ? t("chats.folders.writable")
                            : t("chats.folders.readOnly")
                        }
                        onClick={() => onRevoke(folder.grant)}
                      >
                        {t("chats.folders.revoke", { label: folder.label })}
                      </MenuItem>
                    ))}
                  </MenuGroup>
                </>
              )}
            </MenuList>
          </MenuPopover>
        </Menu>
      </div>
      {active.length === 0 ? (
        <Caption1 className={styles.hint}>{t("chats.folders.none")}</Caption1>
      ) : (
        <>
          <div className={styles.mode}>
            <Caption1 id={legendId} className={styles.legend}>
              {t("chats.folders.mode")}
            </Caption1>
            <RadioGroup
              layout="horizontal"
              value={mode}
              aria-labelledby={legendId}
              aria-describedby={mode === "auto" ? hintId : undefined}
              disabled={busy}
              onChange={(_, data) => onModeChange(data.value === "auto" ? "auto" : "ask")}
            >
              <Radio value="ask" label={t("chats.folders.modeAsk")} />
              <Radio value="auto" label={t("chats.folders.modeAuto")} />
            </RadioGroup>
          </div>
          {mode === "auto" && (
            <Caption1 id={hintId} className={styles.hint}>
              {t("chats.folders.modeAutoHint")}
            </Caption1>
          )}
        </>
      )}
    </section>
  );
}
