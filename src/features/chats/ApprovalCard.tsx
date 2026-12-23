/**
 * A change the KI-Chat asks the person to decide (contract `ProposalCard`).
 * Everything in the card comes from the model or the server and is
 * shown as plain text: the summary, file names, and the text a write would
 * save. A text file's diff is computed here, from the file as it is now on
 * this PC; nothing extra leaves the computer for it. A destructive change
 * (`effect: "destructive"`, e.g. `delete_files`) gets a warning look and says
 * where the files go.
 */
import {
  Body1,
  Button,
  Caption1,
  MessageBar,
  MessageBarBody,
  makeStyles,
  mergeClasses,
  Spinner,
  tokens,
} from "@fluentui/react-components";
import {
  CheckmarkRegular,
  DeleteRegular,
  DismissRegular,
  EditRegular,
  WarningRegular,
} from "@fluentui/react-icons";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ProposalCard } from "@/api/types";
import { SURFACE_GRAIN } from "@/app/atmosphere";
import { useServices } from "@/app/services";
import { visuallyHidden } from "@/components/visuallyHidden";
import { creditCount, formatCredits } from "@/lib/format";
import { documentKind, lineDiff, transferPairs } from "./localFolders";

const PREVIEW_LINES = 12;

const useStyles = makeStyles({
  card: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalS,
    padding: `${tokens.spacingVerticalM} ${tokens.spacingHorizontalL}`,
    borderRadius: tokens.borderRadiusXLarge,
    backgroundColor: tokens.colorNeutralBackground3,
    backgroundImage: SURFACE_GRAIN,
    border: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
  },
  destructive: {
    backgroundColor: tokens.colorStatusDangerBackground1,
    border: `${tokens.strokeWidthThin} solid ${tokens.colorStatusDangerBorder1}`,
  },
  heading: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
  },
  warningIcon: {
    flexShrink: 0,
    fontSize: tokens.fontSizeBase500,
    color: tokens.colorStatusDangerForeground1,
  },
  dangerButton: {
    backgroundColor: tokens.colorStatusDangerBackground3,
    color: tokens.colorNeutralForegroundOnBrand,
    ":hover": {
      backgroundColor: tokens.colorStatusDangerBackground3Hover,
      color: tokens.colorNeutralForegroundOnBrand,
    },
    ":hover:active": {
      backgroundColor: tokens.colorStatusDangerBackground3Pressed,
      color: tokens.colorNeutralForegroundOnBrand,
    },
  },
  title: { margin: 0, fontSize: tokens.fontSizeBase300, fontWeight: tokens.fontWeightSemibold },
  plain: { whiteSpace: "pre-wrap", overflowWrap: "anywhere" },
  meta: { color: tokens.colorNeutralForeground3, overflowWrap: "anywhere" },
  code: {
    margin: 0,
    maxHeight: "240px",
    overflow: "auto",
    padding: tokens.spacingHorizontalS,
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorNeutralBackground1,
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
  },
  srOnly: visuallyHidden,
  added: { color: tokens.colorPaletteGreenForeground1 },
  removed: { color: tokens.colorPaletteRedForeground1 },
  list: {
    margin: 0,
    paddingLeft: tokens.spacingHorizontalL,
    maxHeight: "200px",
    overflowY: "auto",
    overflowWrap: "anywhere",
  },
  actions: { display: "flex", flexWrap: "wrap", gap: tokens.spacingHorizontalS },
});

function stringParam(params: Record<string, unknown>, key: string): string {
  const value = params[key];
  return typeof value === "string" ? value : "";
}

/** The text a `write_file` would save, against the file as it is now. */
function WritePreview({ proposal }: { proposal: ProposalCard }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const { bridge } = useServices();
  const path = stringParam(proposal.params, "path");
  const content = stringParam(proposal.params, "content");
  const kind = documentKind(path);
  const grant = proposal.grant ?? null;
  // undefined: still reading; null: no such text file.
  const [before, setBefore] = useState<string | null | undefined>(
    kind === null && grant !== null ? undefined : null,
  );

  useEffect(() => {
    if (kind !== null || grant === null) return;
    let live = true;
    bridge.folders
      .readText(grant, path)
      .then((text) => live && setBefore(text))
      .catch(() => live && setBefore(null));
    return () => {
      live = false;
    };
  }, [bridge, grant, path, kind]);

  if (kind !== null) {
    return (
      <>
        <Caption1 className={styles.meta}>{t(`chats.folders.approval.${kind}`)}</Caption1>
        {content !== "" && (
          <details>
            <summary>{t("chats.folders.approval.documentPreview")}</summary>
            <pre className={styles.code}>
              {content.split("\n").slice(0, PREVIEW_LINES).join("\n")}
            </pre>
          </details>
        )}
      </>
    );
  }
  if (before === undefined) return <Spinner size="tiny" />;
  if (before === null) {
    return (
      <>
        <Caption1 className={styles.meta}>
          {t("chats.folders.approval.newFile", { size: content.length })}
        </Caption1>
        <pre className={styles.code}>{content.split("\n").slice(0, PREVIEW_LINES).join("\n")}</pre>
      </>
    );
  }
  const diff = lineDiff(before, content);
  if (diff === null) {
    return <Caption1 className={styles.meta}>{t("chats.folders.approval.noDiff")}</Caption1>;
  }
  return (
    <figure className={styles.code} aria-label={t("chats.folders.approval.diffLabel")}>
      {diff
        .filter((line) => line.kind !== "same")
        .map((line, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a diff never reorders
          <div key={index} className={line.kind === "added" ? styles.added : styles.removed}>
            <span className={styles.srOnly}>
              {line.kind === "added"
                ? t("chats.folders.approval.added")
                : t("chats.folders.approval.removed")}
            </span>
            <span aria-hidden>{line.kind === "added" ? "+ " : "− "}</span>
            {line.text}
          </div>
        ))}
    </figure>
  );
}

function Details({ proposal }: { proposal: ProposalCard }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const params = proposal.params;
  switch (proposal.tool) {
    case "write_file":
      return (
        <>
          <Caption1 className={styles.meta}>
            {t("chats.folders.approval.file", { path: stringParam(params, "path") })}
          </Caption1>
          <WritePreview proposal={proposal} />
        </>
      );
    case "move_files":
    case "copy_files": {
      const pairs = transferPairs(proposal.tool === "move_files" ? params.moves : params.copies);
      return (
        <ul className={styles.list} aria-label={t("chats.folders.approval.transfers")}>
          {pairs.map((pair, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the list never reorders
            <li key={index} className={styles.plain}>
              {pair.from} → {pair.to}
            </li>
          ))}
        </ul>
      );
    }
    case "make_folders":
    case "delete_files": {
      const paths = Array.isArray(params.paths)
        ? params.paths.filter((path): path is string => typeof path === "string")
        : [];
      return (
        <ul
          className={styles.list}
          aria-label={t(
            proposal.tool === "delete_files"
              ? "chats.folders.approval.deletions"
              : "chats.folders.approval.folders",
          )}
        >
          {paths.map((path, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the list never reorders
            <li key={index} className={styles.plain}>
              {path}
            </li>
          ))}
        </ul>
      );
    }
    default:
      return null;
  }
}

export interface ApprovalCardProps {
  proposal: ProposalCard;
  /** The name of the folder the call works in, when it is a local folder. */
  folderLabel: string | undefined;
  /** No run to decide on (another person's turn): the buttons are left out. */
  decidable: boolean;
  /** A decision is on its way, or an answer is being written: the buttons wait. */
  busy: boolean;
  error: boolean;
  onConfirm: () => void;
  onChange: () => void;
  onDismiss: () => void;
  /** The card went away with the focus in it, so the focus needs a new place. */
  onFocusLost: () => void;
}

export function ApprovalCard({
  proposal,
  folderLabel,
  decidable,
  busy,
  error,
  onConfirm,
  onChange,
  onDismiss,
  onFocusLost,
}: ApprovalCardProps) {
  const styles = useStyles();
  const { t, i18n } = useTranslation();
  const titleId = useId();
  const cardRef = useRef<HTMLElement>(null);
  const onFocusLostRef = useRef(onFocusLost);
  onFocusLostRef.current = onFocusLost;
  // A layout effect cleans up while the card is still in the document, so the
  // focus can still be found in it.
  useLayoutEffect(() => {
    const card = cardRef.current;
    return () => {
      if (card?.contains(document.activeElement)) onFocusLostRef.current();
    };
  }, []);
  const destructive = proposal.effect === "destructive";
  const trash = proposal.tool === "delete_files";
  return (
    <section
      ref={cardRef}
      className={mergeClasses(styles.card, destructive && styles.destructive)}
      aria-labelledby={titleId}
    >
      <div className={styles.heading}>
        {destructive && <WarningRegular className={styles.warningIcon} aria-hidden />}
        <h2 id={titleId} className={styles.title}>
          {t(
            destructive
              ? "chats.folders.approval.destructiveTitle"
              : "chats.folders.approval.title",
          )}
        </h2>
      </div>
      <Body1 className={styles.plain}>{proposal.summary}</Body1>
      {folderLabel !== undefined && (
        <Caption1 className={styles.meta}>
          {t("chats.folders.approval.in", { folder: folderLabel })}
        </Caption1>
      )}
      <Details proposal={proposal} />
      {trash && <Body1>{t("chats.folders.approval.trashNote")}</Body1>}
      {proposal.credits != null && (
        <Caption1 className={styles.meta}>
          {t("chats.folders.approval.credits", {
            count: creditCount(proposal.credits),
            credits: formatCredits(proposal.credits, i18n.language),
          })}
        </Caption1>
      )}
      {error && (
        <MessageBar intent="error" role="alert">
          <MessageBarBody>{t("chats.folders.approval.decideFailed")}</MessageBarBody>
        </MessageBar>
      )}
      {decidable && (
        <div className={styles.actions}>
          <Button
            appearance="primary"
            className={destructive && !busy ? styles.dangerButton : undefined}
            icon={destructive ? <DeleteRegular /> : <CheckmarkRegular />}
            disabledFocusable={busy}
            onClick={onConfirm}
          >
            {proposal.action ||
              t(trash ? "chats.folders.approval.trash" : "chats.folders.approval.run")}
          </Button>
          <Button icon={<EditRegular />} disabledFocusable={busy} onClick={onChange}>
            {t("chats.folders.approval.change")}
          </Button>
          <Button icon={<DismissRegular />} disabledFocusable={busy} onClick={onDismiss}>
            {t("chats.folders.approval.dismiss")}
          </Button>
        </div>
      )}
    </section>
  );
}
