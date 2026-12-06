import { makeStyles, mergeClasses, tokens } from "@fluentui/react-components";
import { WrenchRegular } from "@fluentui/react-icons";
import { useState } from "react";
import type { Icon } from "@/api/types";

const useStyles = makeStyles({
  emoji: {
    fontFamily: '"Segoe UI Emoji", "Segoe UI Symbol", sans-serif',
    lineHeight: 1,
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
  },
  image: { objectFit: "contain" },
  chip: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    width: "56px",
    height: "56px",
    borderRadius: tokens.borderRadiusCircular,
    backgroundColor: tokens.colorBrandBackground2,
    color: tokens.colorBrandForeground2,
  },
  small: { width: "40px", height: "40px" },
});

type FallbackIcon = typeof WrenchRegular;

/** A tool's, chatbot's or category's icon: an emoji, an image URL, or a generic fallback. */
export function ToolIcon({
  icon,
  size = 32,
  fallback: Fallback = WrenchRegular,
}: {
  icon: Icon | null | undefined;
  size?: number;
  fallback?: FallbackIcon;
}) {
  const styles = useStyles();
  const [imageFailed, setImageFailed] = useState(false);

  if (icon?.kind === "emoji" && icon.value !== "") {
    return (
      <span
        className={styles.emoji}
        style={{ fontSize: size * 0.8, width: size, height: size }}
        aria-hidden
      >
        {icon.value}
      </span>
    );
  }
  if (icon?.kind === "image" && !imageFailed) {
    return (
      <img
        className={styles.image}
        src={icon.value}
        width={size}
        height={size}
        alt=""
        onError={() => setImageFailed(true)}
      />
    );
  }
  return <Fallback fontSize={size} aria-hidden />;
}

/** The icon on a tinted disc, as the web app's tool tiles show it. */
export function ToolIconChip({
  icon,
  className,
  fallback,
  small = false,
}: {
  icon: Icon | null | undefined;
  className?: string;
  fallback?: FallbackIcon;
  /** 40 px instead of 56 px, for lists. */
  small?: boolean;
}) {
  const styles = useStyles();
  return (
    <span className={mergeClasses(styles.chip, small && styles.small, className)}>
      <ToolIcon icon={icon} size={small ? 22 : 30} {...(fallback ? { fallback } : {})} />
    </span>
  );
}
