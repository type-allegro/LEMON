// Where everything of the day stands (SPEC.md 8.13), in px from the top left corner of the view. The
// numbers are those of the reference (docs/design/canvas-timeline/demo/js/pro-views.js, `Day`), which
// counts from the top of the window, 44 px above the view. Pure.
import { scale, tick, type Scale } from "../scale.ts";
import type { Day, DayProject, DayRow } from "./today.ts";

const TITLE_BAR = 44;
/** Between two rows of a project. */
const ROW_GAP = 5;
/** Below this width the names of the projects have less room. */
const TIGHT = 1180;
/** Right of now there has to be more than this, or what waits stands below the name of its project. */
const ROOM = 150;
/** Labels of hours stand this far apart from each other and from now. */
const APART = 72;
const FROM_NOW = 54;

/** Where a wide window and a narrow one put things. */
const WIDE = { right: 24, ruler: 68, first: 110, head: 0, gap: 44, edge: 12 } as const;
const NARROW = { right: 16, ruler: 16, first: 60, head: 30, gap: 34, edge: 6 } as const;

/** Where what waits in a project stands: right of now, below its name, or at the end of its name. */
export type WaitPlace = "right" | "below" | "end";

export interface ClipPlace {
  left: number;
  width: number;
}

export interface RowPlace {
  top: number;
  /** In the order of `DayRow.clips`. */
  clips: ClipPlace[];
  /** The end in yellow. */
  wait: ClipPlace | null;
}

export interface BandPlace {
  /** The frame of the project, which is what is pressed. */
  top: number;
  left: number;
  width: number;
  height: number;
  /** Where its first row begins. */
  y: number;
  rows: RowPlace[];
}

export interface Layout {
  scale: Scale;
  now: number;
  /** The height of a row. */
  row: number;
  waits: WaitPlace;
  ruler: number;
  hours: { at: number; x: number; isNamed: boolean }[];
  /** The lines of the hours and of now. */
  lines: { top: number; height: number };
  bands: BandPlace[];
  /** Where the last project ends. */
  end: number;
}

/** The height of the names, and with what waits: its words, and the button that opens it. */
const NAMES = 48;
const ASKED = { right: { words: 48, button: 77 }, below: { words: 76, button: 109 } } as const;

/** What a project needs also when it has few rows. */
function least({ requests }: DayProject, waits: WaitPlace, isHere: boolean): number {
  if (waits === "end") return 0;
  return requests.length === 0 ? NAMES : ASKED[waits][isHere ? "words" : "button"];
}

function rowOf({ clips, waits }: DayRow, top: number, { at }: Scale, now: number): RowPlace {
  // The yellow end reaches the line of now however short it is.
  const left = waits === null ? 0 : Math.min(at(waits), now - 6);
  const wait = waits === null ? null : { left, width: Math.max(6, now - 2 - left) };
  return {
    top,
    wait,
    clips: clips.map(({ from, to }) => {
      const end = Math.min(at(to), wait ? wait.left : Infinity) - 2;
      return { left: at(from), width: Math.max(3, end - at(from)) };
    }),
  };
}

export interface Room {
  /** Of the place in which the projects stand. */
  width: number;
  height: number;
  isNarrow: boolean;
  /** The project on screen. */
  here: string | null;
}

export function layoutOf(day: Day, { width, height, isNarrow, here }: Room): Layout {
  const place = isNarrow ? NARROW : WIDE;
  const x = isNarrow ? 16 : width < TIGHT ? 170 : 250;
  const line = scale(x, Math.max(1, width - x - place.right), day.from, day.to);
  const now = line.at(day.now);
  const waits = isNarrow ? "end" : width - place.right - now > ROOM ? "right" : "below";

  const rows = day.projects.reduce((sum, one) => sum + one.rows.length, 0);
  const projects = day.projects.length;
  // The rows share the height that is left, between the least and the most a row can have.
  const free = height + TITLE_BAR - 186 - projects * WIDE.gap - (rows - projects) * ROW_GAP;
  const row = isNarrow ? 36 : Math.min(42, Math.max(30, Math.floor(free / Math.max(1, rows))));

  let y: number = place.first;
  const bands = day.projects.map((one): BandPlace => {
    y += place.head;
    const top = y;
    const own = one.rows.length * (row + ROW_GAP) - ROW_GAP;
    const tall = Math.max(own, least(one, waits, one.project.id === here));
    y += tall + place.gap;
    return {
      ...{ top: top - 14 - place.head, left: place.edge, width: width - 2 * place.edge, y: top },
      height: tall + 28 + place.head,
      rows: one.rows.map((each, i) => rowOf(each, top + i * (row + ROW_GAP), line, now)),
    };
  });

  const step = Math.max(60, tick(line.perMinute, APART)) * 60_000;
  const hours: Layout["hours"] = [];
  for (let at = day.from; at <= day.to; at += step) {
    const left = line.at(at);
    // A label at the right edge would be cut.
    const isNamed = Math.abs(left - now) > FROM_NOW && left + 20 <= width;
    hours.push({ at, x: left, isNamed });
  }
  const top = place.ruler + 24;
  return {
    ...{ scale: line, now, row, waits, ruler: place.ruler, hours, bands },
    lines: { top, height: Math.max(0, y - 30 - top) },
    end: y,
  };
}
