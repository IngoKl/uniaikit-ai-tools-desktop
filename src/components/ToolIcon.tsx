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
});

/** A tool's or category's icon: an emoji, an image URL, or a generic fallback. */
export function ToolIcon({ icon, size = 32 }: { icon: Icon | null | undefined; size?: number }) {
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
  return <WrenchRegular fontSize={size} aria-hidden />;
}

/** The icon on a tinted disc, as the web app's tool tiles show it. */
export function ToolIconChip({
  icon,
  className,
}: {
  icon: Icon | null | undefined;
  className?: string;
}) {
  const styles = useStyles();
  return (
    <span className={mergeClasses(styles.chip, className)}>
      <ToolIcon icon={icon} size={30} />
    </span>
  );
}
