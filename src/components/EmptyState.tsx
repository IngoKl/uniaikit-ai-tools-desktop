/**
 * Nothing to show yet, as on the web app: a sketch, a short title in the
 * italic display serif, one sentence on what will appear and, optionally,
 * the one way to start. It sits on the view's card without a frame of its
 * own (a nested panel is never raised again). A status, not a heading: it
 * does not enter the page's heading outline.
 */
import { Body1, makeStyles, mergeClasses, tokens } from "@fluentui/react-components";
import type { ReactNode } from "react";
import { fonts } from "@/app/theme";
import { Sketch, type SketchName } from "./Sketch";

const useStyles = makeStyles({
  root: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: tokens.spacingVerticalM,
    textAlign: "center",
    paddingBlock: tokens.spacingVerticalXXXL,
    paddingInline: tokens.spacingHorizontalL,
  },
  sketch: { color: tokens.colorNeutralForeground3 },
  title: {
    margin: 0,
    fontFamily: fonts.display,
    fontStyle: "italic",
    fontWeight: 400,
    fontSize: "1.75rem",
    lineHeight: 1.2,
    letterSpacing: "-0.01em",
    color: tokens.colorNeutralForeground1,
    textWrap: "balance",
  },
  text: {
    maxWidth: "48ch",
    textAlign: "center",
    color: tokens.colorNeutralForeground3,
    textWrap: "pretty",
  },
});

export interface EmptyStateProps {
  sketch: SketchName;
  title: string;
  text?: string;
  /** The one way to start, usually a primary button. */
  action?: ReactNode;
  className?: string;
}

export function EmptyState({ sketch, title, text, action, className }: EmptyStateProps) {
  const styles = useStyles();
  return (
    <div role="status" className={mergeClasses(styles.root, className)}>
      <Sketch name={sketch} className={styles.sketch} />
      <p className={styles.title}>{title}</p>
      {text !== undefined && <Body1 className={styles.text}>{text}</Body1>}
      {action}
    </div>
  );
}
