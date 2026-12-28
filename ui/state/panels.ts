// The panels of Pro (docs/desktop.md section 12.1) and the sizes of the approved screens. The size
// a person gave them is in the settings under the same name (ui/state/view.ts).
import { useNarrow } from "./narrow.ts";
import { useView } from "./view.ts";

export const PANELS = {
  files: { first: 236, least: 160, most: 480 },
  side: { first: 328, least: 260, most: 640 },
  timeline: { first: 218, least: 96, most: 480 },
} as const;

export type PanelName = keyof typeof PANELS;

/** Of the three only the timeline is a panel in the narrow window. */
const NARROW_TIMELINE = 213;

/** The size of a panel before the person gives it one. */
export function useFirstSize(name: PanelName): number {
  const narrow = useNarrow();
  return narrow && name === "timeline" ? NARROW_TIMELINE : PANELS[name].first;
}

/** The size of a panel now, false when it is closed. */
export function usePanel(name: PanelName): number | false {
  const first = useFirstSize(name);
  return useView((view) => view.panels[name] ?? first);
}
