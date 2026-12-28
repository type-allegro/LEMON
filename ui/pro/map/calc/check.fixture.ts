// What must hold for every map (docs/desktop.md section 12.3): nothing on anything else, no line
// through a box or a name, and every file and every use in it. Each function answers what is wrong,
// in words, so that a test of some hundred graphs says at once which of them and where.
import type { CodeLayout } from "./code.ts";
import type { NamesLayout } from "./names.ts";
import { squareAt } from "./names.ts";
import { CARD, CHAR, FRAME, textWidth } from "./sizes.ts";
import type { CallLine, Frame, Layout, MapInput, Point, Rect } from "./types.ts";

const EPS = 0.01;
const over = (a: Rect, b: Rect) =>
  a.x + EPS < b.x + b.w && b.x + EPS < a.x + a.w && a.y + EPS < b.y + b.h && b.y + EPS < a.y + a.h;
const within = (inner: Rect, outer: Rect) =>
  inner.x >= outer.x - EPS &&
  inner.y >= outer.y - EPS &&
  inner.x + inner.w <= outer.x + outer.w + EPS &&
  inner.y + inner.h <= outer.y + outer.h + EPS;

/** Pairs that lie on each other, found by a walk from left to right. */
function overlaps(rects: readonly (Rect & { name: string })[]): string[] {
  const out: string[] = [];
  const list = [...rects].sort((a, b) => a.x - b.x);
  let open: typeof list = [];
  for (const rect of list) {
    open = open.filter((other) => other.x + other.w > rect.x + EPS);
    for (const other of open) if (over(rect, other)) out.push(`${rect.name} lies on ${other.name}`);
    open.push(rect);
  }
  return out;
}

const segments = (points: readonly Point[]): Rect[] =>
  points.slice(1).map((b, i) => {
    const a = points[i]!;
    return {
      x: Math.min(a.x, b.x),
      y: Math.min(a.y, b.y),
      w: Math.abs(a.x - b.x),
      h: Math.abs(a.y - b.y),
    };
  });

/** A line may touch the side of a box where it ends, but not run through it. */
const through = (part: Rect, box: Rect) =>
  part.x < box.x + box.w - EPS &&
  part.x + part.w > box.x + EPS &&
  part.y < box.y + box.h - EPS &&
  part.y + part.h > box.y + EPS;

const straight = (points: readonly Point[]) =>
  points.slice(1).every((b, i) => b.x === points[i]!.x || b.y === points[i]!.y);

const titleOf = (frame: Frame): Rect & { name: string } => ({
  name: `the name of ${frame.id}`,
  x: frame.x + FRAME.titleLeft,
  y: frame.y + 5,
  w: textWidth(frame.title, CHAR.small),
  h: 16,
});

function linesThrough(
  lines: readonly { name: string; points: readonly Point[] }[],
  rects: readonly (Rect & { name: string })[],
): string[] {
  const out: string[] = [];
  const list = [...rects].sort((a, b) => a.x - b.x);
  const widest = Math.max(0, ...list.map((rect) => rect.w));
  for (const { name, points } of lines) {
    if (!straight(points)) out.push(`${name} has a slanted part`);
    for (const part of segments(points)) {
      // Only what begins near enough to the left can reach the part.
      let low = 0;
      let high = list.length;
      while (low < high) {
        const middle = (low + high) >> 1;
        if (list[middle]!.x < part.x - widest) low = middle + 1;
        else high = middle;
      }
      for (let i = low; i < list.length && list[i]!.x < part.x + part.w; i++)
        if (through(part, list[i]!)) out.push(`${name} runs through ${list[i]!.name}`);
    }
  }
  return out;
}

/** What is wrong with a layout of the level Files and its white lines. */
export function wrongFiles(
  layout: Layout,
  input: MapInput,
  uses: readonly (readonly [string, string])[],
  calls: readonly CallLine[] = [],
): string[] {
  const out: string[] = [];
  const boxes = layout.boxes.map((box) => ({ ...box, name: box.id }));
  out.push(...overlaps(boxes));
  out.push(...overlaps(layout.frames.map((frame) => ({ ...frame, name: `frame ${frame.id}` }))));
  const titles = layout.frames.map(titleOf);
  const inside = new Set<string>();
  for (const frame of layout.frames) {
    const members = boxes.filter((box) => over(box, frame));
    if (members.length < 2) out.push(`frame ${frame.id} holds ${members.length} boxes`);
    for (const box of members) {
      if (!within(box, frame)) out.push(`${box.name} stands half in frame ${frame.id}`);
      if (inside.has(box.id)) out.push(`${box.name} is in two frames`);
      inside.add(box.id);
    }
    if (titleOf(frame).w > frame.w - FRAME.titleLeft) out.push(`${frame.id}: name too wide`);
  }
  for (const title of titles)
    for (const box of boxes) if (over(title, box)) out.push(`${box.name} lies on ${title.name}`);
  for (const box of layout.boxes) {
    if (!within(box, layout.bounds)) out.push(`${box.id} is outside the map`);
    let y = box.title === null ? 1 : 28;
    for (const row of box.rows) {
      if (Math.abs(row.y - y) > EPS) out.push(`a row of ${box.id} is at ${row.y}, not ${y}`);
      y = row.y + row.h;
      if (row.kind === "file" && textWidth(row.label) > box.w - 35)
        out.push(`${row.label} is wider than its box`);
    }
    if (Math.abs(y + 1 - box.h) > EPS) out.push(`${box.id} is ${box.h} high, its rows ${y + 1}`);
  }
  const solid = [...boxes, ...titles];
  out.push(
    ...linesThrough(
      layout.wires.map((w, i) => ({ name: `wire ${i}`, ...w })),
      solid,
    ),
  );

  const drawn = new Set<string>();
  for (const { from, to } of layout.wires)
    for (const a of from) for (const b of to) drawn.add(a < b ? `${a} ${b}` : `${b} ${a}`);
  const wanted = new Set<string>();
  for (const [from, to] of uses) {
    const [a, b] = [layout.boxOf.get(from), layout.boxOf.get(to)];
    if (a === undefined || b === undefined) out.push(`${from} or ${to} has no box`);
    else if (a !== b && !layout.boxes[a]!.ghost && !layout.boxes[b]!.ghost)
      wanted.add(a < b ? `${a} ${b}` : `${b} ${a}`);
  }
  for (const pair of wanted) if (!drawn.has(pair)) out.push(`no grey line for ${pair}`);
  for (const pair of drawn)
    if (!wanted.has(pair)) out.push(`a grey line for ${pair}, which has no use`);
  if (input.selected && layout.boxOf.has(input.selected)) {
    const box = layout.boxes[layout.boxOf.get(input.selected)!]!;
    if (box.kind === "folder" && !box.rows.some((r) => r.kind === "file" && r.selected))
      out.push(`the selected file is not listed in ${box.id}`);
  }

  const white = calls.flatMap((line) =>
    line.callers.map(({ path, points }) => ({ name: `the call of ${path}`, points })),
  );
  out.push(...linesThrough(white, solid));
  const labels = calls.flatMap(({ label }) => (label ? [{ ...label, name: label.text }] : []));
  out.push(...overlaps(labels));
  for (const label of labels)
    for (const other of solid)
      if (over(label, other)) out.push(`${label.name} covers ${other.name}`);
  for (const line of calls)
    for (const other of calls) {
      if (line === other || !other.label) continue;
      for (const { points } of line.callers)
        if (segments(points).some((part) => through(part, other.label!)))
          out.push(`${other.label.text} covers a line to ${line.to}`);
    }
  return out;
}

/** What is wrong with a layout of the level Names. */
export function wrongNames(layout: NamesLayout, files: readonly string[]): string[] {
  const out: string[] = [];
  out.push(...overlaps(layout.cards.map((card) => ({ ...card, name: card.id }))));
  out.push(...overlaps(layout.frames.map((frame) => ({ ...frame, name: `frame ${frame.id}` }))));
  for (const frame of layout.frames) {
    if (!within(frame, layout.bounds)) out.push(`${frame.id} is outside the map`);
    const title = titleOf(frame);
    if (title.w > frame.w - FRAME.titleLeft) out.push(`${frame.id}: name too wide`);
    for (const card of layout.cards) {
      if (over(card, frame) && !within(card, frame)) out.push(`${card.id} is half in ${frame.id}`);
      if (over(card, title)) out.push(`${card.id} lies on ${title.name}`);
    }
  }
  for (const card of layout.cards) {
    if (!layout.frames.some((frame) => within(card, frame))) out.push(`${card.id} has no frame`);
    const inner = card.w - 2 * CARD.inX;
    if (card.title !== null && textWidth(card.title, CHAR.small) > inner)
      out.push(`${card.title} is wider than its card`);
    const parts: (Rect & { name: string })[] = [];
    if (card.title !== null)
      parts.push({ name: "title", x: 8, y: CARD.inTop, w: inner, h: CARD.name });
    for (const line of card.lines) {
      if (textWidth(line.label, CHAR.small) > inner)
        out.push(`${line.label} is wider than its card`);
      parts.push({ name: line.label, x: 8, y: line.y, w: inner, h: CARD.name });
      if (line.state !== null)
        parts.push({ name: `${line.label}: state`, x: 8, y: line.state, w: inner, h: CARD.state });
    }
    if (card.squares) {
      const { count } = card.squares;
      if (count !== card.sum.files)
        out.push(`${card.id}: ${count} squares, ${card.sum.files} files`);
      const last = squareAt(card.squares, count - 1);
      const first = squareAt(card.squares, 0);
      parts.push({
        name: "squares",
        x: first.x,
        y: first.y,
        w: inner,
        h: last.y + CARD.square - first.y,
      });
    }
    out.push(...overlaps(parts).map((text) => `${card.id}: ${text}`));
    const all = { x: 0, y: 0, w: card.w, h: card.h };
    for (const part of parts)
      if (!within(part, all)) out.push(`${card.id}: ${part.name} sticks out`);
  }
  for (const file of files) if (!layout.cardOf.has(file)) out.push(`${file} has no card`);
  return out;
}

/** What is wrong with a layout of the level Code. */
export function wrongCode(layout: CodeLayout): string[] {
  const out: string[] = [];
  const sheets = layout.sheets.map((sheet) => ({ ...sheet, name: sheet.path }));
  out.push(...overlaps(sheets));
  const lines = layout.lines.map(({ from, to, points }) => ({ name: `${from} to ${to}`, points }));
  out.push(...linesThrough(lines, sheets));
  for (const sheet of sheets) {
    if (!within(sheet, layout.bounds)) out.push(`${sheet.path} is outside the map`);
    let y = 33;
    for (const row of sheet.rows) {
      if (row.y !== y) out.push(`a row of ${sheet.path} is at ${row.y}, not ${y}`);
      y += 19;
    }
    if (sheet.h !== y + 6) out.push(`${sheet.path} is ${sheet.h} high, its rows ${y + 6}`);
  }
  return out;
}
