// What may never happen on the Lite map, for any plan: things that touch, lines over blocks, lines
// that are missing or say something untrue. It knows nothing of how the places were worked out.
import type { Plan, PlanStep } from "../../../shared/plan.ts";
import type { Box, Layout, Line, View } from "../../../ui/lite/map/shape.ts";
import { HEADER, PANEL } from "../../../ui/lite/map/shape.ts";

/** Things closer than this touch. */
const APART = 3;
const SQUARE = 200;

const apart = (a: Box, b: Box, by: number): boolean =>
  a.x + a.width + by <= b.x ||
  b.x + b.width + by <= a.x ||
  a.y + a.height + by <= b.y ||
  b.y + b.height + by <= a.y;

const at = (box: Box): string => [box.x, box.y, box.width, box.height].join(" ");

/** The straight pieces of a line as boxes without width. */
const pieces = (line: Line): Box[] =>
  line.points.slice(1).map((q, i) => {
    const p = line.points[i]!;
    return {
      x: Math.min(p.x, q.x),
      y: Math.min(p.y, q.y),
      width: Math.abs(p.x - q.x),
      height: Math.abs(p.y - q.y),
    };
  });

/** Everything that touches on a map. */
export function touching(map: Layout): string[] {
  const wrong: string[] = [];
  const things: [string, string | null, Box][] = [
    ["header", null, HEADER],
    ...map.blocks.map((b): [string, string, Box] => ["block " + b.id, b.id, b]),
    ...map.headings.map((h): [string, null, Box] => ["heading " + h.feature, null, h]),
    ...map.reasons.map((r): [string, null, Box] => ["reason " + r.step, null, r]),
  ];
  if (map.goal) things.push(["goal", null, map.goal]);
  things.sort((a, b) => a[2].x - b[2].x);
  things.forEach(([name, , a], i) => {
    if (a.x < 0 || a.y < 0 || !(a.width > 0) || !(a.height > 0)) wrong.push(name + ": " + at(a));
    for (let j = i + 1; j < things.length && things[j]![2].x < a.x + a.width + APART; j++)
      if (!apart(a, things[j]![2], APART))
        wrong.push(`${name} (${at(a)}) touches ${things[j]![0]} (${at(things[j]![2])})`);
  });
  // By squares of the map, so that a line is only compared with what stands near it.
  const squares = new Map<number, typeof things>();
  const near = (box: Box, visit: (square: number) => void): void => {
    const square = (n: number): number => Math.floor(n / SQUARE);
    for (let x = square(box.x - APART); x <= square(box.x + box.width + APART); x++)
      for (let y = square(box.y - APART); y <= square(box.y + box.height + APART); y++)
        visit(x * 1e6 + y);
  };
  for (const thing of things)
    near(thing[2], (square) => {
      const list = squares.get(square);
      if (list) list.push(thing);
      else squares.set(square, [thing]);
    });
  const opened = map.blocks.find((b) => b.opened)?.id;
  for (const line of map.lines) {
    const name = `line ${line.from} > ${line.to}`;
    const parts = pieces(line);
    parts.forEach((piece, i) => {
      if (piece.width && piece.height) wrong.push(name + ": a piece is neither level nor upright");
      const found = new Set<(typeof things)[number]>();
      near(piece, (square) => squares.get(square)?.forEach((thing) => found.add(thing)));
      for (const [other, id, box] of found) {
        if (apart(piece, box, APART)) continue;
        // The trunk begins at the bar of the header.
        if (other === "header" && line.from === null) continue;
        const own =
          (i === 0 && id !== null && id === line.from) ||
          (i === parts.length - 1 && (line.to === null ? other === "goal" : id === line.to));
        // A line begins and ends at the edge of its blocks and is nowhere over them. Under an opened
        // block, which lies above, its own lines may begin.
        if (id !== null && id === opened && (id === line.from || id === line.to)) continue;
        if (!apart(piece, box, own ? 0 : APART))
          wrong.push(`${name} crosses ${other} (${at(box)})`);
      }
    });
  }
  return wrong;
}

/** The steps directly before one, past the dropped ones (8.3). */
function before(plan: Plan): Map<string, Set<string>> {
  const steps = new Map(plan.steps.map((s) => [s.id, s]));
  const real = (s: PlanStep, into: Set<string>, seen: Set<string>): Set<string> => {
    for (const id of s.after) {
      const other = steps.get(id);
      if (!other || seen.has(id)) continue;
      seen.add(id);
      if (other.state === "dropped") real(other, into, seen);
      else into.add(id);
    }
    return into;
  };
  return new Map(
    plan.steps
      .filter((s) => s.state !== "dropped")
      .map((s) => [s.id, real(s, new Set(), new Set())]),
  );
}

/** Whether the near map shows this plan: each step once, each link, columns, ends and the scale. */
export function untrue(map: Layout, plan: Plan, view: View): string[] {
  const wrong: string[] = [];
  const blocks = new Map(map.blocks.map((b) => [b.id, b]));
  const links = before(plan);
  const shown = plan.steps.filter((s) => s.state !== "dropped" || view.went.includes(s.id));
  if (blocks.size !== map.blocks.length || blocks.size !== shown.length)
    wrong.push(map.blocks.length + " blocks for " + shown.length + " steps");

  const lines = new Map([...links.keys()].map((id) => [id, new Set<string>()]));
  for (const { from, to, points } of map.lines) {
    if (from !== null && to !== null) {
      lines.get(to)!.add(from);
      if (!links.get(to)!.has(from)) wrong.push(`${from} > ${to} is not in the plan`);
    } else if (to !== null && links.get(to)!.size) wrong.push(to + " begins at the trunk");
    const [start, end] = [points[0]!, points.at(-1)!];
    const [a, b] = [
      from === null ? null : blocks.get(from)!,
      to === null ? map.goal! : blocks.get(to)!,
    ];
    if (
      a &&
      !(
        start.x === a.x + 180 ||
        (start.x === a.x + 90 && (start.y === a.y || start.y === a.y + a.height))
      )
    )
      wrong.push(`${from} > ${to} does not begin at its block`);
    if (end.x !== b.x || end.y <= b.y || end.y >= b.y + b.height)
      wrong.push(`${from} > ${to} does not end at its block`);
  }
  // A link without a line of its own is there through others.
  const reached = new Map<string, Set<string>>();
  const reach = (id: string): Set<string> => {
    const known = reached.get(id);
    if (known) return known;
    const all = new Set<string>();
    reached.set(id, all);
    for (const p of lines.get(id)!) {
      all.add(p);
      for (const q of reach(p)) all.add(q);
    }
    return all;
  };
  const followed = new Set<string>();
  const pitch = Math.min(...map.blocks.filter((b) => b.x > 60).map((b) => b.x)) - 60;
  for (const [id, list] of links) {
    for (const p of list) {
      followed.add(p);
      if (!reach(id).has(p)) wrong.push(`${p} > ${id} has no line`);
    }
    // One more than the largest column of the steps before it.
    const x = Math.max(60, ...[...list].map((p) => blocks.get(p)!.x + pitch));
    if (Math.abs(blocks.get(id)!.x - x) > 0.01) wrong.push(id + " stands in another column");
    if (map.goal!.x < blocks.get(id)!.x + 180 + 40) wrong.push(id + " is not before the goal");
  }
  const ends = new Set(map.lines.filter((l) => l.to === null).map((l) => l.from));
  for (const id of links.keys())
    if (ends.has(id) === followed.has(id))
      wrong.push(id + (followed.has(id) ? " is no end" : " does not lead to the goal"));

  const width = view.width - (view.panel ? PANEL : 0);
  if (map.scale < 0.75 || map.scale > 1) wrong.push("scale " + map.scale);
  if (map.fit >= 0.75 && (map.width * map.scale > width || map.height * map.scale > view.height))
    wrong.push(
      `${map.width} x ${map.height} at ${map.scale} is more than ${width} x ${view.height}`,
    );
  return wrong;
}
