// Lines at right angles in the channels between columns (docs/desktop.md section 12.3). A line
// leaves its box at the side, turns in a channel, and crosses a further column only where nothing
// stands. Lines share their way when they lead from the same boxes to the same boxes; two that share
// a way for another reason would say that a folder uses one it does not.
import { CHANNEL } from "./sizes.ts";

/** Where a line ends at a box: the right side of its column or the left one, as the way needs. */
export interface Port {
  col: number;
  y: number;
}

/** What a column leaves free for lines: from top to bottom, the last one without an end. */
export type Gaps = readonly (readonly [number, number])[];

/** One line down a channel with the ends that join it from the left and from the right. */
export interface Bus {
  channel: number;
  /** The ends at the left: a port, or a line that crosses the column there. */
  left: End[];
  right: End[];
  /** The ports it joins: each of `from` with each of `to`. */
  from: readonly number[];
  to: readonly number[];
  top: number;
  bottom: number;
  /** Which place in the channel; -1 when it runs straight through. */
  lane: number;
}

export interface End {
  y: number;
  /** The port, or -1 for a line that crosses the column. */
  port: number;
  /** The crossing, null for a port. */
  pass: Pass | null;
}

/** A line across a column, between the channels at its sides. */
export interface Pass {
  col: number;
  y: number;
  from: readonly number[];
  to: readonly number[];
}

export interface Routes {
  buses: Bus[];
  passes: Pass[];
  /** For each channel how many lanes it has. */
  lanes: number[];
}

/** The clear space between a crossing line and a box, and between two crossing lines. */
const CLEAR = 6;
const PITCH = 5;
/** Two ends this near at one side of a channel and the other look like one line. */
const SAME = 4;

/** The free place for a crossing nearest to the stretch from `a` to `b`. */
function crossing(gaps: Gaps, used: number[], a: number, b: number): number {
  const low = Math.min(a, b);
  const high = Math.max(a, b);
  const away = (y: number) => (y < low ? low - y : y > high ? y - high : 0);
  let best = NaN;
  let cost = Infinity;
  const tryAt = (y: number, extra: number) => {
    const c = away(y) + Math.abs(y - a) / 1000 + extra;
    if (c < cost) {
      cost = c;
      best = y;
    }
  };
  // The gaps are sorted: the walk goes out from the nearest one and ends where none can be nearer.
  let start = 0;
  let end = gaps.length;
  while (start < end) {
    const middle = (start + end) >> 1;
    if (gaps[middle]![1] < low) start = middle + 1;
    else end = middle;
  }
  const look = (i: number): boolean => {
    const gap = gaps[i];
    if (!gap) return false;
    const from = a + Math.ceil(gap[0] + CLEAR - a);
    const to = a + Math.floor(gap[1] - CLEAR - a);
    if (to < from) return true;
    const near = Math.min(to, Math.max(from, a < from ? from : a > to ? to : a));
    if (away(near) > cost) return false;
    const free = (y: number) => {
      let lo = 0;
      let hi = used.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (used[mid]! <= y - PITCH) lo = mid + 1;
        else hi = mid;
      }
      return !(used[lo]! < y + PITCH);
    };
    let found = false;
    for (let step = 0; !found && step < 400; step++) {
      const up = near - step * PITCH;
      const down = near + step * PITCH;
      if (up < from && down > to) break;
      if (down <= to && free(down)) {
        tryAt(down, 0);
        found = true;
      }
      if (step > 0 && up >= from && free(up)) {
        tryAt(up, 0);
        found = true;
      }
    }
    // A full gap is shared before a line goes far around.
    if (!found) tryAt(near, 60);
    return true;
  };
  for (let i = start; look(i); i++);
  for (let i = start - 1; look(i); i--);
  let at = 0;
  while (at < used.length && used[at]! < best) at++;
  used.splice(at, 0, best);
  return best;
}

/**
 * Where a line still has to go: the ports of `list` from `at` on, which are sorted by their column.
 * What is left after a channel is the end of the same list, so nothing is copied on the way, and
 * `keys` has a number for each such end by which equal ones are found.
 */
interface Rest {
  list: readonly number[];
  keys: Float64Array;
  at: number;
}

function restOf(list: readonly number[]): Rest {
  const keys = new Float64Array(list.length + 1);
  let a = 0x811c9dc5;
  let b = 0x1b873593;
  for (let i = list.length - 1; i >= 0; i--) {
    a = Math.imul(a ^ list[i]!, 0x01000193) ^ (a >>> 13);
    b = Math.imul(b ^ (list[i]! + 0x9e37), 0x85ebca6b) ^ (b >>> 15);
    keys[i] = (a >>> 0) * 0x200000 + ((b >>> 0) & 0x1fffff);
  }
  return { list, keys, at: 0 };
}

const alike = (a: Rest, b: Rest): boolean => {
  if (a.list === b.list) return a.at === b.at;
  if (a.list.length - a.at !== b.list.length - b.at) return false;
  for (let i = a.at, j = b.at; i < a.list.length; i++, j++)
    if (a.list[i] !== b.list[j]) return false;
  return true;
};

/** The entry of `map` for the same rest, or a new one. */
function same<T extends { to: Rest }>(map: Map<number, T[]>, to: Rest, make: () => T): T {
  const key = to.keys[to.at]!;
  let list = map.get(key);
  if (!list) map.set(key, (list = []));
  let one = list.find((other) => alike(other.to, to));
  if (!one) list.push((one = make()));
  return one;
}

const join = (a: readonly number[], b: readonly number[]): readonly number[] =>
  a === b ? a : [...new Set([...a, ...b])];

/**
 * The ways of `links` between `ports`. `gaps` are the free parts of each column, `used` the lines
 * that cross it already; new ones keep away from them and are added.
 */
export function route(
  ports: readonly Port[],
  links: readonly (readonly [number, number])[],
  gaps: readonly Gaps[],
  used: number[][] = gaps.map(() => []),
): Routes {
  const targets = new Map<number, number[]>();
  for (const [a, b] of links) {
    const [from, to] = ports[a]!.col <= ports[b]!.col ? [a, b] : [b, a];
    const list = targets.get(from);
    if (list) list.push(to);
    else targets.set(from, [to]);
  }
  const starts: number[][] = gaps.map(() => []);
  const rests = new Map<number, Rest>();
  for (const [from, list] of targets) {
    list.sort((a, b) => ports[a]!.col - ports[b]!.col || a - b);
    rests.set(from, restOf(list));
    starts[ports[from]!.col]!.push(from);
  }
  const buses: Bus[] = [];
  const passes: Pass[] = [];
  let arriving: { pass: Pass; to: Rest }[] = [];
  for (let c = 0; c < gaps.length; c++) {
    interface Group {
      to: Rest;
      from: readonly number[];
      left: End[];
    }
    const groups: Group[] = [];
    const known = new Map<number, Group[]>();
    const enter = (end: End, from: readonly number[], to: Rest) => {
      const group = same(known, to, () => {
        const made: Group = { to, from, left: [] };
        groups.push(made);
        return made;
      });
      group.left.push(end);
      group.from = join(group.from, from);
    };
    for (const port of starts[c]!.sort((a, b) => ports[a]!.y - ports[b]!.y || a - b))
      enter({ y: ports[port]!.y, port, pass: null }, [port], rests.get(port)!);
    for (const { pass, to } of arriving) enter({ y: pass.y, port: -1, pass }, pass.from, to);

    interface Ahead {
      to: Rest;
      from: readonly number[];
      buses: Bus[];
    }
    const ahead: Ahead[] = [];
    const further = new Map<number, Ahead[]>();
    for (const { left, from, to } of groups) {
      const right: End[] = [];
      let at = to.at;
      for (; at < to.list.length && ports[to.list[at]!]!.col <= c + 1; at++) {
        const port = to.list[at]!;
        const { col, y } = ports[port]!;
        (col === c ? left : right).push({ y, port, pass: null });
      }
      const all = to.at === 0 ? to.list : to.list.slice(to.at);
      const bus: Bus = { channel: c, left, right, from, to: all, top: 0, bottom: 0, lane: -1 };
      buses.push(bus);
      if (at === to.list.length) continue;
      const rest = { ...to, at };
      const one = same(further, rest, () => {
        const made: Ahead = { to: rest, from, buses: [] };
        ahead.push(made);
        return made;
      });
      one.from = join(one.from, from);
      one.buses.push(bus);
    }
    arriving = [];
    for (const { to, from, buses: into } of ahead) {
      let a = 0;
      let count = 0;
      for (const { left } of into)
        for (const { y } of left) {
          a += y;
          count++;
        }
      const list = to.list.slice(to.at);
      const b = list.reduce((sum, port) => sum + ports[port]!.y, 0) / list.length;
      // Whole pixels from one of its ends, or a line that runs straight on would have a small step.
      const first = into[0]!.left[0]!.y;
      const middle = first + Math.round(a / count - first);
      const y = crossing(gaps[c + 1]!, used[c + 1]!, middle, b);
      const pass: Pass = { col: c + 1, y, from, to: list };
      passes.push(pass);
      arriving.push({ pass, to });
      for (const bus of into) bus.right.push({ y, port: -1, pass });
    }
  }
  for (const bus of buses) {
    bus.top = Infinity;
    bus.bottom = -Infinity;
    for (const list of [bus.left, bus.right])
      for (const { y } of list) {
        if (y < bus.top) bus.top = y;
        if (y > bus.bottom) bus.bottom = y;
      }
  }
  return { buses, passes, lanes: lanesOf(buses, gaps.length) };
}

/**
 * Gives each line in a channel its lane. A line whose left end is at the height of another's right
 * end turns before it, or the two would look like one.
 */
function lanesOf(buses: readonly Bus[], channels: number): number[] {
  const byChannel: Bus[][] = Array.from({ length: channels }, () => []);
  for (const bus of buses)
    if (bus.bottom > bus.top || bus.right.length === 0) byChannel[bus.channel]!.push(bus);
  return byChannel.map((list) => {
    const n = list.length;
    if (n === 0) return 0;
    const rights: { y: number; bus: number }[] = [];
    for (let i = 0; i < n; i++) for (const { y } of list[i]!.right) rights.push({ y, bus: i });
    rights.sort((a, b) => a.y - b.y);
    const after: Set<number>[] = list.map(() => new Set());
    const wait = new Int32Array(n);
    list.forEach((bus, i) => {
      for (const { y } of bus.left) {
        let lo = 0;
        let hi = rights.length;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (rights[mid]!.y <= y - SAME) lo = mid + 1;
          else hi = mid;
        }
        for (; lo < rights.length && rights[lo]!.y < y + SAME; lo++) {
          const other = rights[lo]!.bus;
          if (other !== i && !after[i]!.has(other)) {
            after[i]!.add(other);
            wait[other]!++;
          }
        }
      }
    });
    const least = new Int32Array(n);
    const lanes: { top: number; bottom: number }[][] = [];
    // Short lines first, each after those it has to turn behind. Where some wait for each other in
    // a circle, one of them goes ahead: there two ends at one height cannot be avoided.
    const rank = list
      .map((_, i) => i)
      .sort((a, b) => {
        const [x, z] = [list[a]!, list[b]!];
        return x.bottom - x.top - (z.bottom - z.top) || x.top - z.top;
      });
    const done = new Uint8Array(n);
    const ready = rank.filter((i) => wait[i] === 0);
    let circle = 0;
    for (let taken = 0; taken < n; taken++) {
      let i = ready.shift();
      if (i === undefined) {
        while (done[rank[circle]!]) circle++;
        i = rank[circle]!;
      }
      done[i] = 1;
      const bus = list[i]!;
      let lane = Math.min(least[i]!, CHANNEL.lanes - 1);
      const lies = (at: number) =>
        lanes[at]?.some((o) => o.top < bus.bottom + CLEAR && bus.top < o.bottom + CLEAR);
      while (lane < CHANNEL.lanes - 1 && lies(lane)) lane++;
      bus.lane = lane;
      (lanes[lane] ??= []).push({ top: bus.top, bottom: bus.bottom });
      for (const other of after[i]!) {
        least[other] = Math.max(least[other]!, lane + 1);
        if (--wait[other]! === 0 && !done[other]) ready.push(other);
      }
    }
    return lanes.length;
  });
}

/** The way from port `a` to port `b` through the buses, as the places where it turns. */
export function wayOf(
  routes: Routes,
  ports: readonly Port[],
  a: number,
  b: number,
): { bus: Bus; from: number; to: number }[] {
  const [start, end] = ports[a]!.col <= ports[b]!.col ? [a, b] : [b, a];
  const out: { bus: Bus; from: number; to: number }[] = [];
  let at: End | null = { y: ports[start]!.y, port: start, pass: null };
  while (at) {
    const here: End = at;
    const bus = routes.buses.find(
      (one) =>
        one.to.includes(end) &&
        one.left.some((e) => (here.pass ? e.pass === here.pass : e.port === start)),
    );
    if (!bus) break;
    const last =
      bus.right.find((e) => e.port === end) ??
      (ports[end]!.col === bus.channel ? bus.left.find((e) => e.port === end) : undefined);
    const next = last ?? bus.right.find((e) => e.pass?.to.includes(end));
    if (!next) break;
    out.push({ bus, from: here.y, to: next.y });
    at = last ? null : next;
  }
  return out;
}
