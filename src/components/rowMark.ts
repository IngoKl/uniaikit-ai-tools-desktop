import { type GriffelStyle, tokens } from "@fluentui/react-components";

/**
 * The mark of the open or picked row in a list: a bar at its start, like the
 * one on the rail's selected tab. A tinted background alone does not do: in
 * the light theme it is faint, and Windows' contrast themes drop it. They drop
 * the bar too, so there the row gets an outline.
 */
export const rowMark: GriffelStyle = {
  boxShadow: `inset ${tokens.strokeWidthThicker} 0 0 ${tokens.colorCompoundBrandStroke}`,
  "@media (forced-colors: active)": { outline: "2px solid Highlight", outlineOffset: "-2px" },
};
