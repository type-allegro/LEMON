// The way of the arrow keys on the map (docs/desktop.md sections 12.3 and 15.4): up and down in a box
// and to the next one, left and right along the lines, from a file to one it uses or that uses it.
import type { CodeLayout } from "./calc/code.ts";
import { squareAt, type NamesLayout } from "./calc/names.ts";
import { BOX, CARD, FRAME } from "./calc/sizes.ts";
import type { Layout, Rect } from "./calc/types.ts";
import type { Level, Levels } from "./calc/view.ts";

/** Something the keys can stand at: a file, or what opens or closes a part of the map. */
export interface Stop {
  /** The path of a file; `open <id>`, `close <id>` and `tests` for the others. */
  key: string;
  kind: "file" | "open" | "close" | "tests";
  rect: Rect;
}

/** A box, a card or a sheet with what is in it, from top to bottom. */
export interface Group {
  id: string;
  /** The folder, as its heading says it; null when it has none. */
  title: string | null;
  /** So many files are in it, also those that are not drawn. */
  files: number;
  rect: Rect;
  stops: Stop[];
}

export const openKey = (id: string) => `open ${id}`;
export const closeKey = (id: string) => `close ${id}`;

const file = (key: string, rect: Rect): Stop => ({ key, kind: "file", rect });

function ofFiles({ boxes }: Layout): Group[] {
  return boxes.map(({ id, title, path, x, y, w, h, rows, sum }) => ({
    id,
    title: title ?? path,
    files: sum.files,
    rect: { x, y, w, h },
    stops: rows.flatMap((row): Stop[] => {
      const rect = { x, y: y + row.y, w, h: row.h };
      if (row.kind === "file") return [file(row.path, rect)];
      if (row.kind === "tests") return [{ key: "tests", kind: "tests", rect }];
      return [{ key: openKey(id), kind: "open", rect }];
    }),
  }));
}

function ofNames({ cards }: NamesLayout): Group[] {
  return cards.map(({ id, title, path, x, y, w, h, files, lines, squares }) => {
    const lineOf = new Map(lines.map((line) => [line.path, line]));
    return {
      id,
      title: title ?? path,
      files: files.length,
      rect: { x, y, w, h },
      stops: files.map((one, i) => {
        const line = lineOf.get(one);
        if (line) return file(one, { x: x + 3, y: y + line.y - 1, w: w - 6, h: CARD.name + 1 });
        if (!squares) return file(one, { x, y, w, h });
        const at = squareAt(squares, i);
        return file(one, { x: x + at.x, y: y + at.y, w: CARD.square, h: CARD.square });
      }),
    };
  });
}

const ofCode = ({ sheets }: CodeLayout): Group[] =>
  sheets.map(({ path, x, y, w, h, rows }) => {
    // The rows above and below open the same sheet: the keys stop at one of them.
    const rest = rows.find(({ kind }) => kind === "above" || kind === "rest");
    return {
      id: path,
      title: null,
      files: 1,
      rect: { x, y, w, h },
      stops: [
        file(path, { x, y, w, h: rest ? BOX.head : h }),
        ...(rest
          ? [{ key: openKey(path), kind: "open" as const, rect: { x, y: y + rest.y, w, h: 19 } }]
          : []),
      ],
    };
  });

/** Everything of a level. `clusters`: the frames that can be closed. */
export function groupsOf<L extends Level>(
  level: L,
  layout: Levels[L],
  clusters: ReadonlySet<string>,
): Group[] {
  if (level === "code") return ofCode(layout as CodeLayout);
  const { frames } = layout as Layout | NamesLayout;
  const titles = frames
    .filter(({ id }) => clusters.has(id))
    .map(({ id, title, x, y, w }): Group => {
      const rect = { x, y, w, h: FRAME.top };
      return {
        id: closeKey(id),
        title,
        files: 0,
        rect,
        stops: [{ key: closeKey(id), kind: "close", rect }],
      };
    });
  const groups = level === "files" ? ofFiles(layout as Layout) : ofNames(layout as NamesLayout);
  return [...titles, ...groups.filter(({ stops }) => stops.length > 0)];
}

export type WalkKey = "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight" | "Home" | "End";
const KEYS: readonly string[] = [
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
] satisfies WalkKey[];
export const isWalk = (key: string): key is WalkKey => KEYS.includes(key);

const middle = ({ x, y, w, h }: Rect) => ({ x: x + w / 2, y: y + h / 2 });
const isBeside = (a: Rect, b: Rect, right: boolean) =>
  right ? b.x >= a.x + a.w / 2 && b.x > a.x : b.x + b.w <= a.x + a.w / 2 && b.x < a.x;

/** The one of `all` with the smallest number. */
function least<T>(all: readonly T[], far: (one: T) => number): T | null {
  let best: T | null = null;
  let low = Infinity;
  for (const one of all) {
    const at = far(one);
    if (at < low) [best, low] = [one, at];
  }
  return best;
}

/** Where a key leads from `from`, null when nothing is there. `linked`: who it uses and who uses it. */
export function walk(
  groups: readonly Group[],
  from: string,
  key: WalkKey,
  linked: ReadonlySet<string>,
): Stop | null {
  const group = groups.find(({ stops }) => stops.some((stop) => stop.key === from));
  if (!group) return groups[0]?.stops[0] ?? null;
  const { stops } = group;
  const at = stops.findIndex((stop) => stop.key === from);
  if (key === "Home") return stops[0]!;
  if (key === "End") return stops.at(-1)!;
  const here = middle(stops[at]!.rect);
  if (key === "ArrowUp" || key === "ArrowDown") {
    const down = key === "ArrowDown";
    const next = stops[at + (down ? 1 : -1)];
    if (next) return next;
    const [top, bottom] = [group.rect.y, group.rect.y + group.rect.h];
    const beyond = groups.filter(
      ({ rect }) =>
        rect.x < group.rect.x + group.rect.w &&
        group.rect.x < rect.x + rect.w &&
        (down ? rect.y >= bottom : rect.y + rect.h <= top),
    );
    const to = least(
      beyond,
      ({ rect }) =>
        (down ? rect.y - bottom : top - rect.y - rect.h) + Math.abs(rect.x - group.rect.x) / 10,
    );
    return (down ? to?.stops[0] : to?.stops.at(-1)) ?? null;
  }
  const beside = groups.filter(({ rect }) => isBeside(group.rect, rect, key === "ArrowRight"));
  const near = ({ rect }: Stop) => {
    const to = middle(rect);
    return Math.abs(to.y - here.y) + Math.abs(to.x - here.x);
  };
  const along = beside.flatMap((one) => one.stops.filter((stop) => linked.has(stop.key)));
  if (along.length > 0) return least(along, near);
  // No line leads there: what stands beside it, first at the same height.
  const next = least(beside, ({ rect }) => {
    const away = Math.max(rect.y - here.y, 0, here.y - rect.y - rect.h);
    return Math.abs(middle(rect).x - here.x) + 2 * away;
  });
  return next && least(next.stops, near);
}

/** A group with those of its stops that are read out, and where they stand among all. */
export interface Part {
  group: Group;
  at: number;
  from: number;
  stops: readonly Stop[];
}

/**
 * The part of a large map a screen reader gets: what stands around `active`, so that ten thousand
 * files are not ten thousand elements. A small one is there as a whole.
 */
export function around(groups: readonly Group[], active: string | null, most = 300): Part[] {
  const sizes = groups.map(({ stops }) => stops.length);
  const total = sizes.reduce((sum, size) => sum + size, 0);
  let place = 0;
  if (active !== null && total > most) {
    let before = 0;
    for (const { stops } of groups) {
      const at = stops.findIndex(({ key }) => key === active);
      if (at >= 0) place = before + at;
      before += stops.length;
    }
  }
  const first = Math.max(0, Math.min(total - most, place - Math.floor(most / 2)));
  const out: Part[] = [];
  let begin = 0;
  groups.forEach((group, at) => {
    const from = Math.max(0, first - begin);
    const stops = group.stops.slice(from, Math.max(0, first + most - begin));
    if (stops.length > 0) out.push({ group, at, from, stops });
    begin += group.stops.length;
  });
  return out;
}
