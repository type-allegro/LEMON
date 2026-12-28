// The level Code (docs/desktop.md section 12.3): a sheet per changed file with its changed lines and
// a few around them, sorted by who calls whom, and the calls from the name in one sheet to the name
// in the other. The lines come from `diffHunks` of `ui/model/diff.ts`.
import type { DiffHunk, DiffLine } from "../../../model/diff.ts";
import { columnsOf } from "./order.ts";
import { lanesFor, pointsOf } from "./calls.ts";
import { byName, fileName } from "./project.ts";
import { route, type Port } from "./route.ts";
import { SHEET, shorten } from "./sizes.ts";
import type { Change, FileMark, Point, Rect, Size, Use, Ways } from "./types.ts";

export interface SheetFile {
  path: string;
  hunks: readonly DiffHunk[];
  change: Change | null;
  mark: FileMark | null;
}

export interface CodeInput {
  files: readonly SheetFile[];
  /** The calls between them; one whose file has no sheet is left out. */
  uses: readonly Use[];
  /** The sheets that show all their lines, by path. */
  open?: ReadonlySet<string>;
  room: Size;
  /** Where the sheets stood before (`CodeLayout.kept`). */
  kept?: ReadonlyMap<string, { col: number; y: number }> | null;
}

export type SheetRow = {
  /** From the top of the sheet. */
  y: number;
} & (
  | {
      kind: "line";
      type: DiffLine["type"];
      line: number;
      text: string;
      /** The names a call begins or ends at, by their characters. */
      names: { from: number; to: number }[];
    }
  /** Between two parts of the file: so many lines are not shown, so many of them changed. */
  | { kind: "gap"; lines: number; changed: number }
  /** Before the first line and after the last one: so many changed lines are not shown. It opens the sheet. */
  | { kind: "above" | "rest"; changed: number }
);

export interface Sheet extends Rect {
  path: string;
  label: string;
  col: number;
  change: Change | null;
  mark: FileMark | null;
  rows: SheetRow[];
}

export interface CodeLine {
  from: string;
  to: string;
  name: string;
  points: Point[];
  tip: Point & { dir: 1 | -1 };
}

export interface CodeLayout {
  bounds: Rect;
  sheets: Sheet[];
  lines: CodeLine[];
  sheetOf: ReadonlyMap<string, number>;
  kept: ReadonlyMap<string, { col: number; y: number }>;
}

const WORD = /[\w$]/;

/** Where `name` stands in `text` as a word of its own, -1 when it does not. */
export function wordAt(text: string, name: string): number {
  if (name === "") return -1;
  for (let at = text.indexOf(name); at >= 0; at = text.indexOf(name, at + 1))
    if (!WORD.test(text[at - 1] ?? " ") && !WORD.test(text[at + name.length] ?? " ")) return at;
  return -1;
}

const DEFINES =
  /\b(?:function\*?|fn|def|func(?:\s*\([^)]*\))?|class|interface|trait|struct|enum|type|const|let|var|static)\s+$/;
const IMPORTS = /^\s*(?:import|from|export\s*[{*]|use|pub\s+use|mod)\b/;

interface Flat extends DiffLine {
  hunk: number;
}

/** The line of a sheet that calls `name`, or that defines it; -1 when no line shown does. */
function lineOf(lines: readonly Flat[], name: string, defines: boolean): number {
  let best = -1;
  let score = 0;
  lines.forEach(({ type, text }, i) => {
    const at = type === "del" ? -1 : wordAt(text, name);
    if (at < 0) return;
    const isDefinition = DEFINES.test(text.slice(0, at));
    const isCall = /^\s*(?:<[^>]*>)?\s*\(/.test(text.slice(at + name.length));
    const s = IMPORTS.test(text)
      ? 1
      : defines
        ? isDefinition
          ? 4
          : 2
        : isDefinition
          ? 2
          : isCall
            ? 4
            : 3;
    if (s > score) {
      score = s;
      best = i;
    }
  });
  return best;
}

interface Built {
  file: SheetFile;
  rows: SheetRow[];
  h: number;
  /** The place of a name in the sheet, from its top; the heading when no line has it. */
  at: Map<string, number>;
}

const nameKey = (name: string, defines: boolean) => `${defines ? "to" : "from"} ${name}`;

/** So many lines stand above the first name of a call, and so many below each one in a long sheet. */
const BEFORE = 2;
const BEHIND = 3;

/**
 * The rows of a sheet. One with a call begins just above it, for the call is what is looked at here.
 * Of a long one these are the lines around each call and then the first ones.
 */
function build(file: SheetFile, names: ReadonlyMap<string, boolean>, open: boolean): Built {
  const lines: Flat[] = file.hunks.flatMap((hunk, i) => hunk.lines.map((l) => ({ ...l, hunk: i })));
  const found = new Map<string, number>();
  for (const [key, defines] of names)
    found.set(key, lineOf(lines, key.slice(key.indexOf(" ") + 1), defines));
  const calls = [...found.values()].filter((at) => at >= 0);
  const begin = open || calls.length === 0 ? 0 : Math.max(0, Math.min(...calls) - BEFORE);
  let shown = lines.map((_, i) => i).slice(begin);
  if (!open && shown.length > SHEET.lines) {
    const keep = new Set<number>();
    for (const at of calls)
      for (let i = at - BEFORE; i <= at + BEHIND; i++)
        if (lines[i] && keep.size < SHEET.lines) keep.add(i);
    for (let i = begin; keep.size < SHEET.lines; i++) keep.add(i);
    shown = [...keep].sort((a, b) => a - b);
  }
  const rows: SheetRow[] = [];
  const rowOf = new Map<number, number>();
  let y: number = SHEET.border + SHEET.head + SHEET.pad;
  const add = (row: SheetRow) => {
    row.y = y;
    y += SHEET.line;
    rows.push(row);
  };
  const changedIn = (from: number, to: number) =>
    lines.slice(from, to).filter(({ type }) => type !== "ctx").length;
  const above = changedIn(0, begin);
  if (above > 0) add({ kind: "above", changed: above, y: 0 });
  let before = begin - 1;
  for (const i of shown) {
    const line = lines[i]!;
    const last = i === begin ? undefined : lines[before];
    if (last && (line.hunk !== last.hunk || i !== before + 1)) {
      const changed = changedIn(before + 1, i);
      const hidden = Math.max(1, i - before - 1, line.line - last.line - 1);
      add({ kind: "gap", lines: hidden, changed, y: 0 });
    }
    before = i;
    rowOf.set(i, y);
    add({ kind: "line", type: line.type, line: line.line, text: line.text, names: [], y: 0 });
  }
  const left = changedIn(before + 1, lines.length);
  if (left > 0) add({ kind: "rest", changed: left, y: 0 });
  const at = new Map<string, number>();
  for (const [key, i] of found) {
    const top = rowOf.get(i);
    at.set(key, top === undefined ? SHEET.head / 2 : top + SHEET.line / 2);
    const row = rows.find((one) => one.kind === "line" && one.y === top);
    if (row?.kind !== "line") continue;
    const name = key.slice(key.indexOf(" ") + 1);
    const from = wordAt(row.text, name);
    if (!row.names.some((n) => n.from === from)) row.names.push({ from, to: from + name.length });
  }
  for (const row of rows) if (row.kind === "line") row.names.sort((a, b) => a.from - b.from);
  return { file, rows, h: y + SHEET.pad + SHEET.border, at };
}

export function layoutCode(input: CodeInput): CodeLayout {
  const files = [...input.files].sort((a, b) => byName(a.path, b.path));
  const index = new Map(files.map((file, i) => [file.path, i]));
  const uses = input.uses.filter(
    (use) => use.from !== use.to && use.name !== "" && index.has(use.from) && index.has(use.to),
  );
  const names = files.map(() => new Map<string, boolean>());
  for (const { from, to, name } of uses) {
    names[index.get(from)!]!.set(nameKey(name, false), false);
    names[index.get(to)!]!.set(nameKey(name, true), true);
  }
  const built = files.map((file, i) => build(file, names[i]!, input.open?.has(file.path) ?? false));
  const n = built.length;
  const items = built.map(({ file, h }) => ({
    key: file.path,
    span: 1,
    h,
    entry: false,
    was: null,
  }));
  const links = uses.map(({ from, to, name }) => ({
    from: index.get(from)!,
    to: index.get(to)!,
    weight: 1,
    fromY: built[index.get(from)!]!.at.get(nameKey(name, false))!,
    toY: built[index.get(to)!]!.at.get(nameKey(name, true))!,
  }));
  const layer = columnsOf(items, links).col;
  const called = new Set(links.flatMap(({ from, to }) => [from, to]));

  // As many columns as fit on the canvas, and more of them for more sheets than fit below each other.
  const step = SHEET.w + SHEET.gapX;
  const area = built.reduce((sum, { h }) => sum + step * (h + SHEET.gapY), 0);
  const wide = Math.min(2.5, Math.max(1, input.room.w / Math.max(1, input.room.h)));
  const beside = Math.max(
    1,
    Math.floor((input.room.w - 2 * SHEET.left + SHEET.gapX) / step),
    Math.round(Math.sqrt(area * wide) / step),
  );
  // A few sheets go on below the canvas before they go on beside it: code is read downwards.
  const high = Math.max(input.room.h * 1.6, Math.sqrt(area / wide) * 1.2);
  const col = new Int32Array(n);
  const y = new Float64Array(n);
  const floor: number[] = [];
  const put = (i: number, c: number, at: number) => {
    col[i] = c;
    y[i] = Math.round(Math.max(at, floor[c] ?? SHEET.top));
    floor[c] = y[i]! + built[i]!.h + SHEET.gapY;
  };
  const done = new Set<number>();
  const byPlace = built
    .map(({ file }, i) => ({ i, was: input.kept?.get(file.path) }))
    .filter((one) => one.was)
    .sort((a, b) => a.was!.y - b.was!.y);
  for (const { i, was } of byPlace) {
    put(i, was!.col, was!.y);
    done.add(i);
  }
  /** Where the call that leads to a sheet would run straight. */
  const wish = (i: number): number | null => {
    const from = links.filter((link) => link.to === i && done.has(link.from));
    if (from.length === 0) return null;
    return from.reduce((sum, l) => sum + y[l.from]! + l.fromY - l.toY, 0) / from.length;
  };
  const flow = built.map((_, i) => i).filter((i) => called.has(i) && !done.has(i));
  for (const now of [...new Set(flow.map((i) => layer[i]!))].sort((a, b) => a - b)) {
    const list = flow
      .filter((i) => layer[i] === now)
      .map((i) => ({ i, at: wish(i) ?? 0 }))
      .sort((a, b) => a.at - b.at || a.i - b.i);
    for (const { i, at } of list) {
      // What has no column of its own to the right stands under what calls it.
      let c = Math.min(now, beside - 1);
      while ((floor[c] ?? 0) > SHEET.top && floor[c]! + built[i]!.h > high) c++;
      const from = floor[c] ?? SHEET.top;
      put(i, c, at > from && at - from < 4 * SHEET.gapY ? at : from);
      done.add(i);
    }
  }
  for (let i = 0; i < n; i++) {
    if (done.has(i)) continue;
    let c = 0;
    const width = Math.max(beside, floor.length);
    for (let k = 1; k < width; k++) if ((floor[k] ?? SHEET.top) < (floor[c] ?? SHEET.top)) c = k;
    put(i, c, 0);
    done.add(i);
  }

  const cols = n === 0 ? 0 : Math.max(...col) + 1;
  const gaps = Array.from({ length: cols }, (_, c) => {
    const list: [number, number][] = [];
    let from = 0;
    for (const i of built
      .map((_, k) => k)
      .filter((k) => col[k] === c)
      .sort((a, b) => y[a]! - y[b]!)) {
      list.push([from, y[i]!]);
      from = y[i]! + built[i]!.h;
    }
    list.push([from, Infinity]);
    return list;
  });
  // One line for each function that is called: all who call it join it.
  const ports: Port[] = [];
  const pairs: [number, number][] = [];
  const ends = new Map<string, number>();
  const wanted = links.map((link, k) => {
    const key = `${link.to} ${uses[k]!.name}`;
    let to = ends.get(key);
    if (to === undefined) {
      to = ports.push({ col: col[link.to]!, y: y[link.to]! + link.toY }) - 1;
      ends.set(key, to);
    }
    const from = ports.push({ col: col[link.from]!, y: y[link.from]! + link.fromY }) - 1;
    pairs.push([from, to]);
    return { from, to, use: uses[k]! };
  });
  const routes = route(ports, pairs, gaps);
  const x: number[] = [];
  let at: number = SHEET.left;
  const channels = Array.from({ length: cols }, (_, c) => {
    x.push(at);
    const width = Math.max(SHEET.gapX, 20 + Math.max(0, (routes.lanes[c] ?? 0) - 1) * 6);
    at += SHEET.w + width;
    return width;
  });
  const ways: Ways = {
    cols: x.map((left) => ({ x: left, w: SHEET.w })),
    gaps,
    crossed: gaps.map(() => []),
    wires: [],
    lanes: gaps.map(() => []),
  };
  const lanes = new Map(
    [...lanesFor(routes, ways).keys()].map((bus) => {
      const right = x[bus.channel]! + SHEET.w;
      const outer = bus.channel === cols - 1;
      const count = routes.lanes[bus.channel]!;
      const first = outer ? 8 : (channels[bus.channel]! - (count - 1) * 6) / 2;
      return [bus, right + first + bus.lane * 6] as const;
    }),
  );
  const lines = wanted.map(({ from, to, use }): CodeLine => {
    const points = pointsOf(routes, ports, ways, lanes, from, to);
    const end = points[points.length - 1]!;
    const dir = end.x > points[points.length - 2]!.x ? 1 : -1;
    return { from: use.from, to: use.to, name: use.name, points, tip: { ...end, dir } };
  });
  const sheets = built.map(({ file, rows, h }, i): Sheet => ({
    path: file.path,
    label: shorten(fileName(file.path), SHEET.w - 190),
    col: col[i]!,
    change: file.change,
    mark: file.mark,
    rows,
    x: x[col[i]!]!,
    y: y[i]!,
    w: SHEET.w,
    h,
  }));
  const lowest = routes.passes.reduce((max, pass) => Math.max(max, pass.y), 0);
  return {
    bounds: {
      x: 0,
      y: 0,
      w: n === 0 ? 0 : at - channels[cols - 1]! + SHEET.left,
      h: Math.max(lowest, ...sheets.map((s) => s.y + s.h), 0) + SHEET.top,
    },
    sheets,
    lines,
    sheetOf: index,
    kept: new Map(sheets.map((s) => [s.path, { col: s.col, y: s.y }])),
  };
}
