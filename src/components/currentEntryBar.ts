import { type GriffelStyle, tokens } from "@fluentui/react-components";
import { CONTRAST_QUERY } from "@/app/theme";

/**
 * Marks the open entry of a list under a Windows contrast theme, which paints
 * every background alike: a bar at its start, as in the navigation.
 */
export const currentEntryBar: GriffelStyle = {
  [`@media ${CONTRAST_QUERY}`]: { borderLeft: `${tokens.strokeWidthThickest} solid Highlight` },
};
