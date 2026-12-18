import type { GriffelStyle } from "@fluentui/react-components";

/** Hides an element visually but keeps it for screen readers (a legend, a label). */
export const visuallyHidden: GriffelStyle = {
  position: "absolute",
  width: "1px",
  height: "1px",
  overflow: "hidden",
  clip: "rect(0 0 0 0)",
  whiteSpace: "nowrap",
};
