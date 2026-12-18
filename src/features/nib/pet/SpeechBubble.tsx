/**
 * Nib's speech bubble on the desktop: a warm card above Nib with a short
 * text, a close button and, when it opens something, the text as a button.
 * The live region around it (`role="status"`) belongs to the caller, so it
 * exists before the first bubble does.
 */
import { Button, makeStyles, mergeClasses, tokens } from "@fluentui/react-components";
import { DismissRegular } from "@fluentui/react-icons";
import type { TFunction } from "i18next";
import type { NibPetBubble } from "@/platform/nibPet";

/** WCAG's enhanced target size, for the bubble's controls. */
const TARGET = "44px";

/** How Nib words a bubble from the core; `null` for a kind it does not know and no text. */
export function bubbleText(t: TFunction, bubble: NibPetBubble): string | null {
  switch (bubble.kind) {
    case "timer_done":
      return t("nibPet.bubble.timerDone");
    case "timer_running":
      return t("nibPet.bubble.timerRunning", { count: bubble.minutes ?? 0 });
    case "reminder":
      if (bubble.text === null) return t("nibPet.bubble.reminderUntitled");
      if (bubble.minutes === null || bubble.minutes <= 0) {
        return t("nibPet.bubble.reminderNow", { title: bubble.text });
      }
      return t("nibPet.bubble.reminder", { title: bubble.text, count: bubble.minutes });
    default:
      // An open set: a newer core may send kinds this window does not know.
      return bubble.text;
  }
}

const useStyles = makeStyles({
  bubble: {
    position: "relative",
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalXXS,
    maxWidth: "100%",
    paddingLeft: tokens.spacingHorizontalM,
    borderRadius: tokens.borderRadiusXLarge,
    border: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
    backgroundColor: tokens.colorNeutralBackground1,
    color: tokens.colorNeutralForeground1,
    boxShadow: tokens.shadow8,
    fontFamily: tokens.fontFamilyBase,
    fontSize: tokens.fontSizeBase300,
    lineHeight: tokens.lineHeightBase300,
    animationName: {
      from: { opacity: 0, transform: "translateY(6px) scale(0.96)" },
      to: { opacity: 1, transform: "none" },
    },
    animationDuration: tokens.durationNormal,
    animationTimingFunction: tokens.curveDecelerateMid,
    "@media (prefers-reduced-motion: reduce)": { animationName: "none" },
  },
  text: {
    flexGrow: 1,
    minWidth: 0,
    paddingTop: tokens.spacingVerticalS,
    paddingBottom: tokens.spacingVerticalS,
    overflowWrap: "anywhere",
  },
  action: {
    minHeight: TARGET,
    padding: `${tokens.spacingVerticalS} 0`,
    border: "none",
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: "transparent",
    color: tokens.colorBrandForegroundLink,
    font: "inherit",
    textAlign: "start",
    textDecorationLine: "underline",
    textDecorationThickness: "1px",
    textUnderlineOffset: "2px",
    cursor: "pointer",
    ":hover": { color: tokens.colorBrandForegroundLinkHover },
    ":focus-visible": {
      outline: `${tokens.strokeWidthThick} solid ${tokens.colorStrokeFocus2}`,
    },
  },
  close: {
    flexShrink: 0,
    minWidth: TARGET,
    minHeight: TARGET,
    alignSelf: "flex-start",
  },
  tail: {
    position: "absolute",
    bottom: "-6px",
    width: "10px",
    height: "10px",
    marginLeft: "-5px",
    transform: "rotate(45deg)",
    backgroundColor: tokens.colorNeutralBackground1,
    borderRight: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
    borderBottom: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
  },
});

export function SpeechBubble({
  text,
  closeLabel,
  tailOffset = 0,
  onAction,
  onDismiss,
}: {
  text: string;
  closeLabel: string;
  /** How far (px) Nib sits right of the middle; the tail points there. */
  tailOffset?: number;
  onAction?: (() => void) | undefined;
  onDismiss: () => void;
}) {
  const styles = useStyles();
  return (
    <div className={styles.bubble} data-testid="speech-bubble">
      {onAction === undefined ? (
        <span className={styles.text}>{text}</span>
      ) : (
        <button
          type="button"
          className={mergeClasses(styles.text, styles.action)}
          onClick={onAction}
        >
          {text}
        </button>
      )}
      <Button
        className={styles.close}
        appearance="subtle"
        shape="circular"
        icon={<DismissRegular />}
        aria-label={closeLabel}
        title={closeLabel}
        onClick={onDismiss}
      />
      <span
        className={styles.tail}
        style={{ left: `calc(50% + ${tailOffset}px)` }}
        aria-hidden="true"
      />
    </div>
  );
}
