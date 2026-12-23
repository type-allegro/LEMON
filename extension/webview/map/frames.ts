// Where the boxes stand when the dashed boxes of two open folders or modules would cover each other
// (docs/extension.md section 12.6, "Grouping boxes"). The layers of the map are rows, and a frame
// spans every row from its first box to its last, so what is not in the frame needs a place beside
// it. Each open folder or module therefore gets a column of its own over the rows it spans; where
// the columns do not fit beside each other, they stand in bands, one under the other.

/** A box, or an open folder or module with what it holds. */
export interface FrameUnit<B> {
  key: string;
  /** The box; null for a frame. */
  block: B | null;
  children: FrameUnit<B>[];
  /** Where it stands across the map when each layer is one row: the order from left to right. */
  center: number;
  /** Its first layer. */
  layer: number;
}

/** One row of the map: boxes of one layer, and the frames that begin over it and end under it. */
export interface FrameRow<B> {
  layer: number;
  blocks: B[];
  /** The most frames, one in another, whose first row this is; and whose last row it is. */
  heads: number;
  tails: number;
}

export interface FramePlaces<B> {
  rows: FrameRow<B>[];
  /** The left side of each box, from the left side of the outermost frame or box. */
  xs: Map<B, number>;
  width: number;
}

interface Sized {
  key: string;
  layer: number;
  w: number;
}

/** The boxes as a tree of frames: `frameOf` is the frame a box or frame stands in, null for none. */
export function frameTree<B extends Sized>(
  blocks: readonly B[],
  frameOf: (key: string) => string | null,
  centerOf: (block: B) => number,
): FrameUnit<B>[] {
  const top: FrameUnit<B>[] = [];
  const frames = new Map<string, FrameUnit<B>>();
  const listOf = (frame: string | null): FrameUnit<B>[] => {
    if (frame === null) return top;
    const known = frames.get(frame);
    if (known) return known.children;
    const unit: FrameUnit<B> = { key: frame, block: null, children: [], center: 0, layer: 0 };
    frames.set(frame, unit);
    listOf(frameOf(frame)).push(unit);
    return unit.children;
  };
  for (const b of blocks) {
    listOf(frameOf(b.key)).push({
      key: b.key,
      block: b,
      children: [],
      center: centerOf(b),
      layer: b.layer,
    });
  }
  const settle = (unit: FrameUnit<B>): { sum: number; count: number } => {
    if (unit.block) return { sum: unit.center, count: 1 };
    const all = unit.children.map(settle);
    const sum = all.reduce((s, x) => s + x.sum, 0);
    const count = all.reduce((s, x) => s + x.count, 0);
    unit.center = sum / count;
    unit.layer = Math.min(...unit.children.map((c) => c.layer));
    return { sum, count };
  };
  top.forEach(settle);
  return top;
}

const across = <B>(a: FrameUnit<B>, b: FrameUnit<B>) =>
  a.center - b.center || a.key.localeCompare(b.key);

/** The rows of `units`, with at most `most` boxes of one frame beside each other in a row. */
function rowsOf<B extends Sized>(units: readonly FrameUnit<B>[], most: number) {
  const byLayer = new Map<number, B[][]>();
  const collect = (list: readonly FrameUnit<B>[]) => {
    const own = new Map<number, B[]>();
    for (const u of [...list].sort(across)) {
      if (!u.block) collect(u.children);
      else own.set(u.block.layer, [...(own.get(u.block.layer) ?? []), u.block]);
    }
    for (const [layer, blocks] of own) {
      const count = Math.ceil(blocks.length / most);
      const rows = byLayer.get(layer) ?? [];
      byLayer.set(layer, rows);
      // As even as the number of rows allows.
      for (let i = 0; i < count; i++) {
        const cut = blocks.slice(
          Math.round((i * blocks.length) / count),
          Math.round(((i + 1) * blocks.length) / count),
        );
        rows[i] = [...(rows[i] ?? []), ...cut];
      }
    }
  };
  collect(units);
  const rows = [...byLayer.keys()]
    .sort((a, b) => a - b)
    .flatMap((layer) => byLayer.get(layer)!.map((blocks) => ({ layer, blocks })));
  const rowOf = new Map<B, number>();
  rows.forEach((r, i) => r.blocks.forEach((b) => rowOf.set(b, i)));
  return { rows, rowOf };
}

/**
 * The columns of `units` over their rows: from left to right in their order, `gap` apart, two beside
 * each other wherever they share a row. Each stands in the middle of the room its neighbours leave it.
 */
function columnsOf<B extends Sized>(
  units: readonly FrameUnit<B>[],
  rowOf: ReadonlyMap<B, number>,
  gap: number,
  pad: number,
  least = 0,
): { width: number; xs: Map<B, number>; first: number; last: number } {
  const placed = [...units].sort(across).map((u) => {
    if (u.block) {
      const row = rowOf.get(u.block)!;
      return { w: u.block.w, first: row, last: row, inset: 0, xs: new Map([[u.block, 0]]) };
    }
    const inner = columnsOf(u.children, rowOf, gap, pad);
    return { ...inner, w: inner.width + pad * 2, inset: pad };
  });
  type Placed = (typeof placed)[number];
  const share = (a: Placed, b: Placed) => a.first <= b.last && b.first <= a.last;
  const left: number[] = [];
  placed.forEach((u, i) => {
    left[i] = 0;
    for (let j = 0; j < i; j++)
      if (share(u, placed[j]!)) left[i] = Math.max(left[i]!, left[j]! + placed[j]!.w + gap);
  });
  const width = Math.max(least, ...placed.map((u, i) => left[i]! + u.w));
  const right: number[] = [];
  for (let i = placed.length - 1; i >= 0; i--) {
    let edge = width;
    for (let j = i + 1; j < placed.length; j++)
      if (share(placed[i]!, placed[j]!)) edge = Math.min(edge, right[j]! - gap);
    right[i] = edge - placed[i]!.w;
  }
  const xs = new Map<B, number>();
  placed.forEach((u, i) => {
    // The middle of two places that both keep the gaps keeps them too.
    const x = Math.floor((left[i]! + right[i]!) / 2) + u.inset;
    for (const [b, at] of u.xs) xs.set(b, x + at);
  });
  return {
    width,
    xs,
    first: Math.min(...placed.map((u) => u.first)),
    last: Math.max(...placed.map((u) => u.last)),
  };
}

const mostBeside = <B extends Sized>(units: readonly FrameUnit<B>[]): number => {
  const count = new Map<number, number>();
  for (const u of units) if (u.block) count.set(u.block.layer, (count.get(u.block.layer) ?? 0) + 1);
  return Math.max(1, ...count.values(), ...units.map((u) => mostBeside(u.children)));
};

/**
 * The places of `units` within `room`, `gap` apart, a frame `pad` wider than its boxes on each side: one set of columns with as many boxes beside each other as
 * fit; else bands of them, in flow order, one under the other. A frame too wide for the room by
 * itself has its own bands inside it.
 */
export function placeFrames<B extends Sized>(
  units: readonly FrameUnit<B>[],
  room: number,
  gap: number,
  pad: number,
): FramePlaces<B> {
  type Part = { rows: { layer: number; blocks: B[] }[]; xs: Map<B, number>; width: number };
  const beside = (list: readonly FrameUnit<B>[], within: number): Part | null => {
    for (let most = mostBeside(list); most >= 1; most--) {
      const { rows, rowOf } = rowsOf(list, most);
      const at = columnsOf(list, rowOf, gap, pad);
      if (at.width > within) continue;
      // The gaps widen, up to three times the least, where the room allows it.
      for (const wide of [gap * 3, gap * 2, gap * 1.5]) {
        const spread = columnsOf(list, rowOf, Math.floor(wide), pad);
        if (spread.width <= within) return { rows, xs: spread.xs, width: spread.width };
      }
      return { rows, xs: at.xs, width: at.width };
    }
    return null;
  };
  const fits = (list: readonly FrameUnit<B>[], within: number) =>
    columnsOf(list, rowsOf(list, 1).rowOf, gap, pad).width <= within;
  const place = (list: readonly FrameUnit<B>[], within: number): Part => {
    const whole = beside(list, within);
    if (whole) return whole;
    const bands: FrameUnit<B>[][] = [];
    for (const u of [...list].sort((a, b) => a.layer - b.layer || across(a, b))) {
      const band = bands[bands.length - 1];
      if (band && fits([...band, u], within)) band.push(u);
      else bands.push([u]);
    }
    const parts = bands.map((band): Part => {
      const part = beside(band, within);
      if (part) return part;
      const only = band[0]!;
      if (only.block)
        return {
          rows: [{ layer: only.block.layer, blocks: [only.block] }],
          xs: new Map([[only.block, 0]]),
          width: only.block.w,
        };
      const inner = place(only.children, within - pad * 2);
      return {
        rows: inner.rows,
        xs: new Map([...inner.xs].map(([b, x]) => [b, x + pad])),
        width: inner.width + pad * 2,
      };
    });
    const width = Math.max(...parts.map((p) => p.width));
    const xs = new Map<B, number>();
    for (const p of parts)
      for (const [b, x] of p.xs) xs.set(b, x + Math.floor((width - p.width) / 2));
    return { rows: parts.flatMap((p) => p.rows), xs, width };
  };

  const { rows, xs, width } = place(units, room);
  const rowOf = new Map<B, number>();
  rows.forEach((r, i) => r.blocks.forEach((b) => rowOf.set(b, i)));
  const heads = rows.map(() => 0);
  const tails = rows.map(() => 0);
  // Frames one in another that begin over the same row each need their own line of room over it.
  const walk = (
    unit: FrameUnit<B>,
  ): { first: number; last: number; over: number; under: number } => {
    if (unit.block) {
      const row = rowOf.get(unit.block)!;
      return { first: row, last: row, over: 0, under: 0 };
    }
    const inner = unit.children.map(walk);
    const first = Math.min(...inner.map((c) => c.first));
    const last = Math.max(...inner.map((c) => c.last));
    const over = 1 + Math.max(0, ...inner.filter((c) => c.first === first).map((c) => c.over));
    const under = 1 + Math.max(0, ...inner.filter((c) => c.last === last).map((c) => c.under));
    heads[first] = Math.max(heads[first]!, over);
    tails[last] = Math.max(tails[last]!, under);
    return { first, last, over, under };
  };
  units.forEach(walk);
  return {
    rows: rows.map((r, i) => ({ ...r, heads: heads[i]!, tails: tails[i]! })),
    xs,
    width,
  };
}
