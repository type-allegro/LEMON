// What the person chose in the timeline of Pro (docs/canvas-timeline.md). It stands apart from the
// parts, so that the board, the workbench round it and the views speak of the same thing, and it
// survives a change of the mode. Another project begins with everything as it is at first.
import { create } from "zustand";
import { useView } from "../state/view.ts";
import { SPAN } from "./scale.ts";

/** The tabs in the title bar (section 2). */
export type Tab = "time" | "flow" | "changes" | "rules";

/**
 * A view that takes the place below the title bar until it is left (SPEC.md 8.4 to 8.13). `talk` is the
 * tab of the conversation in a narrow window, which has no right column.
 */
export type Page = "ask" | "two" | "step" | "drift" | "day" | "apply" | "talk";

/** What a row of the board is: the conversations of a feature, of an agent, or a file. */
export type Grouping = "feature" | "agent" | "file";

/** The tabs of the right column: my turn, the plan, the chosen step, a conversation. */
export type RightTab = "turn" | "plan" | "step" | "talk";

/** The tabs of the tree: the files by folder, the features with their files, the functions. */
export type TreeTab = "files" | "features" | "functions";

export interface Chosen {
  tab: Tab;
  page: Page | null;
  /** The earlier moment that is looked at, null for now. */
  at: number | null;
  /** The line of that moment runs towards now. */
  playing: boolean;
  /** The minutes that are seen. */
  span: number;
  /** The time at the left edge of what is seen; null while the board follows now. */
  from: number | null;
  group: Grouping;
  /** The step, the file and the request the views speak of. */
  step: string | null;
  file: string | null;
  request: string | null;
  /**
   * The set of changes that is open in the tab of the changes: `ChangeSet.task`, or `run:<id>` for the
   * result of a Run, whatever task the host places it at.
   */
  change: string | null;
  /** The decision whose mark below the board is open (`Decision.id`). */
  decision: string | null;
  right: RightTab;
  /** The conversation the person chose (`Call.id`), null for the one that is followed. */
  call: string | null;
  tree: TreeTab;
  /** Only the timeline, without the workbench round it (SPEC.md 8.3). */
  wide: boolean;
  /** The share of the height above the bar with the buttons; null as it is at first. */
  split: number | null;
}

const FIRST: Chosen = {
  tab: "time",
  page: null,
  at: null,
  playing: false,
  span: SPAN.first,
  from: null,
  group: "feature",
  step: null,
  file: null,
  request: null,
  change: null,
  decision: null,
  right: "turn",
  call: null,
  tree: "files",
  wide: false,
  split: null,
};

export interface Timeline extends Chosen {
  set(change: Partial<Chosen>): void;
}

export const useTimeline = create<Timeline>((set) => ({ ...FIRST, set: (change) => set(change) }));

useView.subscribe((now, before) => {
  if (now.project !== before.project) useTimeline.setState(FIRST);
});
