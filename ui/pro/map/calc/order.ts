// Which column a box stands in and where in it (docs/desktop.md section 12.3): from the entry points
// at the left to what they use at the right. What the extension's map proved is kept: components,
// the longest way from an entry point, and the order in a column by the middle of the neighbours.

export interface Item {
  /** Breaks every tie, so that the same graph always gives the same map. */
  key: string;
  /** How many columns it covers. */
  span: number;
  h: number;
  entry: boolean;
  /** Where it stood before, null for a new one. */
  was: { col: number; y: number } | null;
}

/** `from` uses `to`; `fromY` and `toY` are where the line leaves and enters, from the item's top. */
export interface Link {
  from: number;
  to: number;
  weight: number;
  fromY: number;
  toY: number;
}

export interface Packed {
  col: number[];
  y: number[];
  cols: number;
  h: number;
}

export interface PackOptions {
  gap: number;
  /** The first place from the top in each column. */
  top: (col: number) => number;
  /** A column is not made higher than this if another one has room. */
  high: number;
}

/** Tarjan's algorithm without recursion: the component of each item. */
export function components(n: number, next: readonly (readonly number[])[]): Int32Array {
  const index = new Int32Array(n).fill(-1);
  const low = new Int32Array(n);
  const comp = new Int32Array(n).fill(-1);
  const at = new Int32Array(n);
  const stack: number[] = [];
  let count = 0;
  let found = 0;
  for (let start = 0; start < n; start++) {
    if (index[start] !== -1) continue;
    const work = [start];
    index[start] = low[start] = count++;
    stack.push(start);
    while (work.length > 0) {
      const v = work[work.length - 1]!;
      const list = next[v]!;
      if (at[v]! < list.length) {
        const w = list[at[v]!++]!;
        if (index[w] === -1) {
          index[w] = low[w] = count++;
          stack.push(w);
          work.push(w);
        } else if (comp[w] === -1) low[v] = Math.min(low[v]!, index[w]!);
        continue;
      }
      work.pop();
      const up = work[work.length - 1];
      if (up !== undefined) low[up] = Math.min(low[up]!, low[v]!);
      if (low[v] !== index[v]) continue;
      for (;;) {
        const w = stack.pop()!;
        comp[w] = found;
        if (w === v) break;
      }
      found++;
    }
  }
  return comp;
}

/**
 * The links that run from left to right. Folders that use each other in a circle have no first one:
 * of such a circle those come first that use more than they are used, entry points before others,
 * and the few links against that order are left out of the columns, not out of the picture.
 */
function forward(items: readonly Item[], links: readonly Link[]): Link[] {
  const n = items.length;
  const next: number[][] = items.map(() => []);
  for (const { from, to } of links) next[from]!.push(to);
  const comp = components(n, next);
  const size = new Map<number, number>();
  for (const c of comp) size.set(c, (size.get(c) ?? 0) + 1);
  const place = new Int32Array(n);
  const inner = links.filter((l) => comp[l.from] === comp[l.to]);
  const out = new Float64Array(n);
  const into = new Float64Array(n);
  const beside: Link[][] = items.map(() => []);
  for (const link of inner) {
    out[link.from]! += link.weight;
    into[link.to]! += link.weight;
    beside[link.from]!.push(link);
    beside[link.to]!.push(link);
  }
  const members = new Map<number, number[]>();
  for (let v = 0; v < n; v++) {
    const c = comp[v]!;
    if (size.get(c)! < 2) continue;
    const list = members.get(c);
    if (list) list.push(v);
    else members.set(c, [v]);
  }
  for (const list of members.values()) {
    const left = new Set(list.sort((a, b) => (items[a]!.key < items[b]!.key ? -1 : 1)));
    let at = 0;
    while (left.size > 0) {
      let best = -1;
      let score = -Infinity;
      for (const v of left) {
        const s = (items[v]!.entry ? 1e9 : 0) + (into[v] === 0 ? 1e6 : 0) + out[v]! - into[v]!;
        if (s > score) {
          score = s;
          best = v;
        }
      }
      left.delete(best);
      place[best] = at++;
      for (const link of beside[best]!) {
        if (link.from === best) into[link.to]! -= link.weight;
        else out[link.from]! -= link.weight;
      }
    }
  }
  return links.filter((l) => comp[l.from] !== comp[l.to] || place[l.from]! < place[l.to]!);
}

/**
 * The first column of each item: right of everything that uses it. An item that nothing uses and
 * that is no entry point stands just before the first thing it uses, not at the far left. What
 * stood somewhere stays in its column whatever uses it now (12.3, a stable map): the new ones are
 * sorted in around it, and only a map without earlier places is sorted as a whole.
 */
export function columnsOf(
  items: readonly Item[],
  links: readonly Link[],
): { col: number[]; next: number[][] } {
  const ahead = forward(items, links).filter(
    ({ from, to }) => !items[from]!.was || !items[to]!.was,
  );
  const n = items.length;
  const next: number[][] = items.map(() => []);
  const wait = new Int32Array(n);
  for (const { from, to } of ahead) {
    next[from]!.push(to);
    wait[to]!++;
  }
  const isRoot = items.map((_, v) => wait[v] === 0);
  const col = items.map((item) => item.was?.col ?? 0);
  const least = new Int32Array(n);
  const order: number[] = [];
  for (let v = 0; v < n; v++) if (wait[v] === 0) order.push(v);
  for (let i = 0; i < order.length; i++) {
    const v = order[i]!;
    if (!items[v]!.was) col[v] = least[v]!;
    for (const w of next[v]!) {
      least[w] = Math.max(least[w]!, col[v]! + items[v]!.span);
      if (--wait[w]! === 0) order.push(w);
    }
  }
  for (let v = 0; v < n; v++) {
    if (!isRoot[v] || items[v]!.entry || items[v]!.was || next[v]!.length === 0) continue;
    const first = Math.min(...next[v]!.map((w) => col[w]!));
    col[v] = Math.max(col[v]!, first - items[v]!.span);
  }
  return { col, next };
}

interface Side {
  other: number;
  weight: number;
  /** The place of the other's line end minus this one's, from both tops. */
  shift: number;
}

/** The places of `items` in columns, none on another, those that use each other near each other. */
export function pack(items: readonly Item[], links: readonly Link[], options: PackOptions): Packed {
  const n = items.length;
  if (n === 0) return { col: [], y: [], cols: 0, h: 0 };
  const first = columnsOf(items, links);
  const sides: Side[][] = items.map(() => []);
  // Frames use each other in many places. The middle of all of them pulls as they do together, so
  // each pair of items counts once however many links it has.
  const pairs = new Map<number, { weight: number; sum: number }>();
  // A folder used in a hundred places does not pull a hundred times as much as one used in one.
  const pulls = Float64Array.from(links, ({ weight }) => 1 + Math.log2(weight));
  links.forEach(({ from, to, fromY, toY }, i) => {
    const key = from * n + to;
    let pair = pairs.get(key);
    if (!pair) pairs.set(key, (pair = { weight: 0, sum: 0 }));
    pair.weight += pulls[i]!;
    pair.sum += pulls[i]! * (toY - fromY);
  });
  for (const [key, { weight, sum }] of pairs) {
    const from = Math.floor(key / n);
    const to = key % n;
    sides[from]!.push({ other: to, weight, shift: sum / weight });
    sides[to]!.push({ other: from, weight, shift: -sum / weight });
  }
  const keep = items.some((item) => item.was);
  let hint: (number | null)[] = items.map((item) => item.was?.y ?? null);
  let best: Packed | null = null;
  let least = Infinity;
  // Each round orders the columns by the places of the round before; the best of them stays.
  for (let round = 0; round < (keep ? 1 : 4); round++) {
    const placed = place(items, first.col, first.next, sides, hint, options);
    settle(items, placed, sides, options);
    let cost = placed.h * 2;
    links.forEach(({ from, to, fromY, toY }, i) => {
      cost +=
        Math.abs(placed.y[from]! + fromY - placed.y[to]! - toY) * pulls[i]! +
        Math.abs(placed.col[from]! - placed.col[to]!) * 20;
    });
    if (cost < least - 0.5) {
      least = cost;
      best = placed;
    }
    hint = placed.y.map((y, v) => pull(v, placed.y, sides) ?? y);
  }
  return best!;
}

/** Where the lines of an item would be straight: the middle of its neighbours, null without any. */
function pull(v: number, y: readonly (number | null)[], sides: readonly Side[][]): number | null {
  let sum = 0;
  let total = 0;
  for (const { other, weight, shift } of sides[v]!) {
    const at = y[other];
    if (at === null || at === undefined) continue;
    sum += (at + shift) * weight;
    total += weight;
  }
  return total === 0 ? null : sum / total;
}

/**
 * Places for things one under the other, each as near as can be to where it wants to be: those that
 * would lie on each other stand around the middle of their wishes.
 */
function centre(wish: readonly number[], h: readonly number[]): number[] {
  const runs: { from: number; at: number; sum: number; h: number; n: number }[] = [];
  wish.forEach((at, i) => {
    let run = { from: i, at, sum: at, h: h[i]!, n: 1 };
    for (let last = runs[runs.length - 1]; last && run.at < last.at + last.h;) {
      runs.pop();
      const sum = last.sum + run.sum - last.h * run.n;
      const n = last.n + run.n;
      run = { from: last.from, at: sum / n, sum, h: last.h + run.h, n };
      last = runs[runs.length - 1];
    }
    runs.push(run);
  });
  const out: number[] = [];
  runs.forEach((run, r) => {
    let at = run.at;
    for (let i = run.from; i < (runs[r + 1]?.from ?? wish.length); i++) {
      out.push(at);
      at += h[i]!;
    }
  });
  return out;
}

function place(
  items: readonly Item[],
  first: readonly number[],
  next: readonly (readonly number[])[],
  sides: readonly Side[][],
  hint: readonly (number | null)[],
  options: PackOptions,
): Packed {
  const { gap, top, high } = options;
  const n = items.length;
  const col = [...first];
  const y: (number | null)[] = items.map(() => null);
  /** The lowest used place of each column, with the gap below it. */
  const floor: number[] = [];
  const floorAt = (c: number, span: number) => {
    let at = 0;
    for (let i = c; i < c + span; i++) at = Math.max(at, floor[i] ?? top(i));
    return at;
  };
  const put = (v: number, at: number) => {
    y[v] = at;
    for (let i = col[v]!; i < col[v]! + items[v]!.span; i++)
      floor[i] = Math.max(floor[i] ?? top(i), at + items[v]!.h + gap);
  };
  // What stood somewhere stays, or moves down as far as something over it grew.
  const known = items.map((_, v) => v).filter((v) => items[v]!.was);
  known.sort(
    (a, b) => items[a]!.was!.y - items[b]!.was!.y || (items[a]!.key < items[b]!.key ? -1 : 1),
  );
  for (const v of known) put(v, Math.max(items[v]!.was!.y, floorAt(col[v]!, items[v]!.span)));

  const waiting: number[][] = [];
  /** An item that moves to the right takes along what it uses, so that the direction stays. */
  const enter = (v: number, c: number) => {
    const todo: [number, number][] = [[v, c]];
    for (let step = todo.pop(); step; step = todo.pop()) {
      const [w, at] = step;
      col[w] = at;
      (waiting[at] ??= []).push(w);
      for (const u of next[w]!)
        if (!items[u]!.was && col[u]! < at + items[w]!.span) todo.push([u, at + items[w]!.span]);
    }
  };
  for (let v = 0; v < n; v++) if (!items[v]!.was) (waiting[col[v]!] ??= []).push(v);
  for (let c = 0; c < waiting.length; c++) {
    // One that moved on is still named in the column it left.
    const batch = waiting[c]?.filter((v, i, all) => col[v] === c && all.indexOf(v) === i);
    if (!batch) continue;
    const want = new Map<number, number>();
    for (const v of batch) want.set(v, hint[v] ?? pull(v, y, sides) ?? Infinity);
    batch.sort((a, b) => compare(want.get(a)!, want.get(b)!) || byKey(items[a]!, items[b]!));
    // Those that want nearly the same place stand in the order of their names, as in the tree.
    for (let from = 0, to; from < batch.length; from = to) {
      const least = want.get(batch[from]!)!;
      for (to = from + 1; to < batch.length && want.get(batch[to]!)! - least < NEAR;) to++;
      const near = batch.slice(from, to).sort((a, b) => byKey(items[a]!, items[b]!));
      batch.splice(from, near.length, ...near);
    }
    const here: number[] = [];
    let used = 0;
    for (const v of batch) {
      const { h, span } = items[v]!;
      const from = floorAt(c, span);
      const full = (from > top(c) || here.length > 0) && from + used + h > high;
      // The next column to the right keeps the direction of use, unless what it uses stays put.
      if (full && next[v]!.every((w) => !items[w]!.was || col[w]! > c + span)) {
        enter(v, c + 1);
        continue;
      }
      here.push(v);
      used += h + gap;
    }
    const wish = here.map((v) => {
      const from = floorAt(c, items[v]!.span);
      return Math.max(from, Math.min(pull(v, y, sides) ?? from, high - items[v]!.h));
    });
    const at = centre(
      wish,
      here.map((v) => items[v]!.h + gap),
    );
    here.forEach((v, i) => put(v, Math.max(Math.round(at[i]!), floorAt(c, items[v]!.span))));
  }
  const cols = Math.max(...col.map((c, v) => c + items[v]!.span));
  const done = y as number[];
  return { col, y: done, cols, h: Math.max(...done.map((at, v) => at + items[v]!.h)) };
}

const compare = (a: number, b: number): number => (a === b ? 0 : a - b);
const byKey = (a: Item, b: Item): number => (a.key < b.key ? -1 : 1);
/** Less than the height of a small box with the gap below it: a line is hardly straighter for it. */
const NEAR = 64;

/** Moves each new item within the free room above and below it to where its lines run straight. */
function settle(
  items: readonly Item[],
  placed: Packed,
  sides: readonly Side[][],
  { gap, top }: PackOptions,
): void {
  const { col, y } = placed;
  const columns: number[][] = Array.from({ length: placed.cols }, () => []);
  for (let v = 0; v < items.length; v++)
    for (let c = col[v]!; c < col[v]! + items[v]!.span; c++) columns[c]!.push(v);
  for (const list of columns) list.sort((a, b) => y[a]! - y[b]!);
  const slot = columns.map((list) => new Map(list.map((v, i) => [v, i])));
  const order = items.map((_, v) => v).sort((a, b) => col[b]! - col[a]! || y[b]! - y[a]!);
  const bottom = placed.h;
  for (let round = 0; round < 3; round++) {
    for (const v of round % 2 === 0 ? order : [...order].reverse()) {
      if (items[v]!.was) continue;
      const wish = pull(v, y, sides);
      if (wish === null) continue;
      let low = 0;
      let high = bottom - items[v]!.h;
      for (let c = col[v]!; c < col[v]! + items[v]!.span; c++) {
        const list = columns[c]!;
        const i = slot[c]!.get(v)!;
        const above = list[i - 1];
        const below = list[i + 1];
        low = Math.max(low, above === undefined ? top(c) : y[above]! + items[above]!.h + gap);
        if (below !== undefined) high = Math.min(high, y[below]! - gap - items[v]!.h);
      }
      if (high >= low) y[v] = Math.round(Math.min(high, Math.max(low, wish)));
    }
  }
  placed.h = Math.max(...y.map((at, v) => at + items[v]!.h));
}

/**
 * The places of items nothing is said about but their size, in reading order: each in the column
 * that ends first, the leftmost of those alike. One that stood somewhere stays in its column.
 */
export function fill(
  items: readonly Pick<Item, "span" | "h" | "was">[],
  cols: number,
  options: Pick<PackOptions, "gap" | "top">,
): Packed {
  const floor = Array.from({ length: cols }, (_, c) => options.top(c));
  const col: number[] = [];
  const y: number[] = [];
  const order = items.map((_, v) => v);
  // Those that stay come first, so that a new one goes where there is room and moves nobody.
  if (items.some((item) => item.was))
    order.sort((a, b) => Number(!items[a]!.was) - Number(!items[b]!.was) || byPlace(a, b));
  function byPlace(a: number, b: number): number {
    const [x, z] = [items[a]!.was, items[b]!.was];
    return x && z ? x.y - z.y || x.col - z.col : a - b;
  }
  for (const v of order) {
    const { span, h, was } = items[v]!;
    let at = -1;
    let from = Infinity;
    for (let c = 0; c + span <= cols; c++) {
      if (was && c !== Math.min(was.col, cols - span)) continue;
      let low = 0;
      for (let i = c; i < c + span; i++) low = Math.max(low, floor[i]!);
      if (low < from) {
        from = low;
        at = c;
      }
    }
    col[v] = at;
    y[v] = was ? Math.max(from, was.y) : from;
    for (let i = at; i < at + span; i++) floor[i] = y[v]! + h + options.gap;
  }
  const h = items.reduce((max, item, v) => Math.max(max, y[v]! + item.h), 0);
  return { col, y, cols: items.length === 0 ? 0 : cols, h };
}
