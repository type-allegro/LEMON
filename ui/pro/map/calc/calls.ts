// White lines (docs/desktop.md section 12.3): the calls the open request or the running task
// touches, and the uses of a selected file. They run in the free ways of a layout and never move a
// box, so that a request that opens changes nothing on the map but its lines.
import { route, wayOf, type Bus, type Port, type Routes } from "./route.ts";
import { BOX, CHANNEL, CHAR, FRAME, LABEL, textWidth } from "./sizes.ts";
import type { CallLine, Caller, Layout, Point, Rect, Use, Ways } from "./types.ts";

export const cross = (a: Rect, b: Rect): boolean =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** Where the lines of a file end: the middle of its row, else of the row for the rest or the heading. */
export function endOf(layout: Layout, path: string): Port | null {
  const at = layout.boxOf.get(path);
  if (at === undefined) return null;
  const box = layout.boxes[at]!;
  const row =
    box.rows.find((r) => r.kind === "file" && r.path === path) ??
    box.rows.find((r) => r.kind === "rest");
  return { col: box.col, y: box.y + (row ? row.y + row.h / 2 : BOX.head / 2) };
}

const usedName = (use: Use): string => (use.call ? `${use.name}()` : use.name);

/** One line for each file that is used, from everybody that uses it. */
export function callLines(layout: Layout, uses: readonly Use[]): CallLine[] {
  const targets = new Map<string, Map<string, string[]>>();
  for (const use of uses) {
    if (use.from === use.to || !layout.boxOf.has(use.from) || !layout.boxOf.has(use.to)) continue;
    let callers = targets.get(use.to);
    if (!callers) targets.set(use.to, (callers = new Map()));
    const names = callers.get(use.from) ?? [];
    if (use.name !== "" && !names.includes(usedName(use))) names.push(usedName(use));
    callers.set(use.from, names);
  }
  const ports: Port[] = [];
  const links: [number, number][] = [];
  const wanted: {
    to: string;
    port: number;
    callers: { path: string; names: string[]; port: number }[];
  }[] = [];
  for (const [to, callers] of targets) {
    const end = endOf(layout, to)!;
    const one: (typeof wanted)[number] = { to, port: ports.push(end) - 1, callers: [] };
    for (const [path, names] of callers) {
      const start = endOf(layout, path)!;
      // Both are behind one row, or in one closed cluster: there is no way to show.
      if (start.col === end.col && start.y === end.y) continue;
      const port = ports.push(start) - 1;
      one.callers.push({ path, names, port });
      links.push([port, one.port]);
    }
    if (one.callers.length > 0) wanted.push(one);
  }
  const { ways } = layout;
  const routes = route(
    ports,
    links,
    ways.gaps,
    ways.crossed.map((ys) => [...ys]),
  );
  const x = lanesFor(routes, ways);
  const lines = wanted.map(({ to, port, callers }): CallLine => {
    const paths = callers.map(({ path, names, port: from }): Caller => {
      const points = pointsOf(routes, ports, ways, x, from, port);
      return { path, names, points };
    });
    const points = paths[0]!.points;
    const end = points[points.length - 1]!;
    const dir = end.x >= points[points.length - 2]!.x ? 1 : -1;
    return { to, callers: paths, tip: { ...end, dir }, label: null };
  });
  labels(layout, lines);
  return lines;
}

/**
 * The place of each white line in its channel: from the right, where the grey ones leave room, and
 * beside a grey line or another white one rather than on it.
 */
export function lanesFor(routes: Routes, ways: Ways): Map<Bus, number> {
  const out = new Map<Bus, number>();
  const taken: { x: number; top: number; bottom: number }[][] = ways.cols.map(() => []);
  for (const bus of [...routes.buses].sort((a, b) => b.lane - a.lane)) {
    if (bus.lane < 0) continue;
    const { x, w } = ways.cols[bus.channel]!;
    const left = x + w;
    const right = ways.cols[bus.channel + 1]?.x ?? left + CHANNEL.least;
    const near = (list: readonly { x: number; top: number; bottom: number }[], at: number) =>
      list.some((o) => Math.abs(o.x - at) < 4 && o.top < bus.bottom + 4 && bus.top < o.bottom + 4);
    let best = right - CHANNEL.first;
    let cost = Infinity;
    for (let at = right - 16; at >= left + 14; at -= 2) {
      const c =
        (near(taken[bus.channel]!, at) ? 1000 : 0) +
        (near(ways.lanes[bus.channel]!, at) ? 100 : 0) +
        (right - 16 - at) / 10;
      if (c < cost) {
        cost = c;
        best = at;
      }
    }
    taken[bus.channel]!.push({ x: best, top: bus.top, bottom: bus.bottom });
    out.set(bus, best);
  }
  return out;
}

/** The way from one port to another as points, from the side of a box to the side of the other. */
export function pointsOf(
  routes: Routes,
  ports: readonly Port[],
  ways: Ways,
  x: ReadonlyMap<Bus, number>,
  from: number,
  to: number,
): Point[] {
  const way = wayOf(routes, ports, from, to);
  const turned = ports[from]!.col > ports[to]!.col;
  const [start, end] = turned ? [to, from] : [from, to];
  const rightOf = (c: number) => ways.cols[c]!.x + ways.cols[c]!.w;
  const points: Point[] = [{ x: rightOf(ports[start]!.col), y: ports[start]!.y }];
  for (const { bus, from: a, to: b } of way) {
    const at = x.get(bus);
    if (at !== undefined && a !== b) points.push({ x: at, y: a }, { x: at, y: b });
  }
  const last = ports[end]!;
  const same = last.col === ports[start]!.col;
  points.push({ x: same ? rightOf(last.col) : ways.cols[last.col]!.x, y: last.y });
  return turned ? points.reverse() : points;
}

/**
 * Puts the name on a line where it covers no box, no name, no other white line and no other label;
 * and no grey line either where there is such a place.
 */
function labels(layout: Layout, lines: CallLine[]): void {
  const taken: Rect[] = lines.map(({ tip }) => ({ x: tip.x - 9, y: tip.y - 6, w: 18, h: 12 }));
  const segments = lines.map((line) => line.callers.flatMap(({ points }) => partsOf(points)));
  for (const line of lines)
    for (const { points } of line.callers)
      taken.push({ x: points[0]!.x - 4, y: points[0]!.y - 4, w: 8, h: 8 });
  const titles = layout.frames.map((f) => ({
    x: f.x + FRAME.titleLeft,
    y: f.y + 4,
    w: textWidth(f.title, CHAR.small),
    h: 18,
  }));
  lines.forEach((line, i) => {
    const text = line.callers[0]!.names[0];
    if (text === undefined) return;
    // A line from callers of different functions has no one name; their rows say what each uses.
    if (line.callers.some(({ names }) => names[0] !== text || names.length !== 1)) return;
    const w = Math.ceil(textWidth(text, CHAR.number)) + 2 * LABEL.pad;
    const others = [...titles, ...taken];
    segments.forEach((list, j) => {
      if (j !== i) others.push(...list);
    });
    const free = (rect: Rect) => {
      const wide = { x: rect.x - LABEL.clear, y: rect.y - LABEL.clear, w: w + 6, h: LABEL.h + 6 };
      if (rect.y < 0 || rect.x < 0) return false;
      return !layout.boxes.some((b) => cross(wide, b)) && !others.some((o) => cross(rect, o));
    };
    // Only the grey lines near this one can lie under its name.
    const xs = segments[i]!.flatMap((p) => [p.x, p.x + p.w]);
    const ys = segments[i]!.flatMap((p) => [p.y, p.y + p.h]);
    const near = { x: Math.min(...xs) - w, y: Math.min(...ys) - LABEL.h, w: 0, h: 0 };
    near.w = Math.max(...xs) + w - near.x;
    near.h = Math.max(...ys) + LABEL.h - near.y;
    const grey = layout.wires.flatMap(({ points }) =>
      partsOf(points).filter((p) => cross(p, near)),
    );
    const found =
      labelOn(segments[i]!, w, (rect) => free(rect) && !grey.some((g) => cross(rect, g))) ??
      labelOn(segments[i]!, w, free);
    if (!found) return;
    line.label = { ...found, text };
    taken.push(found);
  });
}

/** The parts of a line as thin rectangles. */
const partsOf = (points: readonly Point[]): Rect[] =>
  points.slice(1).map((b, i) => {
    const a = points[i]!;
    return {
      x: Math.min(a.x, b.x) - 0.5,
      y: Math.min(a.y, b.y) - 0.5,
      w: Math.abs(a.x - b.x) + 1,
      h: Math.abs(a.y - b.y) + 1,
    };
  });

function labelOn(parts: readonly Rect[], w: number, free: (rect: Rect) => boolean): Rect | null {
  const h = LABEL.h;
  const down = parts.filter((p) => p.h > p.w).sort((a, b) => b.h - a.h);
  // On a line that runs down: from its middle outwards, and at each height first in the middle of
  // the label, then nearer to one of its ends, so that it needs room at one side only.
  for (const part of down) {
    const middle = part.y + part.h / 2 - h / 2;
    const reach = Math.max(0, part.h / 2 - h / 2);
    for (let away = 0; away <= reach; away += 3)
      for (const y of away === 0 ? [middle] : [middle - away, middle + away])
        for (const at of [0.5, 0.35, 0.65, 0.2, 0.8, 5 / w, 1 - 5 / w]) {
          const rect = { x: Math.round(part.x - w * at), y: Math.round(y), w, h };
          if (free(rect)) return rect;
        }
  }
  for (const part of parts.filter((p) => p.w >= w + 12)) {
    const middle = part.x + part.w / 2 - w / 2;
    for (let away = 0; away <= part.w / 2 - w / 2; away += 6)
      for (const x of away === 0 ? [middle] : [middle - away, middle + away]) {
        const rect = { x: Math.round(x), y: Math.round(part.y - h / 2), w, h };
        if (free(rect)) return rect;
      }
  }
  return null;
}
