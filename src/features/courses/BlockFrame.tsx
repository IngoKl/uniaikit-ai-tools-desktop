/**
 * What every block of a step shares: a labeled section, the lines the
 * platform must show where the model reads (`CourseBlock.notice`, EU AI Act
 * Art. 50), the mark a refused „Weiter“ left on it and the way out to the
 * browser for what the app does not show.
 */
import {
  Body1,
  Button,
  Caption1,
  MessageBar,
  MessageBarBody,
  MessageBarTitle,
  makeStyles,
  tokens,
} from "@fluentui/react-components";
import { OpenRegular } from "@fluentui/react-icons";
import { type ReactNode, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import type { CourseBlock } from "@/api/types";
import { useServices } from "@/app/services";
import { ErrorState } from "@/components/ErrorState";
import { visuallyHidden } from "@/components/visuallyHidden";

/** Blocks that only show something: their label names the section for a screen reader, not the eye. */
const CONTENT_KINDS = new Set(["text", "callout", "image", "video"]);

/** Why a block holds the step back, as `409 course_step_pending` names it. */
export type BlockMark = "pending" | "failed" | "waiting" | null;

const useStyles = makeStyles({
  frame: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalM, minWidth: 0 },
  mark: { color: tokens.colorPaletteMarigoldForeground1, fontWeight: tokens.fontWeightSemibold },
  notice: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalXXS },
  muted: { color: tokens.colorNeutralForeground3 },
  hidden: visuallyHidden,
});

export interface BlockProps<B extends CourseBlock = CourseBlock> {
  /** The block, narrowed to its kind's schema where the view is for one kind. */
  block: B;
  courseId: string;
  stepId: string;
  /** The step's page on the web, for what the app does not show. */
  webUrl: string;
  mark: BlockMark;
  /** A finished course read again: answers and picks show as stored and stay locked. */
  reviewing: boolean;
}

export function BlockFrame({
  block,
  mark,
  children,
}: {
  block: CourseBlock;
  mark: BlockMark;
  children: ReactNode;
}) {
  const styles = useStyles();
  const { t } = useTranslation();
  const labelId = useId();
  const lines = (block.notice ?? []).filter((line) => line.trim() !== "");
  return (
    <section
      className={styles.frame}
      aria-labelledby={block.label !== "" ? labelId : undefined}
      data-kind={block.kind}
    >
      {block.label !== "" && (
        <Caption1
          id={labelId}
          className={CONTENT_KINDS.has(block.kind) ? styles.hidden : styles.muted}
        >
          {block.label}
        </Caption1>
      )}
      {lines.length > 0 && (
        <MessageBar intent="info" layout="multiline">
          <MessageBarBody className={styles.notice}>
            <MessageBarTitle>{t("courses.notice")}</MessageBarTitle>
            {lines.map((line) => (
              <span key={line}>{line}</span>
            ))}
          </MessageBarBody>
        </MessageBar>
      )}
      {children}
      {mark !== null && <Caption1 className={styles.mark}>{t(`courses.mark.${mark}`)}</Caption1>}
    </section>
  );
}

/** A button that opens a platform page in the browser, with its own failure. */
export function OpenInBrowser({ url, label }: { url: string; label: string }) {
  const { bridge } = useServices();
  const [error, setError] = useState<unknown>(null);
  return (
    <>
      <Button
        appearance="secondary"
        icon={<OpenRegular />}
        onClick={() => {
          setError(null);
          bridge.openExternal(url).catch(setError);
        }}
      >
        {label}
      </Button>
      {error !== null && <ErrorState error={error} />}
    </>
  );
}

/** A block the app does not show: an interview, a role-play, an embed, a kind it has not met. */
export function BrowserBlock({ block, webUrl, mark }: BlockProps) {
  const { t } = useTranslation();
  const styles = useStyles();
  return (
    <BlockFrame block={block} mark={mark}>
      <Body1 className={styles.muted}>{t("courses.inBrowser")}</Body1>
      <span>
        <OpenInBrowser url={webUrl} label={t("courses.openBrowser")} />
      </span>
    </BlockFrame>
  );
}
