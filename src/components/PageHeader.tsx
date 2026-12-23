/**
 * The top of a view: the page title in the platform's display serif, an
 * optional lead line, and actions on the right.
 */
import { Body1, makeStyles, mergeClasses, tokens } from "@fluentui/react-components";
import type { ReactNode } from "react";
import { fonts } from "@/app/theme";
import { viewTitle } from "@/app/viewFocus";

const useStyles = makeStyles({
  root: {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: tokens.spacingHorizontalL,
  },
  text: {
    flexGrow: 1,
    minWidth: 0,
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalXS,
  },
  title: {
    // Only as wide as its text, for the focus ring.
    alignSelf: "flex-start",
    margin: 0,
    fontFamily: fonts.display,
    fontWeight: 400,
    fontSize: "2.25rem",
    lineHeight: 1.15,
    letterSpacing: "-0.015em",
    color: tokens.colorNeutralForeground1,
  },
  lead: { color: tokens.colorNeutralForeground3 },
});

export function PageHeader({
  title,
  lead,
  icon,
  actions,
  className,
}: {
  title: string;
  lead?: ReactNode;
  icon?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  const styles = useStyles();
  return (
    <div className={mergeClasses(styles.root, className)}>
      {icon}
      <div className={styles.text}>
        <h1 ref={viewTitle} className={styles.title}>
          {title}
        </h1>
        {lead !== undefined && <Body1 className={styles.lead}>{lead}</Body1>}
      </div>
      {actions}
    </div>
  );
}
