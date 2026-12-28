// The level Files (docs/desktop.md section 12.3): a box per folder with a row per file, frames
// around the folders of one folder, in columns by the direction of use, and the grey lines.
import { isReachShown, sumOf, weight } from "./marks.ts";
import { fill, pack, type Item, type Link } from "./order.ts";
import { byName, fileName, leftOut, listed, NO_MARKS, projectOf, type Folder } from "./project.ts";
import { route, type Port, type Routes } from "./route.ts";
import { BOX, CHANNEL, CHAR, FRAME, MAP, shorten, textWidth } from "./sizes.ts";
import type {
  Box,
  FileMark,
  Frame,
  Kept,
  Layout,
  MapInput,
  Marks,
  Point,
  Row,
  TestNumbers,
  Wire,
} from "./types.ts";

/** How wide what stands at the right of a name is: the lines that changed, a function, a check. */
function asideWidth(mark: FileMark | null | undefined): number {
  if (!mark) return 0;
  let width = 0;
  if (mark.reach?.how === "direct") width = textWidth(mark.reach.names[0] ?? "", CHAR.small);
  // The word for an indirect use, in English and in Korean.
  else if (mark.reach?.how === "indirect") width = 44;
  else if (mark.later !== null) width = 66;
  else if (mark.change) {
    const { added, removed } = mark.change;
    const text = `${added ? `+${added}` : ""}${added && removed ? " " : ""}${removed ? `-${removed}` : ""}`;
    width = textWidth(text, CHAR.number);
  }
  // The sign, and its time where nothing else is said.
  if (mark.check) width += width > 0 ? 17 : 17 + textWidth("00:00", CHAR.number);
  return width > 0 ? width + BOX.aside : 0;
}

const nameRoom = (width: number) => width - 2 * BOX.border - BOX.nameLeft - BOX.nameRight;

/**
 * Whether a function's name fits on a row beside what stands there already. A white line never
 * makes a box wider or a file's name shorter, so there may be no room for it.
 */
export const fitsOn = (width: number, label: string, mark: FileMark | null, name: string) =>
  textWidth(label) + asideWidth(mark) + BOX.aside + textWidth(name, CHAR.small) <= nameRoom(width);

/** The rows of a box without their names, which wait for the width of its column. */
function rowsOf(folder: Folder, input: MapInput, marks: Marks, numbers: TestNumbers): Row[] {
  const rows: Row[] = [];
  let y = BOX.border + (folder.title === null ? 0 : BOX.head);
  const add = (row: Row) => {
    row.y = y;
    y += row.h;
    rows.push(row);
  };
  const file = (path: string) => {
    const mark = marks.get(path) ?? null;
    const h = mark?.work ? BOX.tall : BOX.row;
    const selected = path === input.selected;
    add({ kind: "file", path, label: "", mark, selected, dim: false, y: 0, h });
  };
  if (folder.kind === "tests") {
    add({ kind: "tests", numbers, y: 0, h: BOX.row });
    // The numbers say how the tests are; a file is named while somebody is at it or it failed.
    const now = folder.files.filter((path) => {
      const mark = marks.get(path);
      return path === input.selected || mark?.work || mark?.check?.state === "failed";
    });
    first(now, marks, input.selected).forEach(file);
    return rows;
  }
  const total = folder.files.length + folder.unnamed;
  const all =
    input.open?.has(folder.id) && folder.kind === "folder"
      ? true
      : folder.kind === "folder" && folder.files.length <= BOX.files;
  let shown = all
    ? folder.files
    : first(
        folder.files.filter((path) => listed(path, marks, input.selected)),
        marks,
        input.selected,
      );
  // A row that says "1 more" is as high as the file it hides.
  if (folder.kind === "folder" && total - shown.length === 1 && folder.unnamed === 0)
    shown = folder.files;
  shown.forEach(file);
  if (total > shown.length) {
    const seen = new Set(shown);
    const changed = all
      ? 0
      : folder.files.filter((path) => !seen.has(path) && marks.get(path)?.change).length;
    add({ kind: "rest", files: total - shown.length, changed, y: 0, h: BOX.row });
  }
  return rows;
}

/** The files a box has room for, those that matter most, in the order of their names. */
function first(paths: string[], marks: Marks, selected: string | null | undefined): string[] {
  if (paths.length <= BOX.files) return paths;
  return paths
    .map((path) => ({ path, w: weight(marks.get(path), path === selected) }))
    .sort((a, b) => a.w - b.w || byName(a.path, b.path))
    .slice(0, BOX.files)
    .map(({ path }) => path)
    .sort(byName);
}

const heightOf = (folder: Folder, rows: readonly Row[]) =>
  2 * BOX.border +
  (folder.title === null ? 0 : BOX.head) +
  rows.reduce((sum, row) => sum + row.h, 0);

/** Where the grey lines of a box end: at its heading, or at its first row. */
const portOf = (box: { title: string | null }, rows: readonly Row[]) =>
  box.title === null ? BOX.border + (rows[0]?.h ?? BOX.row) / 2 : 14;

/** Every file of it comes later than the time shown (section 12.9). */
const isGhost = (folder: Folder, marks: Marks): boolean =>
  folder.files.length > 0 &&
  folder.unnamed === 0 &&
  folder.files.every((path) => (marks.get(path)?.later ?? null) !== null);

/** How high a column may become, so that the whole is about as wide as the canvas. */
function heightFor(items: readonly { span: number; h: number }[], input: MapInput): number {
  const area = items.reduce(
    (sum, { span, h }) => sum + span * (BOX.widths[0] + CHANNEL.least) * (h + BOX.gap),
    0,
  );
  const wide = Math.min(2.5, Math.max(1, input.room.w / Math.max(1, input.room.h)));
  // In steps, so that one more file does not change it.
  const step = 1.25;
  const high = step ** Math.ceil(Math.log(Math.max(1, Math.sqrt(area / wide))) / Math.log(step));
  return Math.max(high * step, ...items.map(({ h }) => h));
}

/** The free parts of each column between the boxes, names and sides of frames that stand in it. */
export function gapsOf(
  cols: number,
  boxes: readonly { col: number; y: number; h: number }[],
  frames: readonly { col: number; span: number; y: number; h: number }[],
): [number, number][][] {
  const taken: [number, number][][] = Array.from({ length: cols }, () => []);
  for (const { col, y, h } of boxes) taken[col]!.push([y, y + h]);
  for (const { col, span, y, h } of frames)
    for (let c = col; c < col + span; c++) {
      taken[c]!.push([y - 2, c === col ? y + FRAME.title - 6 : y + 2]);
      taken[c]!.push([y + h - 2, y + h + 2]);
    }
  return taken.map((list) => {
    list.sort((a, b) => a[0] - b[0]);
    const gaps: [number, number][] = [];
    let from = 0;
    for (const [top, bottom] of list) {
      if (top > from) gaps.push([from, top]);
      from = Math.max(from, bottom);
    }
    gaps.push([from, Infinity]);
    return gaps;
  });
}

interface Unit {
  id: string;
  /** Its boxes with their places in it; a box without a frame is a unit of its own. */
  boxes: { at: number; col: number; y: number }[];
  frame: { path: string; title: string } | null;
  span: number;
  h: number;
  was: Item["was"];
}

export function layout(input: MapInput): Layout {
  const marks = input.marks ?? NO_MARKS;
  const kept = input.kept ?? null;
  const { folders, frames, folderOf, uses, tests, testFiles } = projectOf(input);
  const known = input.isPast ? [] : tests;
  const count = (result: string) => known.filter((test) => test.result === result).length;
  const numbers: TestNumbers = {
    files: testFiles,
    passed: count("passed"),
    failed: count("failed"),
    stale: 0,
    notRun: count("not-run"),
    run: input.run ?? null,
  };
  for (const { files } of input.graph.checks?.tests ?? [])
    for (const { result } of files) if (result === "stale") numbers.stale++;
  numbers.passed = Math.max(0, numbers.passed - numbers.stale);

  const rows = folders.map((folder) => rowsOf(folder, input, marks, numbers));
  const heights = folders.map((folder, i) => heightOf(folder, rows[i]!));
  const ports = folders.map((folder, i) => portOf(folder, rows[i]!));
  const used = new Uint8Array(folders.length);
  for (const { from, to } of uses) used[from] = used[to] = 1;
  const wasOf = (id: string, col = 0, y = 0) => {
    const at = kept?.at.get(id);
    return at ? { col: Math.max(0, at.col - col), y: Math.max(0, at.y - y) } : null;
  };

  /** Where a frame stood; a new one around boxes that stood somewhere begins at these. */
  const frameWas = (key: string, list: readonly number[]) => {
    const own = kept?.at.get(`frame ${key}`);
    if (own) return own;
    const places = list.flatMap((i) => kept?.at.get(folders[i]!.id) ?? []);
    if (places.length === 0) return null;
    return {
      col: Math.min(...places.map(({ col }) => col)),
      y: Math.max(0, Math.min(...places.map(({ y }) => y)) - FRAME.title),
    };
  };

  // First the boxes in each frame, then the frames and the boxes without one, by the same rules.
  const members = new Map<string, number[]>();
  folders.forEach((folder, i) => {
    const key = folder.frame ?? `\n${folder.id}`;
    const list = members.get(key);
    if (list) list.push(i);
    else members.set(key, [i]);
  });
  const usesIn = new Map<string, typeof uses>();
  for (const use of uses) {
    const frame = folders[use.from]!.frame;
    if (frame === null || frame !== folders[use.to]!.frame) continue;
    const list = usesIn.get(frame);
    if (list) list.push(use);
    else usesIn.set(frame, [use]);
  }
  const units: Unit[] = [];
  const unitOf = new Int32Array(folders.length);
  const placeIn = folders.map(() => ({ col: 0, y: 0 }));
  for (const [key, list] of members) {
    const frame = frames.get(key) ?? null;
    for (const i of list) unitOf[i] = units.length;
    if (!frame) {
      const i = list[0]!;
      const id = folders[i]!.id;
      const boxes = [{ at: i, col: 0, y: 0 }];
      units.push({ id, boxes, frame, span: 1, h: heights[i]!, was: wasOf(id) });
      continue;
    }
    const base = frameWas(key, list);
    const itemOf = (i: number): Item => ({
      key: folders[i]!.id,
      span: 1,
      h: heights[i]!,
      entry: folders[i]!.entry,
      was: base ? wasOf(folders[i]!.id, base.col, base.y) : null,
    });
    const top = (col: number) => (col === 0 ? FRAME.title : FRAME.top);
    const joined = list.filter((i) => used[i]);
    const apart = list.filter((i) => !used[i]);
    const items = joined.map(itemOf);
    const place = new Map(joined.map((i, at) => [i, at]));
    const links = (usesIn.get(key) ?? []).map(({ from, to, count: weight }): Link => ({
      from: place.get(from)!,
      to: place.get(to)!,
      weight,
      fromY: ports[from]!,
      toY: ports[to]!,
    }));
    const flow = pack(items, links, { gap: BOX.gap, top, high: heightFor(items, input) });
    const loose = apart.map(itemOf);
    const wide = Math.max(flow.cols, columnsFor(loose, input));
    const below = fill(loose, wide, {
      gap: BOX.gap,
      top: flow.h > 0 ? () => flow.h + BOX.gap : top,
    });
    const boxes = [
      ...joined.map((i, at) => ({ at: i, col: flow.col[at]!, y: flow.y[at]! })),
      ...apart.map((i, at) => ({ at: i, col: below.col[at]!, y: below.y[at]! })),
    ];
    for (const { at, col, y } of boxes) placeIn[at] = { col, y };
    units.push({
      id: `frame ${key}`,
      boxes,
      frame,
      span: Math.max(...boxes.map((box) => box.col + 1)),
      h: Math.max(flow.h, below.h) + FRAME.bottom,
      was: base,
    });
  }

  const unitItem = (unit: Unit): Item => ({
    key: unit.id,
    span: unit.span,
    h: unit.h,
    entry: unit.boxes.some(({ at }) => folders[at]!.entry),
    was: unit.was,
  });
  const joined = units.filter((unit) => unit.boxes.some(({ at }) => used[at]));
  const apart = units.filter((unit) => !unit.boxes.some(({ at }) => used[at]));
  const items = joined.map(unitItem);
  const itemOf = new Map(joined.map((unit, at) => [unit, at]));
  const links: Link[] = [];
  for (const { from, to, count: weight } of uses) {
    if (unitOf[from] === unitOf[to]) continue;
    links.push({
      from: itemOf.get(units[unitOf[from]!]!)!,
      to: itemOf.get(units[unitOf[to]!]!)!,
      weight,
      fromY: placeIn[from]!.y + ports[from]!,
      toY: placeIn[to]!.y + ports[to]!,
    });
  }
  const flow = pack(items, links, {
    gap: BOX.gap,
    top: () => MAP.top,
    high: heightFor(items, input),
  });

  const col = new Int32Array(folders.length);
  const y = new Float64Array(folders.length);
  const placed: { unit: Unit; col: number; y: number }[] = [];
  const put = (unit: Unit, atCol: number, atY: number) => {
    placed.push({ unit, col: atCol, y: atY });
    for (const box of unit.boxes) {
      col[box.at] = atCol + box.col;
      y[box.at] = atY + box.y;
    }
  };
  joined.forEach((unit, at) => put(unit, flow.col[at]!, flow.y[at]!));

  // The grey lines come before what stands below, which keeps clear of them.
  const places = (list: typeof placed) => ({
    boxes: list.flatMap(({ unit }) =>
      unit.boxes.map(({ at }) => ({ col: col[at]!, y: y[at]!, h: heights[at]! })),
    ),
    frames: list
      .filter(({ unit }) => unit.frame)
      .map((p) => ({ col: p.col, span: p.unit.span, y: p.y, h: p.unit.h })),
  });
  const now = places(placed);
  const lineEnds: Port[] = folders.map((_, i) => ({
    col: col[i]!,
    y: Math.round(y[i]! + ports[i]!),
  }));
  const crossed: number[][] = Array.from({ length: flow.cols }, () => []);
  const pairs = new Map<number, [number, number]>();
  // A folder that comes later has its place, but at the time shown nothing used it.
  const ghosts = folders.map((folder) => isGhost(folder, marks));
  for (const { from, to } of uses) {
    if (ghosts[from] || ghosts[to]) continue;
    const [a, b] = from < to ? [from, to] : [to, from];
    pairs.set(a * folders.length + b, [a, b]);
  }
  const routes = route(
    lineEnds,
    [...pairs.values()],
    gapsOf(flow.cols, now.boxes, now.frames),
    crossed,
  );
  const lowest = routes.passes.reduce((max, pass) => Math.max(max, pass.y), flow.h);

  const loose = apart
    .map((unit) => ({ unit, rank: rankOf(unit, folders) }))
    .sort((a, b) => a.rank - b.rank || byName(a.unit.id, b.unit.id))
    .map(({ unit }) => unit);
  const looseItems = loose.map(unitItem);
  const wide = Math.max(flow.cols, columnsFor(looseItems, input));
  const below = fill(looseItems, wide, {
    gap: BOX.gap,
    top: () => (joined.length > 0 ? lowest + MAP.below : MAP.top),
  });
  loose.forEach((unit, at) => put(unit, below.col[at]!, below.y[at]!));

  // Only now the columns have their widths: by the longest name in them, and by their lines.
  const cols = placed.reduce((max, p) => Math.max(max, p.col + p.unit.span), 0);
  const need = new Float64Array(cols);
  folders.forEach((folder, i) => {
    let widest = textWidth(folder.title ?? "") + 9 + 40;
    if (folder.kind === "folder" && folder.files.length <= BOX.files)
      for (const path of folder.files) widest = Math.max(widest, textWidth(fileName(path)) + 35);
    need[col[i]!] = Math.max(need[col[i]!]!, widest);
  });
  const widths = Array.from(need, (least, c) =>
    Math.max(
      kept?.widths[c] ?? 0,
      BOX.widths.find((w) => w >= least) ?? BOX.widths[BOX.widths.length - 1]!,
    ),
  );
  const channels = widths.map((_, c) => {
    const more = Math.max(0, (routes.lanes[c] ?? 0) - 1);
    const around = CHANNEL.first + CHANNEL.hot;
    // The lines of a channel that was there move together a little before it becomes wider.
    const was = kept?.channels[c] ?? 0;
    if (was >= around + more * CHANNEL.near) return was;
    const wider = Math.max(0, around + more * CHANNEL.step - CHANNEL.least);
    return Math.max(was, CHANNEL.least + Math.ceil(wider / CHANNEL.grow) * CHANNEL.grow);
  });
  const x: number[] = [];
  const framed = placed.some((p) => p.col === 0 && p.unit.frame);
  const left = Math.max(MAP.left + (framed ? FRAME.pad - 4 : 0), kept?.left ?? 0);
  let at = left;
  widths.forEach((w, c) => {
    x.push(at);
    at += w + channels[c]!;
  });

  const dimmed = isReachShown(marks);
  const boxes = folders.map((folder, i): Box => {
    const w = widths[col[i]!]!;
    let touched = false;
    for (const row of rows[i]!) {
      if (row.kind !== "file") continue;
      row.label = shorten(fileName(row.path), nameRoom(w) - asideWidth(row.mark));
      row.dim = dimmed && !row.mark?.reach;
      touched ||= !row.dim;
    }
    // With the rest folded, the files behind it count too.
    touched ||= dimmed && folder.files.some((path) => marks.get(path)?.reach);
    const dim = dimmed && !touched;
    if (dim) for (const row of rows[i]!) if (row.kind === "file") row.dim = false;
    const title = folder.title === null ? null : shortenPath(folder.title, w - 20 - 30);
    return {
      id: folder.id,
      kind: folder.kind,
      path: folder.path,
      ...{ title, whole: leftOut(title, folder) },
      col: col[i]!,
      x: x[col[i]!]!,
      y: y[i]!,
      w,
      h: heights[i]!,
      rows: rows[i]!,
      sum: { ...sumOf(folder.files, marks), files: folder.files.length + folder.unnamed },
      dim,
      ghost: ghosts[i]!,
    };
  });
  const outlines = placed
    .filter(({ unit }) => unit.frame)
    .map((p): Frame => {
      const last = p.col + p.unit.span - 1;
      const left = x[p.col]! - FRAME.pad;
      const title = shortenPath(p.unit.frame!.title, widths[p.col]!, CHAR.small);
      return {
        id: p.unit.id.slice("frame ".length),
        path: p.unit.frame!.path,
        ...{ title, whole: leftOut(title, p.unit.frame!) },
        x: left,
        y: p.y,
        w: x[last]! + widths[last]! + FRAME.pad - left,
        h: p.unit.h,
      };
    });

  const columns = widths.map((w, c) => ({ x: x[c]!, w }));
  const { wires, starts, lanes } = drawn(routes, columns, channels);
  const everything = places(placed);
  const right = cols === 0 ? 0 : x[cols - 1]! + widths[cols - 1]!;
  const bottom = Math.max(0, ...placed.map((p) => p.y + p.unit.h), lowest);
  return {
    bounds: { x: 0, y: 0, w: right + MAP.left + FRAME.pad, h: bottom + MAP.top },
    frames: outlines,
    boxes,
    wires,
    boxOf: folderOf,
    ways: {
      cols: columns,
      gaps: gapsOf(cols, everything.boxes, everything.frames),
      crossed: widths.map((_, c) => crossed[c] ?? []),
      wires: starts,
      lanes,
    },
    kept: { at: keptOf(placed, folders, col, y), left, widths, channels },
  };
}

function keptOf(
  placed: readonly { unit: Unit; col: number; y: number }[],
  folders: readonly Folder[],
  col: Int32Array,
  y: Float64Array,
): Kept["at"] {
  const at = new Map<string, { col: number; y: number }>();
  for (const p of placed) if (p.unit.frame) at.set(p.unit.id, { col: p.col, y: p.y });
  folders.forEach((folder, i) => at.set(folder.id, { col: col[i]!, y: y[i]! }));
  return at;
}

/** What stands apart begins with the project's own files and the tests, as in the approved screen. */
function rankOf(unit: Unit, folders: readonly Folder[]): number {
  if (unit.frame) return 2;
  const folder = folders[unit.boxes[0]!.at]!;
  return folder.kind === "tests" ? 1 : folder.path === "" && folder.kind === "folder" ? 0 : 2;
}

/** How many columns things without any use take, so that they look like the canvas and not a tower. */
function columnsFor(items: readonly Pick<Item, "span" | "h" | "was">[], input: MapInput): number {
  if (items.length === 0) return 0;
  const widest = Math.max(...items.map(({ span }) => span));
  const was = Math.max(0, ...items.map(({ was, span }) => (was ? was.col + span : 0)));
  if (was > 0) return Math.max(widest, was);
  const area = items.reduce((sum, { span, h }) => sum + span * (h + BOX.gap), 0);
  const column = BOX.widths[0] + CHANNEL.least;
  const wide = Math.sqrt((area * (input.room.w / Math.max(1, input.room.h))) / column);
  const all = items.reduce((sum, { span }) => sum + span, 0);
  return Math.max(widest, Math.min(all, Math.ceil(wide)));
}

/** A way of folders as it fits: its first and its last folder stay (docs/extension.md 12.6). */
export function shortenPath(path: string, width: number, char: number = CHAR.name): string {
  if (textWidth(path, char) <= width) return path;
  const parts = path.split("/");
  const last = parts[parts.length - 1]!;
  for (let keep = parts.length - 2; keep > 0; keep--) {
    const cut = `${parts.slice(0, keep).join("/")}/…/${last}`;
    if (textWidth(cut, char) <= width) return cut;
  }
  const end = `…/${last}`;
  if (parts.length > 1 && textWidth(end, char) <= width) return end;
  return shorten(last, width, char);
}

/** The buses as lines: one from the first end to the last, and the other ends straight to it. */
function drawn(
  routes: Routes,
  cols: readonly { x: number; w: number }[],
  channels: readonly number[],
): { wires: Wire[]; starts: number[]; lanes: Layout["ways"]["lanes"] } {
  const wires: Wire[] = [];
  const starts: number[] = [];
  const lanes: Layout["ways"]["lanes"] = cols.map(() => []);
  const passes: Routes["passes"][] = cols.map(() => []);
  for (const pass of routes.passes) passes[pass.col]!.push(pass);
  const buses: Routes["buses"][] = cols.map(() => []);
  for (const bus of routes.buses) buses[bus.channel]!.push(bus);
  cols.forEach(({ x: left, w }, c) => {
    starts.push(wires.length);
    const start = left + w;
    const end = cols[c + 1]?.x ?? start + channels[c]!;
    for (const { y, from, to } of passes[c]!)
      wires.push({
        points: [
          { x: left, y },
          { x: start, y },
        ],
        from,
        to,
      });
    const more = Math.max(1, (routes.lanes[c] ?? 0) - 1);
    const step = Math.min(CHANNEL.step, (channels[c]! - CHANNEL.first - CHANNEL.hot) / more);
    for (const bus of buses[c]!) {
      const { from, to, top, bottom } = bus;
      if (bus.lane < 0) {
        if (bus.right.length === 0) continue;
        const points = [
          { x: start, y: top },
          { x: end, y: top },
        ];
        wires.push({ points, from, to });
        continue;
      }
      const x = start + CHANNEL.first + bus.lane * step;
      lanes[c]!.push({ x, top, bottom });
      // Its highest and its lowest end are the two ends of one line, and each other end joins it.
      let first: Point | null = null;
      let last: Point | null = null;
      for (const [list, side] of [
        [bus.left, start],
        [bus.right, end],
      ] as const)
        for (const { y } of list) {
          const point = { x: side, y };
          if (!first && y === top) first = point;
          else if (!last && y === bottom) last = point;
          else wires.push({ points: [point, { x, y }], from, to });
        }
      if (first && last)
        wires.push({ points: [first, { x, y: top }, { x, y: bottom }, last], from, to });
    }
  });
  starts.push(wires.length);
  return { wires, starts, lanes };
}
