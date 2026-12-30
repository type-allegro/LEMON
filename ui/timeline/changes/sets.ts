// The sets of the day as the tab of the changes draws them (docs/design/canvas-timeline/SPEC.md 8.9):
// each with its files as rows of its own, one bar over them, and its name beside the bar.
import type { AppEvent, ChangeSet } from "../../../shared/app.ts";
import { keyOf } from "../../pro/changes/calc.ts";
import { OWN, taskOf } from "../../pro/timeline/calc/index.ts";
import type { Who } from "../../kit/AgentMark.tsx";
import { keyOf as keyAt } from "../../state/far.ts";
import type { Axis } from "./axis.ts";
import type { FolderThere } from "./folder.ts";

/**
 * A set with the folder it is in: `far` is not there for this computer. `until`: up to when its files
 * were asked for, null for now (docs/canvas-timeline.md section 15.3).
 */
export interface DaySet extends ChangeSet {
  far?: FolderThere & { until: number | null };
}

/** The name of a set on screen: two computers can have one of the same step. */
export const nameOf = (set: DaySet): string =>
  set.far ? `${keyOf(set)} ${set.far.key}` : keyOf(set);

/**
 * What the timeline calls the task of a set (`Chosen.change`). A conversation and an instruction there
 * have the key of their computer. A step is one of the plan on screen, wherever it was worked on.
 */
export function taskKeyOf({ task, far }: Pick<DaySet, "task" | "far">): string {
  const { kind, id } = taskOf(task);
  return far && (kind === "call" || kind === "prompt") ? `${kind}:${keyAt(far.place, id)}` : task;
}

/** Who made it, for its colours and marks: the person has no agent. */
export const whoOf = ({ agents }: Pick<ChangeSet, "agents">): readonly Who[] =>
  agents.length > 0 ? agents : ["me"];

export const isOwn = ({ task }: Pick<ChangeSet, "task">): boolean => task === OWN;

export const baseOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

/** The oldest change first, as the day went. The host gives the last one first. */
export const inOrder = <T extends ChangeSet>(sets: readonly T[]): T[] =>
  sets.toReversed().sort((a, b) => a.at - b.at);

/**
 * The set on screen: the one that was chosen, else the newest. `key` says which one of two sets of
 * the same task is meant (`nameOf`): the edits in the folder, or the result of its Run
 * (`ChangeSet.task`), here or on a paired computer. The way from a conversation knows the Run alone:
 * `task` is `run:<id>` then.
 */
export function chosenOf<T extends DaySet>(
  sets: readonly T[],
  task: string | null,
  key: string | null,
): T | null {
  const result = sets.find(
    ({ run, far }) => run !== null && task === `run:${keyAt(far?.place ?? null, run)}`,
  );
  if (result) return result;
  const own = sets.filter((set) => taskKeyOf(set) === task);
  return own.find((set) => nameOf(set) === key) ?? own.at(-1) ?? sets.at(-1) ?? null;
}

// ---- the rows ----------------------------------------------------------------------------------

/** So many files of one set have a row. Of a larger set the last row says how many more there are. */
export const ROWS = 100;

export interface Row {
  /** Null for the row that says how many more there are. */
  path: string | null;
  more: number;
}

export interface Block {
  key: string;
  set: DaySet;
  /** Its first row among all rows. */
  first: number;
  rows: readonly Row[];
}

export function blocksOf(sets: readonly DaySet[]): Block[] {
  let first = 0;
  return sets.map((set) => {
    const { files } = set;
    const more = files.length > ROWS ? files.length - ROWS + 1 : 0;
    const shown = more > 0 ? files.slice(0, ROWS - 1) : files;
    const rows: Row[] = shown.map(({ path }) => ({ path, more: 0 }));
    // A set that nothing is left of can have no file at all, and its bar still needs a place.
    if (more > 0 || rows.length === 0) rows.push({ path: null, more });
    const block = { key: nameOf(set), set, first, rows };
    first += rows.length;
    return block;
  });
}

/** The height of a row: the fewer there are, the more room each has. */
export const rowHeight = (rows: number): number =>
  Math.min(36, Math.max(21, Math.floor(300 / Math.max(1, rows))));

// ---- the name beside a bar ---------------------------------------------------------------------

export interface Label {
  side: "left" | "right";
  /** The edge that stands at the bar. */
  x: number;
  most: number;
}

/** Between the middle of a bar and its name, on each side. */
const BESIDE = { right: 16, left: 14 } as const;

/**
 * Where the name of a bar at `x` stands. It is at the right, unless it would touch the band of a pause
 * or the right edge and has room at the left.
 */
export function labelOf(
  x: number,
  wide: number,
  { stretches, pauses }: Pick<Axis, "stretches" | "pauses">,
  window: number,
): Label {
  const at = Math.max(
    0,
    stretches.findLastIndex((stretch) => x >= stretch.x),
  );
  const pause = pauses[at];
  const right = pause ? pause.x - 4 : window - 20;
  const left = stretches[at]?.x ?? 0;
  const isLeft = x + BESIDE.right + wide > right && x - BESIDE.right - wide > left;
  return isLeft
    ? { side: "left", x: x - BESIDE.left, most: x - BESIDE.left - left }
    : { side: "right", x: x + BESIDE.right, most: window - 20 - x - BESIDE.right };
}

// ---- an earlier moment -------------------------------------------------------------------------

/**
 * What to ask for at an earlier moment: up to its last change (docs/desktop.md 12.7). Null when
 * nothing was changed on that day by then. `isChange` says which events change files.
 */
export function lastChange(
  events: readonly AppEvent[],
  isChange: (event: AppEvent) => boolean,
  since: number,
  at: number,
): number | null {
  const last = events.findLast((event) => event.at <= at && isChange(event));
  return last && last.at >= since ? last.at : null;
}
