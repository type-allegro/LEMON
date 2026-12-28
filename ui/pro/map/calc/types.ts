// What the calculations of the Pro map take and answer (docs/desktop.md section 12.3). They know no
// screen: places are numbers in the level's own size, texts are names from the project, and every
// sentence is written by the component that draws them.
import type { ChangeFile } from "../../../../shared/changes.ts";
import type { FlowGraph } from "../../../../shared/flow.ts";
import type { Tool } from "../../../../shared/journal.ts";
import type { ClipKind } from "../../timeline/calc/events.ts";

export interface Point {
  x: number;
  y: number;
}

export interface Size {
  w: number;
  h: number;
}

export interface Rect extends Point, Size {}

/** Who works on a file now, or did last, and what waits (the switch Activity). */
export interface Work {
  /** `wait`: a request of theirs is open; `apply`: the one that asks to apply the work of a copy. */
  kind: ClipKind | "apply";
  /** The agents, in the order of their calls. */
  who: Tool[];
  /** Several agents, and each has a copy of the file of its own. */
  copies?: boolean;
  since: number;
  /** When it ended; null while it goes on. */
  until: number | null;
}

/** What changed in a file (the switch Changes). */
export interface Change {
  status: ChangeFile["status"];
  added: number;
  removed: number;
}

/** What the last checks say of a file (the switch Checks); `stale`: it changed after them. */
export interface CheckMark {
  state: "passed" | "failed" | "stale";
  at: number;
}

/** How a file stands to the selected one (the switch Reach). */
export interface ReachMark {
  /** `start`: the selected file itself; `none`: not touched, so it is dimmed. */
  how: "start" | "direct" | "indirect" | "none";
  /** The functions it uses of the selected file, the one most files use first. */
  names: string[];
}

/** Everything a file shows. A part whose switch is off is null. */
export interface FileMark {
  work: Work | null;
  /** The open request would change it: "if allowed". */
  next: boolean;
  change: Change | null;
  check: CheckMark | null;
  reach: ReachMark | null;
  /** At an earlier time (section 12.9): the file came only then. */
  later: number | null;
}

export type Marks = ReadonlyMap<string, FileMark>;

/** The numbers of the last run of the tests, as the status bar has them. */
export interface TestRun {
  passed: number;
  total: number;
  at: number;
  /** Whether the whole check passed: it can fail with something that is no test. */
  ok: boolean;
}

export interface MapInput {
  /** `flow.graph` at the level `file`: it has every source file, and the clusters of a large project. */
  graph: FlowGraph;
  /** The name of the project; its own files stand below it. */
  project: string;
  /** The paths of the files that are no source, where `flow.node` gave them. */
  others?: readonly string[];
  /** By path, from `marksOf`. */
  marks?: Marks;
  /** The path of the selected file. */
  selected?: string | null;
  /** The boxes whose row for the rest the person opened, and the clusters, by their `id`. */
  open?: ReadonlySet<string>;
  /** The clusters the person closed, by their `id`. */
  closed?: ReadonlySet<string>;
  run?: TestRun | null;
  /** An earlier time is shown. The graph tells of the tests as they are now, so only `run` counts. */
  isPast?: boolean;
  /** The size of the canvas. */
  room: Size;
  /** Where things stood before, so that they stay there (`Layout.kept`). Without it, all is new. */
  kept?: Kept | null;
}

/** The places of a layout that the next one keeps as far as the rules allow. */
export interface Kept {
  /** By `id` of a box or frame: its column, and its place from the top. */
  at: ReadonlyMap<string, { col: number; y: number }>;
  /** The left side of the first column. */
  left: number;
  /** The widths of the columns and of the channels right of them. */
  widths: readonly number[];
  channels: readonly number[];
}

export type Row = {
  /** From the top of the box. */
  y: number;
  h: number;
} & (
  | {
      kind: "file";
      path: string;
      /** The name as it fits; the whole one is the end of `path`. */
      label: string;
      mark: FileMark | null;
      selected: boolean;
      /** Not touched by the reach that is shown. */
      dim: boolean;
    }
  /** The files that are not listed; it opens them. */
  | { kind: "rest"; files: number; changed: number }
  | { kind: "tests"; numbers: TestNumbers }
);

/** The box of the tests: how many files, what they said, and the numbers of the last run. */
export interface TestNumbers {
  files: number;
  passed: number;
  failed: number;
  stale: number;
  notRun: number;
  run: TestRun | null;
}

/** What the files of a box or card say together: its heading, a closed cluster, the row for the rest. */
export interface Sum {
  files: number;
  changed: number;
  added: number;
  removed: number;
  working: number;
  waiting: number;
  next: number;
  passed: number;
  failed: number;
  stale: number;
}

export interface Box extends Rect {
  /** The folder with a `/` at its end, `/` for the project itself; `tests`; or the ID of a cluster. */
  id: string;
  kind: "folder" | "tests" | "cluster";
  /** The folder's path. */
  path: string;
  /** The heading; null for the files of the frame's own folder, whose name the frame says. */
  title: string | null;
  /** What the heading leaves out, for the pointer: the whole path. Null when it says all of it. */
  whole: string | null;
  col: number;
  rows: Row[];
  sum: Sum;
  /** Every file of it is dimmed: the box is, and its rows are not dimmed again. */
  dim: boolean;
  /** Every file of it comes later (section 12.9). */
  ghost: boolean;
}

export interface Frame extends Rect {
  id: string;
  path: string;
  title: string;
  /** As that of a box. */
  whole: string | null;
}

/**
 * A grey line, or a part of one that several share: every folder of `from` and every folder of `to`
 * use each other, in one way or the other, and their lines run here.
 */
export interface Wire {
  /** Right angles; the component rounds the corners. */
  points: Point[];
  /** Indexes into `boxes`. */
  from: readonly number[];
  to: readonly number[];
}

export interface Layout {
  bounds: Rect;
  frames: Frame[];
  boxes: Box[];
  /** In the order of the columns: `ways.wires` says where those of each begin. */
  wires: Wire[];
  /** The box of a file, as an index into `boxes`; also of a file that is not listed. */
  boxOf: ReadonlyMap<string, number>;
  /** Where white lines can go (`callLines`). */
  ways: Ways;
  kept: Kept;
}

/** The free ways of a layout. */
export interface Ways {
  /** The left side of each column and its width. */
  cols: { x: number; w: number }[];
  /** For each column the parts from top to bottom where a line may cross it. */
  gaps: [number, number][][];
  /** The grey lines that cross it, by their place from the top. */
  crossed: number[][];
  /** The first grey line that begins at each column or in the channel right of it; then their number. */
  wires: number[];
  /** The grey lines that run down in the channel right of each column. */
  lanes: { x: number; top: number; bottom: number }[][];
}

/** A name of the file `to` that the file `from` uses. */
export interface Use {
  from: string;
  to: string;
  name: string;
  /** It is a function, which is written with `()`. */
  call: boolean;
}

/** The white line to a file from all that use it. */
export interface CallLine {
  to: string;
  callers: Caller[];
  /** The point of the arrow, and whether it points right (1) or left (-1). */
  tip: Point & { dir: 1 | -1 };
  /**
   * The name on the line. Null where the callers use different names, or where it would cover
   * something: then each caller's row says its own (`callers[].names`), as in the screen of Reach.
   */
  label: (Rect & { text: string }) | null;
}

export interface Caller {
  path: string;
  /** What it uses, functions with `()`. */
  names: string[];
  /** From the caller to the file, with right angles. */
  points: Point[];
}
