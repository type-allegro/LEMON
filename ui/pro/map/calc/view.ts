// What is on the canvas (docs/desktop.md section 12.3): the level by the zoom, zooming at a point,
// everything at once, and the part of a level that has to be drawn.
import type { CodeLayout, CodeLine, Sheet } from "./code.ts";
import type { Card, NamesLayout } from "./names.ts";
import type { Box, CallLine, Frame, Layout, Point, Rect, Row, Size, Wire } from "./types.ts";

export type Level = "names" | "files" | "code";

/**
 * The zoom at which a level has its own size, as on the approved screens: names at 40%, files at
 * 100%, code at 220%. Each level has places of its own, so 40% is the names at their full size.
 */
export const OWN: Readonly<Record<Level, number>> = { names: 0.4, files: 1, code: 2.2 };
/** The zoom changes the level here, a little later than there on the way back, so it never flickers. */
export const TURN = { files: 0.6, code: 1.6, margin: 0.05 } as const;
export const ZOOM = { least: 0.02, most: 4 } as const;

/** The part of a level on the canvas: a place `p` of it is drawn at `x + p.x * scaleOf(view)`. */
export interface View {
  level: Level;
  zoom: number;
  x: number;
  y: number;
}

export const scaleOf = ({ level, zoom }: Pick<View, "level" | "zoom">): number => zoom / OWN[level];

/** The level a zoom is drawn at, when `now` is on the canvas; null for the first time. */
export function levelAt(zoom: number, now: Level | null): Level {
  const m = now === null ? 0 : TURN.margin;
  const files = TURN.files * (now === "names" ? 1 + m : 1 - m);
  const code = TURN.code * (now === "code" ? 1 - m : 1 + m);
  return zoom < files ? "names" : zoom > code ? "code" : "files";
}

const clamp = (zoom: number) => Math.min(ZOOM.most, Math.max(ZOOM.least, zoom));

/** Zooms so that the place under `at`, a point of the canvas, stays there. The level stays too. */
export function zoomAt(view: View, at: Point, zoom: number): View {
  const next = { ...view, zoom: clamp(zoom) };
  const by = scaleOf(next) / scaleOf(view);
  return { ...next, x: at.x - (at.x - view.x) * by, y: at.y - (at.y - view.y) * by };
}

export const moveBy = (view: View, x: number, y: number): View => ({
  ...view,
  x: view.x + x,
  y: view.y + y,
});

/** The place of a level under a point of the canvas. */
export const placeAt = (view: View, at: Point): Point => {
  const scale = scaleOf(view);
  return { x: (at.x - view.x) / scale, y: (at.y - view.y) / scale };
};

/** So much of the free border at the right and below gives way before the map is drawn smaller. */
const BORDER = 16;

/** Everything of a level on the canvas, at its own size at most, from the top left as on the screens. */
export function fit(level: Level, bounds: Rect, room: Size): View {
  const by = (all: number, used: number) => (all >= used - BORDER ? 1 : all / used);
  const scale = Math.min(by(room.w, bounds.w), by(room.h, bounds.h));
  const zoom = clamp(scale * OWN[level]);
  const at = zoom / OWN[level];
  const free = (all: number, used: number) => (at < 1 ? Math.max(0, (all - used * at) / 2) : 0);
  return {
    level,
    zoom,
    x: free(room.w, bounds.w) - bounds.x * at,
    y: free(room.h, bounds.h) - bounds.y * at,
  };
}

/** So far from the edge of the canvas stands what is brought onto it. */
const EDGE = 24;

/** Where the map has to stand to show `rect`: moved as little as possible, or its middle in view. */
export function show(view: View, rect: Rect, room: Size, margin = EDGE): View {
  const scale = scaleOf(view);
  const along = (from: number, size: number, at: number, all: number) => {
    const low = at + from * scale;
    const high = low + size * scale;
    if (low >= margin && high <= all - margin) return at;
    // What is larger than the canvas begins at its edge, so that its name is seen.
    if (size * scale > all - 2 * margin) return margin - from * scale;
    const near = low > -all / 2 && high < all * 1.5;
    if (!near) return all / 2 - (from + size / 2) * scale;
    return low < margin ? margin - from * scale : all - margin - (from + size) * scale;
  };
  return {
    ...view,
    x: along(rect.x, rect.w, view.x, room.w),
    y: along(rect.y, rect.h, view.y, room.h),
  };
}

export interface Levels {
  names: NamesLayout;
  files: Layout;
  code: CodeLayout;
}

/** Where a file stands on a level: its row, card or sheet; null where it is not. */
export function rectOf<L extends Level>(level: L, of: Levels[L], path: string): Rect | null {
  if (level === "files") {
    const { boxOf, boxes } = of as Layout;
    const box = boxes[boxOf.get(path) ?? -1];
    if (!box) return null;
    const row = box.rows.find((r) => r.kind === "file" && r.path === path);
    return row ? { x: box.x, y: box.y + row.y, w: box.w, h: row.h } : box;
  }
  if (level === "names") {
    const { cardOf, cards } = of as NamesLayout;
    return cards[cardOf.get(path) ?? -1] ?? null;
  }
  const { sheetOf, sheets } = of as CodeLayout;
  return sheets.find((sheet) => sheet.path === path && sheetOf.has(path)) ?? null;
}

const gapTo = (at: Point, r: Rect) =>
  Math.hypot(Math.max(r.x - at.x, 0, at.x - r.x - r.w), Math.max(r.y - at.y, 0, at.y - r.y - r.h));

/** A file at a place of a level, or of the box, card or sheet nearest to it. */
export function fileAt<L extends Level>(level: L, of: Levels[L], at: Point): string | null {
  let best: string | null = null;
  let least = Infinity;
  const look = (rect: Rect, path: () => string | null) => {
    const gap = gapTo(at, rect);
    if (gap >= least) return;
    const found = path();
    if (found === null) return;
    least = gap;
    best = found;
  };
  if (level === "files")
    for (const box of (of as Layout).boxes)
      look(box, () => {
        const rows = box.rows.filter((r): r is Row & { kind: "file" } => r.kind === "file");
        const row = rows.find((r) => at.y < box.y + r.y + r.h) ?? rows[rows.length - 1];
        return row?.path ?? null;
      });
  else if (level === "names")
    for (const card of (of as NamesLayout).cards) look(card, () => card.files[0] ?? null);
  else for (const sheet of (of as CodeLayout).sheets) look(sheet, () => sheet.path);
  return best;
}

/**
 * The same zoom on another level. Its places are others, so the file under `at` is the one that
 * stays there; a level without that file shows everything.
 */
export function turnTo<A extends Level, B extends Level>(
  view: View & { level: A },
  from: Levels[A],
  level: B,
  to: Levels[B],
  at: Point,
  room: Size,
): View {
  const path = fileAt(view.level, from, placeAt(view, at));
  const rect = path === null ? null : rectOf(level, to, path);
  if (!rect) {
    const middle = { x: room.w / 2, y: room.h / 2 };
    return zoomAt(fit(level, to.bounds, room), middle, clampTo(level, view.zoom));
  }
  const scale = view.zoom / OWN[level];
  return {
    level,
    zoom: view.zoom,
    x: at.x - (rect.x + rect.w / 2) * scale,
    y: at.y - (rect.y + rect.h / 2) * scale,
  };
}

/** The nearest zoom at which `level` is the one that is drawn. */
const clampTo = (level: Level, zoom: number): number =>
  level === "names"
    ? Math.min(zoom, TURN.files)
    : level === "code"
      ? Math.max(zoom, TURN.code)
      : Math.min(TURN.code, Math.max(TURN.files, zoom));

/** The part of a level on the canvas and `margin` pixels of the canvas around it. */
export function partOf(view: View, room: Size, margin = 200): Rect {
  const scale = scaleOf(view);
  return {
    x: (-view.x - margin) / scale,
    y: (-view.y - margin) / scale,
    w: (room.w + 2 * margin) / scale,
    h: (room.h + 2 * margin) / scale,
  };
}

const meets = (a: Rect, b: Rect) =>
  a.x <= b.x + b.w && b.x <= a.x + a.w && a.y <= b.y + b.h && b.y <= a.y + a.h;

const lineMeets = (points: readonly Point[], part: Rect): boolean => {
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    if (
      Math.min(a.x, b.x) <= part.x + part.w &&
      Math.max(a.x, b.x) >= part.x &&
      Math.min(a.y, b.y) <= part.y + part.h &&
      Math.max(a.y, b.y) >= part.y
    )
      return true;
  }
  return false;
};

/** The grey lines in a part: only those of the columns it covers are looked at. */
function wiresIn({ wires, ways: { cols, wires: starts } }: Layout, part: Rect): Wire[] {
  const out: Wire[] = [];
  for (let c = 0; c < cols.length; c++) {
    if (cols[c]!.x > part.x + part.w) break;
    if ((cols[c + 1]?.x ?? Infinity) < part.x) continue;
    for (let i = starts[c]!; i < starts[c + 1]!; i++)
      if (lineMeets(wires[i]!.points, part)) out.push(wires[i]!);
  }
  return out;
}

export interface VisibleFiles {
  frames: Frame[];
  /** Each box with those of its rows that are in the part. */
  boxes: { box: Box; rows: Row[] }[];
  wires: Wire[];
  calls: CallLine[];
}

export function visibleFiles(
  layout: Layout,
  part: Rect,
  calls: readonly CallLine[] = [],
): VisibleFiles {
  return {
    frames: layout.frames.filter((frame) => meets(frame, part)),
    boxes: layout.boxes
      .filter((box) => meets(box, part))
      .map((box) => ({
        box,
        rows:
          box.y >= part.y && box.y + box.h <= part.y + part.h
            ? box.rows
            : box.rows.filter(
                (row) => box.y + row.y + row.h >= part.y && box.y + row.y <= part.y + part.h,
              ),
      })),
    wires: wiresIn(layout, part),
    calls: calls.filter((call) => call.callers.some(({ points }) => lineMeets(points, part))),
  };
}

export const visibleNames = (
  layout: NamesLayout,
  part: Rect,
): { frames: Frame[]; cards: Card[] } => ({
  frames: layout.frames.filter((frame) => meets(frame, part)),
  cards: layout.cards.filter((card) => meets(card, part)),
});

export const visibleCode = (
  layout: CodeLayout,
  part: Rect,
): { sheets: Sheet[]; lines: CodeLine[] } => ({
  sheets: layout.sheets.filter((sheet) => meets(sheet, part)),
  lines: layout.lines.filter(({ points }) => lineMeets(points, part)),
});

// ---- moving about ---------------------------------------------------------------------------

const onCanvas = ({ x, y, w, h }: Rect, view: View): Rect => {
  const scale = scaleOf(view);
  return { x: view.x + x * scale, y: view.y + y * scale, w: w * scale, h: h * scale };
};

/** Whether all of `rect`, a place of the level, is on the canvas. */
export function isSeen(view: View, rect: Rect, room: Size): boolean {
  const { x, y, w, h } = onCanvas(rect, view);
  return x >= 0 && y >= 0 && x + w <= room.w && y + h <= room.h;
}

/** The view with the middle of `rect` in the middle of the canvas. */
export function centre(view: View, rect: Rect, room: Size): View {
  const { x, y, w, h } = onCanvas(rect, view);
  return moveBy(view, room.w / 2 - x - w / 2, room.h / 2 - y - h / 2);
}

/**
 * The view with `rect` in the middle, except in a direction in which everything fits: there the
 * level stands as it does in `fit`, so that nothing is cut off for no reason.
 */
export function around(view: View, rect: Rect, bounds: Rect, room: Size): View {
  const scale = scaleOf(view);
  const to = centre(view, rect, room);
  const fits = (all: number, used: number) => all >= (used - BORDER) * scale;
  return {
    ...to,
    x: fits(room.w, bounds.w) ? 0 - bounds.x * scale : to.x,
    y: fits(room.h, bounds.h) ? 0 - bounds.y * scale : to.y,
  };
}

/**
 * Sheets that do not all fit begin at the upper edge of the canvas (section 12.3): the first ones, or
 * the marked one when it would not be seen that way.
 */
export function fromTop(view: View, rect: Rect | null, bounds: Rect, room: Size): View {
  const scale = scaleOf(view);
  const start = { ...view, x: 0 - bounds.x * scale, y: 0 - bounds.y * scale };
  if (rect === null) return start;
  const seen = onCanvas(rect, start);
  const isIn = seen.y + Math.min(seen.h, room.h / 2) <= room.h;
  const last = Math.min(0, room.h - (bounds.y + bounds.h) * scale);
  return {
    ...start,
    x: show(start, rect, room).x,
    y: isIn ? start.y : Math.max(EDGE - rect.y * scale, last),
  };
}

/** The boxes, cards or sheets of a level by their names. */
function blocksOf<L extends Level>(level: L, of: Levels[L]): Map<string, Rect> {
  if (level === "code")
    return new Map((of as CodeLayout).sheets.map((sheet) => [sheet.path, sheet]));
  const blocks = level === "files" ? (of as Layout).boxes : (of as NamesLayout).cards;
  return new Map(blocks.map((block): [string, Rect] => [block.id, block]));
}

/**
 * How far a new layout has moved what is on the canvas: as far as most of its boxes, so that a box
 * that became longer moves those below it and not the rest of what the person looks at.
 */
export function shiftOf<L extends Level>(
  level: L,
  was: Levels[L],
  is: Levels[L],
  part: Rect,
): Point {
  const now = blocksOf(level, is);
  const shifts = new Map<string, { by: Point; count: number }>();
  for (const [id, from] of blocksOf(level, was)) {
    const to = now.get(id);
    if (!to || !meets(from, part)) continue;
    const by = { x: to.x - from.x, y: to.y - from.y };
    const key = `${by.x} ${by.y}`;
    shifts.set(key, { by, count: (shifts.get(key)?.count ?? 0) + 1 });
  }
  let most = { by: { x: 0, y: 0 }, count: shifts.get("0 0")?.count ?? 0 };
  for (const one of shifts.values()) if (one.count > most.count) most = one;
  return most.by;
}

/**
 * However far it is dragged, the middle of the canvas stays on the map; a map that is smaller than
 * the canvas can stand anywhere on it.
 */
export function held(view: View, bounds: Rect, room: Size): View {
  const { x, y, w, h } = onCanvas(bounds, view);
  const into = (at: number, size: number, all: number) => {
    const least = Math.min(0, all / 2 - size);
    const most = Math.max(all - size, all / 2);
    return Math.max(least, Math.min(most, at)) - at;
  };
  const [dx, dy] = [into(x, w, room.w), into(y, h, room.h)];
  return dx === 0 && dy === 0 ? view : moveBy(view, dx, dy);
}

/** Where `+` and `−` stop. The size each level has of its own is among them. */
const STOPS = [
  ...[0.02, 0.05, 0.1, 0.15, 0.2, 0.3, 0.4, 0.5, 0.65],
  ...[0.8, 1, 1.25, 1.5, 1.8, 2.2, 2.7, 3.3, 4],
];

export function nextZoom(zoom: number, step: 1 | -1): number {
  // A zoom that is written as the same number is the same stop.
  const beyond = (stop: number) => step * (stop - zoom) > 0.005;
  const next = step === 1 ? STOPS.find(beyond) : STOPS.findLast(beyond);
  return next ?? (step === 1 ? ZOOM.most : ZOOM.least);
}

/**
 * A view as it is kept while another part is on screen. Near the turn from one level to the next the
 * zoom alone does not say which of the two was drawn, so it is moved past the turn.
 */
export function atRest(view: View, room: Size): View {
  if (levelAt(view.zoom, null) === view.level) return view;
  return zoomAt(view, { x: room.w / 2, y: room.h / 2 }, clearOf(view));
}
const clearOf = ({ level, zoom }: View): number => {
  if (level === "names") return TURN.files - 0.01;
  if (level === "code") return TURN.code + 0.01;
  return zoom < 1 ? TURN.files : TURN.code;
};

/** What is drawn around the canvas, as a part of its size. */
const AROUND = 0.4;

/**
 * The part of the level that is drawn. It is larger than the canvas and stays the same one while the
 * canvas moves in it, so that moving the map draws nothing (section 17).
 */
export function drawnPart(view: View, room: Size, last: Rect | null): Rect {
  const margin = AROUND * Math.max(room.w, room.h);
  const seen = partOf(view, room, 0);
  if (last) {
    const isIn =
      seen.x >= last.x &&
      seen.y >= last.y &&
      seen.x + seen.w <= last.x + last.w &&
      seen.y + seen.h <= last.y + last.h;
    const needed = partOf(view, room, margin);
    if (isIn && last.w * last.h <= 2.5 * needed.w * needed.h) return last;
  }
  return partOf(view, room, margin);
}
