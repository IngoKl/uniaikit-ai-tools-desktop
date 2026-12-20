/**
 * A card surface as on the web app: card background under a fine paper grain,
 * hairline warm border, 12 px corners and a soft two-layer resting shadow.
 * Border is structure, shadow is elevation; neither at full strength.
 */
import { makeStyles, mergeClasses, tokens } from "@fluentui/react-components";
import type { HTMLAttributes, ReactNode } from "react";
import { SURFACE_GRAIN } from "@/app/atmosphere";

export const useSurfaceStyles = makeStyles({
  surface: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalL,
    padding: tokens.spacingHorizontalXXL,
    backgroundColor: tokens.colorNeutralBackground1,
    backgroundImage: SURFACE_GRAIN,
    border: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusXLarge,
    boxShadow: tokens.shadow4,
  },
  compact: { padding: tokens.spacingHorizontalL, gap: tokens.spacingVerticalM },
});

type SurfaceProps = HTMLAttributes<HTMLElement> & {
  as?: "section" | "div" | "article";
  compact?: boolean;
  children: ReactNode;
};

export function Surface({
  as: Tag = "section",
  compact = false,
  className,
  ...rest
}: SurfaceProps) {
  const styles = useSurfaceStyles();
  return (
    <Tag className={mergeClasses(styles.surface, compact && styles.compact, className)} {...rest} />
  );
}
