// Deterministic flow-order layout for the Project Map (docs/extension.md section 12.6, P1 & P6).
// Pure: no DOM, no randomness, no host mutation. The same FlowGraph and width always yield
// identical coordinates, in whatever order its nodes and edges come, and no two visible boxes
// ever overlap.
import type { FlowCluster, FlowEdge, FlowGraph, FlowNode } from "../../src/shared/flow";
import type { Coded } from "../../src/shared/journal";
import { frameTree, placeFrames } from "./frames";
import { shortPath } from "./names";

export interface PlacedNode {
  node: FlowNode;
  x: number;
  y: number;
  w: number;
  h: number;
  layer: number;
  unreached: boolean;
  /**
   * The text the box shows when it is not the node's name: an entry file's path, shortened in the
   * middle to fit the box (`shortPath`). The whole path is the box's tooltip and accessible name.
   */
  label?: string;
}

export interface PlacedGroup {
  node: FlowNode;
  x: number;
  y: number;
  w: number;
  h: number;
  isCluster: boolean;
  openedNote: Coded | null;
}

export interface PlacedEdge {
  /**
   * The line as drawn. In the tab, `from` and `to` are the boxes it joins (an entry file above its
   * cluster stands for its cluster, an open folder or module for a file inside it, section 12.6),
   * `count` is the sum of the graph edges it stands for and `kinds` their kinds; in the compact
   * layout it is the graph edge itself.
   */
  edge: FlowEdge;
  /**
   * The graph edges the line stands for, more than one where several join the same two boxes
   * (G8-DESIGN-2 N-P2-20: one line with their total, not a line with `1` for each); none for the
   * dotted line from an entry file into its cluster.
   */
  members: FlowEdge[];
  d: string;
  labelX: number;
  labelY: number;
  cycle: boolean;
  faint: boolean;
  isTestEdge: boolean;
}

export interface FullLayout {
  width: number;
  height: number;
  nodes: PlacedNode[];
  groups: PlacedGroup[];
  edges: PlacedEdge[];
  unreachedY: number | null;
  /** Visible node IDs in flow/layer order for Tab and arrow-key navigation (P5). */
  tabOrder: string[];
}

export interface CompactLayout {
  width: number;
  height: number;
  hideLabels: boolean;
  nodes: PlacedNode[];
  edges: PlacedEdge[];
  tabOrder: string[];
}

const PAD_X = 36;
const PAD_TOP = 28;
const PAD_BOTTOM = 72;
const GAP_X = 28;
const GAP_Y = 58;
/**
 * The widest gap between two layers when the layers spread down a canvas taller than the graph
 * (G8-DESIGN-2 P2-8: the bottom half of the canvas stayed empty under a graph of three layers).
 */
const GAP_Y_MAX = GAP_Y * 2;
/**
 * The gap and the widest gap where every row holds one box (G8-DESIGN-7 P2-6: in a narrow map the
 * gaps were as tall as the boxes, and four boxes needed a scroll bar). An arrow and its head, and
 * a line that turns between two rows (ROUTE_TURN on both sides), still have their room.
 */
const COLUMN_GAP_Y = 44;
const COLUMN_GAP_Y_MAX = GAP_Y;
/** The row of chips a node shows for imports it cannot draw (`2 imports not drawn`). */
const CHIP_ROW_H = 24;
/** How far below a box a line rerouted around other boxes turns, and how far above its target. */
const ROUTE_TURN = 14;
/** A channel this near to a line's port takes the port along. */
const ROUTE_KINK = 10;
/** A rerouted line keeps this far from the boxes it passes. */
const ROUTE_CLEAR = 10;
/** How far apart two lines that turn over the same box run (buildEdges). */
const TURN_STAGGER = 10;
const GROUP_PAD_X = 18;
const GROUP_PAD_TOP = 30;
const GROUP_PAD_BOTTOM = 16;
/**
 * The room a group's name takes over its box's top edge (`.lm-group-label`, 10 px above it, one line
 * high): the map keeps it inside the canvas, and the first view inside the view (G8-DESIGN-3
 * N3-P2-34: the name and dashed box of the top group stood cut at the canvas's top).
 */
export const GROUP_LABEL_ROOM = 14;
const CLUSTER_NOTE_BOTTOM = 34;
const LANE_GAP_X = 44;
/** What the dashed box of an open folder or module at the right keeps from the lane beside it. */
const GROUP_LANE_GAP = 26;
const LANE_GAP_Y = 24;
const UNREACHED_GAP = 40;
/** The gap under the row of entry points at the cluster level, before the first layer. */
const ENTRY_ROW_GAP = 44;
/** How far an arrow into a cluster keeps from the dotted line of its entry. */
const ENTRY_PORT_CLEAR = 18;
/**
 * The least distance between two lines that run down beside each other: far enough apart to read
 * as two lines, not as one channel (G8-DESIGN-3 and G8-DESIGN-4 N-P2-20: two lines 11 px apart).
 */
const LANE_SPACING = 22;
/** The height of an entry point above its cluster: one line, its path (`map-clusters-*.png`). */
const ENTRY_TOP_H = 40;
const ENTRY_TOP_GAP_X = 16;
/** The width of a character of a node's title (13px, semibold), as the layout estimates it. */
const TITLE_CHAR_W = 7.5;
/** A box's padding, border, icon and the gap after it, around its title. */
const TITLE_CHROME = 44;
/** The `Entry` chip beside the title of an entry file at module and file level. */
const ENTRY_CHIP_W = 62;
const ENTRY_MAX_W = 320;

/** Width threshold below which the mini map hides node text labels (section 12.8, P6). */
export const COMPACT_LABEL_MIN_WIDTH = 200;

/**
 * An entry file above its cluster (section 12.6): the cluster level pulls a cluster's entry files
 * out of it, and the map draws each above its cluster with a dotted line into it.
 */
export function isTopEntry(graph: Pick<FlowGraph, "level">, n: FlowNode): boolean {
  return (
    graph.level === "cluster" &&
    n.level === "file" &&
    n.entry !== null &&
    n.parent !== null &&
    n.parent.startsWith("c:")
  );
}

/**
 * The title of each entry file: its path, shortened in the middle to the widest box an entry has,
 * keeping the part that tells it apart from the other entry points of the map (P1-16: six entries
 * `packages/<name>/index.js` stay `packages/app/index.js`, `packages/api/index.js`, …).
 */
function entryLabels(graph: FlowGraph): Map<string, string> {
  const entries = graph.nodes.filter((n) => n.level === "file" && n.entry !== null && !n.open);
  const paths = entries.map((n) => n.path);
  const labels = new Map<string, string>();
  for (const n of entries) {
    const chip = isTopEntry(graph, n) ? 0 : ENTRY_CHIP_W;
    const max = Math.floor((ENTRY_MAX_W - TITLE_CHROME - chip) / TITLE_CHAR_W);
    labels.set(n.id, shortPath(n.path, max, paths));
  }
  return labels;
}

function nodeSize(node: FlowNode, label?: string, topEntry = false): { w: number; h: number } {
  if (node.level === "tests") {
    const rows = Math.min(3, node.tests?.length ?? 0);
    return { w: 184, h: Math.max(96, 56 + rows * 20) };
  }
  if (node.level === "other") return { w: 184, h: 92 };
  if (topEntry) {
    const text = label ?? node.path;
    const w = Math.max(180, Math.min(ENTRY_MAX_W, TITLE_CHROME + text.length * TITLE_CHAR_W));
    return { w: Math.round(w), h: ENTRY_TOP_H };
  }
  // A package or built-in module (`Show external`) has its name only: one line, as an entry above
  // its cluster.
  if (node.level === "external") {
    const w = Math.max(150, Math.min(280, TITLE_CHROME + 16 + node.name.length * TITLE_CHAR_W));
    return { w: Math.round(w), h: ENTRY_TOP_H };
  }
  // The chip of imports a node cannot draw is part of the graph, not an overlay: its row is part of
  // the box, so the box and the group around it make room for it (G8-DESIGN-2 N-P2-22).
  const chips = node.unresolved > 0 ? CHIP_ROW_H : 0;
  if (node.level === "file" || node.level === "asset") {
    const text = node.entry ? (label ?? node.path) : node.name;
    const chrome = node.entry ? TITLE_CHROME + ENTRY_CHIP_W : 92;
    const max = node.entry ? ENTRY_MAX_W : 264;
    const w = Math.max(204, Math.min(max, chrome + text.length * TITLE_CHAR_W));
    const h = node.entry ? 68 : 74;
    return { w: Math.round(w), h: h + chips };
  }
  if (node.level === "cluster") {
    const w = Math.max(244, Math.min(308, 114 + node.name.length * 7.2));
    return { w: Math.round(w), h: 82 + chips };
  }
  const w = Math.max(232, Math.min(300, 108 + node.name.length * 7.2));
  return { w: Math.round(w), h: 92 + chips };
}

/**
 * How wide the label of a group box is (`report · 1 module · 1 file` over its top left corner), as
 * the layout estimates it: its codicon, padding and gaps, its path and the counts after it. An
 * arrow into a box of the group ends beside it, not under it (G8-DESIGN-2 N-P2-31).
 */
function groupLabelWidth(node: FlowNode): number {
  const meta = `${node.modules} modules · ${node.files} files`;
  const text = `${node.path || node.name} · ${node.modules > 0 ? meta : `${node.files} files`}`;
  return Math.round(12 + 16 + 5 + text.length * 7.2);
}

/** Hangul, kana and CJK letters: wide in a label. */
const WIDE = /[\u1100-\u11ff\u3040-\u30ff\u3130-\u318f\u4e00-\u9fff\uac00-\ud7af]/;

/** How wide `text` is in a group label, as the layout estimates it: a wide (CJK) letter is 12 px. */
function labelTextWidth(text: string): number {
  let w = 0;
  for (const ch of text) w += WIDE.test(ch) ? 12 : 7.2;
  return w;
}

/**
 * The path a group's label shows over a box `width` wide, beside its counts `meta` (`3 modules ·
 * 3 files`): whole when the label fits inside the box, else shortened in the middle so that its
 * last folder stays (`src/…/inputs`); the label's tooltip has the whole path. The label sits 10 px
 * from the box's left edge and keeps 10 px from its right edge; its codicon, padding and gaps take
 * 38 px.
 */
export function groupLabelPath(path: string, meta: string, width: number): string {
  const room = width - 20 - 38 - labelTextWidth(` · ${meta}`);
  if (labelTextWidth(path) <= room) return path;
  return shortPath(path, Math.max(1, Math.floor(room / 7.2)));
}

/** Finds nodes not reachable from any entry point when the graph has entry points. */
function findUnreached(graph: FlowGraph, visibleIds: Set<string>): Set<string> {
  const entryNodes = graph.nodes.filter((n) => !n.open && n.entry !== null && visibleIds.has(n.id));
  if (entryNodes.length === 0) return new Set();
  const adj = new Map<string, string[]>();
  for (const e of graph.edges) {
    const list = adj.get(e.from) ?? [];
    list.push(e.to);
    adj.set(e.from, list);
  }
  // Also connect pulled cluster entries to their parent cluster or children.
  for (const n of graph.nodes) {
    if (n.entry && n.parent && n.parent.startsWith("c:")) {
      const list = adj.get(n.id) ?? [];
      list.push(n.parent);
      adj.set(n.id, list);
    }
  }
  const childrenOf = new Map<string, string[]>();
  for (const n of graph.nodes) {
    if (n.parent) {
      const list = childrenOf.get(n.parent) ?? [];
      list.push(n.id);
      childrenOf.set(n.parent, list);
    }
  }

  const reached = new Set<string>();
  const queue: string[] = entryNodes.map((n) => n.id);
  for (const id of queue) reached.add(id);
  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const next of adj.get(cur) ?? []) {
      if (!reached.has(next)) {
        reached.add(next);
        queue.push(next);
      }
      // Traversing into an open container reaches its children.
      for (const child of childrenOf.get(next) ?? []) {
        if (!reached.has(child)) {
          reached.add(child);
          queue.push(child);
        }
      }
    }
  }

  const unreached = new Set<string>();
  for (const id of visibleIds) {
    if (!reached.has(id)) unreached.add(id);
  }
  return unreached;
}

interface LayoutBlock {
  key: string;
  layer: number;
  unreached: boolean;
  w: number;
  h: number;
  /** Child nodes with coordinates relative to block's (0, 0). */
  items: { node: FlowNode; rx: number; ry: number; w: number; h: number }[];
  /** Optional open cluster group relative to block's (0, 0). */
  clusterGroup?: { node: FlowNode; w: number; h: number; openedNote: Coded | null };
  /** All leaf node IDs inside this block. */
  memberIds: string[];
  parentId: string | null;
  /**
   * The cluster's entry files (section 12.6), drawn side by side in the row of entry points at the
   * top of the map, over the block's column, with their labels.
   */
  tops: { node: FlowNode; rx: number; ry: number; w: number; h: number; label: string }[];
}

function buildEdgePath(
  from: PlacedNode,
  to: PlacedNode,
  fromPortX: number,
  toPortX: number,
  cycle: boolean,
  isTestEdge: boolean,
): { d: string; labelX: number; labelY: number } {
  const sameRow = Math.abs(from.y - to.y) < 12;
  if (cycle || (sameRow && !isTestEdge)) {
    // Curved arc above/between nodes in the same layer or backward cycle edge.
    const sx = from.x + from.w / 2;
    const tx = to.x + to.w / 2;
    if (sameRow) {
      const right = tx >= sx;
      const x1 = right ? from.x + from.w : from.x;
      const x2 = right ? to.x : to.x + to.w;
      const y1 = from.y + from.h / 2;
      const y2 = to.y + to.h / 2;
      const bend = right ? -22 : 22;
      const mx = (x1 + x2) / 2;
      const my = (y1 + y2) / 2 + bend;
      return {
        d: `M${Math.round(x1)} ${Math.round(y1)} Q${Math.round(mx)} ${Math.round(my)} ${Math.round(x2)} ${Math.round(y2)}`,
        labelX: mx,
        labelY: (y1 + y2) / 2 + bend * 0.55,
      };
    }
    // Backward edge (bottom to top): curve cleanly around the right side.
    const x1 = from.x + from.w;
    const y1 = from.y + from.h / 2;
    const x2 = to.x + to.w;
    const y2 = to.y + to.h / 2;
    const cx = Math.max(x1, x2) + 38;
    const my = (y1 + y2) / 2;
    return {
      d: `M${Math.round(x1)} ${Math.round(y1)} C${Math.round(cx)} ${Math.round(y1)}, ${Math.round(cx)} ${Math.round(y2)}, ${Math.round(x2)} ${Math.round(y2)}`,
      labelX: cx - 4,
      labelY: my,
    };
  }

  if (isTestEdge) {
    // Test lane sits to the right: horizontal/curved connection from left side of test node.
    const x1 = from.x;
    const y1 = from.y + from.h / 2;
    const x2 = to.x + to.w;
    const y2 = to.y + to.h / 2;
    const cx = (x1 + x2) / 2;
    return {
      d: `M${Math.round(x1)} ${Math.round(y1)} C${Math.round(cx)} ${Math.round(y1)}, ${Math.round(cx)} ${Math.round(y2)}, ${Math.round(x2)} ${Math.round(y2)}`,
      labelX: cx,
      labelY: (y1 + y2) / 2,
    };
  }

  // Standard top-to-bottom flow edge.
  const x1 = fromPortX;
  const y1 = from.y + from.h;
  const x2 = toPortX;
  const y2 = to.y;
  if (Math.abs(x1 - x2) < 4) {
    return {
      d: `M${Math.round(x1)} ${Math.round(y1)} V${Math.round(y2)}`,
      labelX: x1,
      labelY: (y1 + y2) / 2,
    };
  }
  const dy = Math.max(18, (y2 - y1) * 0.5);
  return {
    d: `M${Math.round(x1)} ${Math.round(y1)} C${Math.round(x1)} ${Math.round(y1 + dy)}, ${Math.round(x2)} ${Math.round(y2 - dy)}, ${Math.round(x2)} ${Math.round(y2)}`,
    labelX: (x1 + x2) / 2,
    labelY: (y1 + y2) / 2,
  };
}

/** What the tab's edges need besides the boxes (`buildEdges`). */
interface EdgeContext {
  /** Each entry file drawn above its cluster, by ID: the cluster's ID (section 12.6). */
  attached: ReadonlyMap<string, string>;
  /** The parent of a node or group, by ID. */
  parentOf: (id: string) => string | null;
  /** The entry boxes drawn above a cluster, by the cluster's ID. */
  topsOf: ReadonlyMap<string, readonly PlacedNode[]>;
  /** Where a line rerouted around other boxes may run. */
  limits: { left: number; right: number };
}

const KIND_ORDER: readonly FlowEdge["kinds"][number][] = [
  "import",
  "require",
  "export",
  "dynamic",
  "use",
  "mod",
  "go",
];

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A stretch of a vertical channel a rerouted line runs down, from y1 to y2. */
interface Lane {
  x: number;
  y1: number;
  y2: number;
}

/** Where `n` ports stand along the free stretches of an edge from `lo` to `hi`, left to right. */
function spreadPorts(
  n: number,
  lo: number,
  hi: number,
  blocked: readonly [number, number][],
): number[] {
  const free: [number, number][] = [];
  let cursor = lo;
  for (const [a, b] of [...blocked].sort((p, q) => p[0] - q[0])) {
    if (a > cursor) free.push([cursor, Math.min(a, hi)]);
    cursor = Math.max(cursor, b);
    if (cursor >= hi) break;
  }
  if (cursor < hi) free.push([cursor, hi]);
  const usable = free.filter(([a, b]) => b > a);
  const total = usable.reduce((sum, [a, b]) => sum + (b - a), 0);
  if (total < 8) {
    return Array.from({ length: n }, (_, i) => lo + ((i + 1) / (n + 1)) * (hi - lo));
  }
  // Each free stretch takes its share of the ports by its length, and spreads them inside it: a
  // port is never on the edge of what is kept free. Counted along the free stretches as one, the
  // one arrow into a cluster ended at the edge of its entry's dotted line, a line beside a line
  // (G8-DESIGN-4 N-P2-20).
  const share = usable.map(([a, b]) => (n * (b - a)) / total);
  const counts = share.map(Math.floor);
  let left = n - counts.reduce((sum, c) => sum + c, 0);
  for (const i of share
    .map((v, i) => ({ rest: v - counts[i]!, i }))
    .sort((p, q) => q.rest - p.rest || p.i - q.i)
    .map((p) => p.i)) {
    if (left <= 0) break;
    counts[i]!++;
    left--;
  }
  return usable.flatMap(([a, b], i) =>
    Array.from({ length: counts[i]! }, (_, j) => a + ((j + 1) / (counts[i]! + 1)) * (b - a)),
  );
}

/** Points along the straight segments of `route`, about every 4 px. */
function polylinePoints(route: readonly { x: number; y: number }[]): { x: number; y: number }[] {
  const out: { x: number; y: number }[] = [];
  for (let i = 1; i < route.length; i++) {
    const a = route[i - 1]!;
    const b = route[i]!;
    const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 4));
    for (let k = 0; k <= n; k++) {
      out.push({ x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n });
    }
  }
  return out;
}

/** True when a sampled point of a line lies inside `box` (its edges excluded). */
function crosses(points: readonly { x: number; y: number }[], box: Box): boolean {
  return points.some(
    (p) => p.x > box.x + 1 && p.x < box.x + box.w - 1 && p.y > box.y + 1 && p.y < box.y + box.h - 1,
  );
}

/**
 * A line from `start` (the bottom of a box) down to `end` (the top of another) that passes none of
 * `obstacles`: down to a turn under its box, along to a lane between the boxes, down that lane, and
 * along a turn over its target (no lower than `lastTurn`), which it enters from above; each turn
 * keeps `turn` from the boxes over and under it, and the lane `spacing` from those `taken`.
 * `margins` are channels beside all the boxes. The lane nearest the straight way is chosen; null when every lane is blocked.
 */
function routeAround(
  start: { x: number; y: number },
  end: { x: number; y: number },
  obstacles: readonly Box[],
  limits: { left: number; right: number },
  lastTurn: number,
  taken: readonly Lane[] = [],
  prefer: number | null = null,
  {
    turn = ROUTE_TURN,
    spacing = LANE_SPACING,
    margins = [],
  }: { turn?: number; spacing?: number; margins?: readonly number[] } = {},
): { x: number; y: number }[] | null {
  const near = obstacles.filter((o) => o.y + o.h > start.y && o.y < end.y);
  const clearV = (x: number, ya: number, yb: number) =>
    near.every(
      (o) =>
        !(
          x > o.x - ROUTE_CLEAR / 2 &&
          x < o.x + o.w + ROUTE_CLEAR / 2 &&
          yb > o.y &&
          ya < o.y + o.h
        ),
    );
  // A channel another line already runs down is not shared: two lines one on the other read as
  // one, with two counts on it (G8-DESIGN-3 N-P2-20).
  const freeLane = (x: number, ya: number, yb: number) =>
    taken.every((l) => Math.abs(l.x - x) >= spacing || yb <= l.y1 || ya >= l.y2);
  const clearH = (y: number, xa: number, xb: number) => {
    const [l, r] = xa < xb ? [xa, xb] : [xb, xa];
    return near.every(
      (o) =>
        !(y > o.y - ROUTE_CLEAR / 2 && y < o.y + o.h + ROUTE_CLEAR / 2 && r > o.x && l < o.x + o.w),
    );
  };
  const firstTurns = [
    start.y + turn,
    ...near.map((o) => o.y + o.h + turn).filter((y) => y > start.y + turn),
  ]
    .filter((y) => y < end.y - 8)
    .sort((a, b) => a - b)
    .slice(0, 4);
  const lastTurns = [lastTurn, ...near.map((o) => o.y - turn).filter((y) => y < lastTurn)]
    .filter((y) => y > start.y + 8)
    .sort((a, b) => b - a)
    .slice(0, 4);
  const cost = (x: number) => Math.abs(x - start.x) + Math.abs(x - end.x);
  const sides = near.flatMap((o) => [
    Math.round(o.x - ROUTE_CLEAR),
    Math.round(o.x + o.w + ROUTE_CLEAR),
  ]);
  // Beside each channel, the ones a line or two further out, for when it is taken.
  const outward = (x: number) => [1, 2, 3].flatMap((k) => [x - k * spacing, x + k * spacing]);
  const lanes = [
    ...new Set([
      Math.round(start.x),
      Math.round(end.x),
      ...sides,
      ...[Math.round(start.x), Math.round(end.x), ...sides].flatMap(outward),
      ...margins,
    ]),
  ]
    .filter((x) => x >= limits.left && x <= limits.right)
    .sort((a, b) => Number(b === prefer) - Number(a === prefer) || cost(a) - cost(b) || a - b);
  for (const yA of firstTurns) {
    if (!clearV(start.x, start.y, yA)) break;
    for (const yB of lastTurns) {
      if (yB <= yA || !clearV(end.x, yB, end.y)) continue;
      for (const lane of lanes) {
        if (
          clearH(yA, start.x, lane) &&
          clearV(lane, yA, yB) &&
          freeLane(lane, yA, yB) &&
          clearH(yB, lane, end.x)
        ) {
          // A port a few pixels beside the channel moves over it: no turn aside at the box.
          const from =
            Math.abs(lane - start.x) < ROUTE_KINK && clearV(lane, start.y, yA) ? lane : start.x;
          const to = Math.abs(lane - end.x) < ROUTE_KINK && clearV(lane, yB, end.y) ? lane : end.x;
          return [
            { x: from, y: start.y },
            { x: from, y: yA },
            { x: lane, y: yA },
            { x: lane, y: yB },
            { x: to, y: yB },
            { x: to, y: end.y },
          ];
        }
      }
    }
  }
  return null;
}

/**
 * The edges of the tab as drawn (section 12.6). An entry file above its cluster stands for its
 * cluster at both ends of an edge: its imports leave from the cluster's box, and imports of it from
 * other clusters end on the cluster's box (G8-DESIGN-2 P2-8, promoted to P1: an arrow into the
 * entry box read as a chain `billing → notify/index.js → notify`); the entry is joined to its
 * cluster by one dotted line without a count, whatever imports run between the two. An open folder
 * or module stands for a box inside it, its face file or else its top left box, so no arrow ends on
 * a group's dashed border and label (N-P2-31). The edges between the same two boxes are one line
 * with their total count (N-P2-20). An arrow into a box ends beside the entry boxes above it and
 * the labels of the groups around it, and a line that would pass behind a box or through a group it
 * does not belong to runs around them (P2-8: `cli → core` crossed the group of `report`). Without
 * `ctx` (the compact layout of the sidebar view and the mini map, which keeps its own drawing),
 * `buildCompactEdges`.
 */
function buildEdges(
  graph: FlowGraph,
  placedById: Map<string, PlacedNode>,
  groupById: Map<string, PlacedGroup>,
  ctx?: EdgeContext,
): PlacedEdge[] {
  if (!ctx) return buildCompactEdges(graph, placedById);
  const { attached, parentOf, topsOf, limits } = ctx;
  const ancestors = (id: string): string[] => {
    const out: string[] = [];
    const seen = new Set<string>();
    let cur = parentOf(id);
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      out.push(cur);
      cur = parentOf(cur);
    }
    return out;
  };
  const resolveAnchor = (id: string): PlacedNode | null => {
    const direct = placedById.get(id);
    if (direct) return direct;
    const grp = groupById.get(id);
    if (!grp) return null;
    return { node: grp.node, x: grp.x, y: grp.y, w: grp.w, h: grp.h, layer: 0, unreached: false };
  };
  // An open folder or module stands for a box inside it: its face file, else its top left box.
  const inner = (groupId: string): string | null => {
    const grp = groupById.get(groupId)!;
    const face = grp.node.face ? placedById.get(`f:${grp.node.face}`) : undefined;
    if (face && ancestors(face.node.id).includes(groupId)) return face.node.id;
    let best: PlacedNode | null = null;
    for (const p of placedById.values()) {
      if (!ancestors(p.node.id).includes(groupId)) continue;
      if (!best || p.y < best.y || (p.y === best.y && p.x < best.x)) best = p;
    }
    return best?.node.id ?? null;
  };
  const fromAnchor = (id: string) => attached.get(id) ?? id;
  const toAnchor = (id: string): string | null => {
    const anchor = attached.get(id) ?? id;
    const grp = groupById.get(anchor);
    return grp && !grp.isCluster ? inner(anchor) : anchor;
  };

  // One line per pair of boxes; an entry and its own cluster (or two entries of one cluster) have
  // only the dotted line.
  const joined = new Map<string, { from: string; to: string; members: FlowEdge[] }>();
  for (const e of graph.edges) {
    const from = fromAnchor(e.from);
    const to = toAnchor(e.to);
    if (to === null || from === to) continue;
    const key = `${from}->${to}`;
    const line = joined.get(key);
    if (line) line.members.push(e);
    else joined.set(key, { from, to, members: [e] });
  }
  const lines = [...joined.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([, line]) => {
      const from = resolveAnchor(line.from);
      const to = resolveAnchor(line.to);
      if (!from || !to) return [];
      const members = line.members.sort((a, b) =>
        `${a.from}->${a.to}`.localeCompare(`${b.from}->${b.to}`),
      );
      const edge: FlowEdge = {
        from: line.from,
        to: line.to,
        kinds: KIND_ORDER.filter((k) => members.some((m) => m.kinds.includes(k))),
        count: members.reduce((sum, m) => sum + m.count, 0),
        typeOnly: members.every((m) => m.typeOnly),
        cfg: members.some((m) => m.cfg),
      };
      const isTestEdge = from.node.level === "tests" || to.node.level === "tests";
      return [{ edge, members, from, to, isTestEdge }];
    });

  // Where the dotted line from each entry file enters its cluster's top (map-clusters-*.png):
  // straight under the entry where the two overlap, else the nearer part of the cluster's top.
  const dotted = new Map<string, { x1: number; x2: number }>();
  for (const [entry, cluster] of attached) {
    const from = resolveAnchor(entry);
    const to = resolveAnchor(cluster);
    if (!from || !to) continue;
    const lo = Math.max(from.x, to.x) + 12;
    const hi = Math.min(from.x + from.w, to.x + to.w) - 12;
    const c = from.x + from.w / 2;
    if (lo <= hi) {
      const x = Math.round(Math.min(hi, Math.max(lo, c)));
      dotted.set(entry, { x1: x, x2: x });
    } else {
      const x1 = Math.round(c);
      dotted.set(entry, {
        x1,
        x2: Math.round(Math.min(to.x + to.w - 12, Math.max(to.x + 12, x1))),
      });
    }
  }

  // Ports: the lines leaving a box spread over its bottom in the order of their targets, those
  // entering it over the free stretches of its top in the order of their sources, clear of where
  // the dotted lines of its entries come in. The tests lane's lines leave from its side and take no
  // port.
  const center = (b: PlacedNode) => b.x + b.w / 2;
  const fromPort = new Map<(typeof lines)[number], number>();
  const toPort = new Map<(typeof lines)[number], number>();
  const flow = lines.filter((l) => !l.isTestEdge);
  for (const id of new Set(flow.map((l) => l.edge.from))) {
    const out = flow
      .filter((l) => l.edge.from === id)
      .sort((a, b) => center(a.to) - center(b.to) || a.edge.to.localeCompare(b.edge.to));
    const box = out[0]!.from;
    out.forEach((l, i) => fromPort.set(l, box.x + ((i + 1) / (out.length + 1)) * box.w));
  }
  for (const id of new Set(flow.map((l) => l.edge.to))) {
    const inc = flow
      .filter((l) => l.edge.to === id)
      .sort((a, b) => center(a.from) - center(b.from) || a.edge.from.localeCompare(b.edge.from));
    const box = inc[0]!.to;
    const blocked: [number, number][] = [];
    for (const top of topsOf.get(id) ?? []) {
      const at = dotted.get(top.node.id);
      if (at) blocked.push([at.x2 - ENTRY_PORT_CLEAR, at.x2 + ENTRY_PORT_CLEAR]);
    }
    for (const gid of ancestors(id)) {
      const grp = groupById.get(gid);
      if (!grp || grp.y + 10 > box.y) continue;
      blocked.push([grp.x + 4, grp.x + 16 + groupLabelWidth(grp.node)]);
    }
    const ports = spreadPorts(inc.length, box.x + 10, box.x + box.w - 10, blocked);
    inc.forEach((l, i) => toPort.set(l, ports[i]!));
  }

  // What a line must not pass: every other box, and every group that holds neither of its ends
  // (with its label over the top border).
  const placedList = [...placedById.values()];
  const groupList = [...groupById.values()];
  const obstaclesFor = (from: string, to: string): Box[] => {
    const around = new Set([from, to, ...ancestors(from), ...ancestors(to)]);
    return [
      ...placedList.filter((p) => !around.has(p.node.id)),
      ...groupList
        .filter((g) => !around.has(g.node.id))
        .map((g) => ({ x: g.x, y: g.y - 10, w: g.w, h: g.h + 10 })),
    ];
  };
  const taken: Lane[] = [];
  /** `route` drawn with rounded turns, its channel taken from later lines. */
  const routed = (route: { x: number; y: number }[]) => {
    taken.push({ x: route[2]!.x, y1: route[2]!.y, y2: route[3]!.y });
    return {
      d: roundedPath(route, 6),
      labelX: route[2]!.x,
      labelY: (route[2]!.y + route[3]!.y) / 2,
    };
  };

  // The dotted lines from the row of entry points down into their clusters, around the boxes of
  // the layers they pass.
  const dottedLines: PlacedEdge[] = [];
  for (const [entry, cluster] of attached) {
    const from = resolveAnchor(entry);
    const to = resolveAnchor(cluster);
    const at = dotted.get(entry);
    if (!from || !to || !at) continue;
    const y1 = Math.round(from.y + from.h);
    const y2 = Math.round(to.y);
    let geom: { d: string; labelX: number; labelY: number } =
      at.x1 === at.x2
        ? { d: `M${at.x1} ${y1} V${y2}`, labelX: at.x1, labelY: Math.round((y1 + y2) / 2) }
        : {
            d: `M${at.x1} ${y1} C${at.x1} ${Math.round((y1 + y2) / 2)}, ${at.x2} ${Math.round((y1 + y2) / 2)}, ${at.x2} ${y2}`,
            labelX: (at.x1 + at.x2) / 2,
            labelY: Math.round((y1 + y2) / 2),
          };
    const obstacles = obstaclesFor(entry, cluster);
    if (obstacles.some((o) => crosses(flowEdgePoints(geom.d), o))) {
      const route = routeAround(
        { x: at.x1, y: y1 },
        { x: at.x2, y: y2 },
        obstacles,
        limits,
        y2 - ROUTE_TURN,
        taken,
        at.x2,
      );
      if (route) geom = routed(route);
    }
    dottedLines.push({
      edge: { from: entry, to: cluster, kinds: ["import"], count: 0, typeOnly: false, cfg: false },
      members: [],
      ...geom,
      cycle: false,
      faint: true,
      isTestEdge: false,
    });
  }

  // Boxes that import each other, through any number of others: their lines are a cycle (section
  // 12.6, "These modules import each other"). Two boxes of one row joined one way only are not:
  // drawn as a cycle, `core → io` read as a dotted hook (G8-DESIGN-4 N4-P2-12).
  const component = components(flow.map((l) => [l.edge.from, l.edge.to] as const));
  const out: PlacedEdge[] = [];
  const detours: { at: number; to: string; route: { x: number; y: number }[] }[] = [];
  for (const line of lines) {
    const { edge, members, from, to, isTestEdge } = line;
    const sameRow = !isTestEdge && Math.abs(from.y - to.y) < 12 && from.node.id !== to.node.id;
    const backward = !isTestEdge && from.y > to.y + 4;
    const cycle = (sameRow || backward) && component.get(edge.from) === component.get(edge.to);
    const fromPortX = fromPort.get(line) ?? center(from);
    const toPortX = toPort.get(line) ?? center(to);
    // Two boxes of one row with nothing between them and no import back: a short straight arrow
    // across the gap, as the rail's mini map draws `core → io` (`session-live-*.png`).
    let geom =
      (sameRow && !cycle ? sideBySide(from, to, placedById) : null) ??
      buildEdgePath(from, to, fromPortX, toPortX, sameRow || backward, isTestEdge);
    if (!sameRow && !backward && !isTestEdge) {
      const obstacles = obstaclesFor(edge.from, edge.to);
      if (obstacles.some((o) => crosses(flowEdgePoints(geom.d), o))) {
        const start = { x: Math.round(fromPortX), y: Math.round(from.y + from.h) };
        const end = { x: Math.round(toPortX), y: Math.round(to.y) };
        const route = routeAround(start, end, obstacles, limits, end.y - ROUTE_TURN, taken);
        if (route) {
          geom = routed(route);
          detours.push({ at: out.length, to: edge.to, route });
        }
      }
    }
    out.push({ edge, members, ...geom, cycle, faint: edge.typeOnly, isTestEdge });
  }

  // Lines that come around to one box along the same turn over it each turn at a height of their
  // own, the one from furthest out lowest, so they nest without crossing instead of running one on
  // the other into the box (G8-DESIGN-4 N-P2-20: three lines along one turn into `shared`).
  const bySide = new Map<string, typeof detours>();
  for (const d of detours) {
    const key = `${d.to}|${d.route[2]!.x < d.route[5]!.x ? "left" : "right"}|${d.route[3]!.y}`;
    bySide.set(key, [...(bySide.get(key) ?? []), d]);
  }
  for (const [key, group] of bySide) {
    if (group.length < 2) continue;
    const left = key.split("|")[1] === "left";
    group.sort((a, b) => (left ? a.route[2]!.x - b.route[2]!.x : b.route[2]!.x - a.route[2]!.x));
    group.forEach((d, rank) => {
      if (rank === 0) return;
      const y = d.route[3]!.y - rank * TURN_STAGGER;
      if (y <= d.route[1]!.y + 4) return;
      const route = d.route.map((p, i) => (i === 3 || i === 4 ? { x: p.x, y } : p));
      const line = out[d.at]!;
      const obstacles = obstaclesFor(line.edge.from, line.edge.to);
      if (obstacles.some((o) => crosses(polylinePoints(route), o))) return;
      out[d.at] = {
        ...line,
        d: roundedPath(route, 6),
        labelX: route[2]!.x,
        labelY: (route[2]!.y + route[3]!.y) / 2,
      };
    });
  }
  return [...out, ...dottedLines];
}

/**
 * The strongly connected components of a directed graph given by its edges (Tarjan): by node ID,
 * the index of its component. Two nodes of one component reach each other.
 */
function components(edges: readonly (readonly [string, string])[]): Map<string, number> {
  const next = new Map<string, string[]>();
  for (const [a, b] of edges) {
    const list = next.get(a);
    if (list) list.push(b);
    else next.set(a, [b]);
    if (!next.has(b)) next.set(b, []);
  }
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const out = new Map<string, number>();
  let counter = 0;
  let found = 0;
  const visit = (v: string) => {
    index.set(v, counter);
    low.set(v, counter);
    counter++;
    stack.push(v);
    onStack.add(v);
    for (const w of next.get(v) ?? []) {
      if (!index.has(w)) {
        visit(w);
        low.set(v, Math.min(low.get(v)!, low.get(w)!));
      } else if (onStack.has(w)) {
        low.set(v, Math.min(low.get(v)!, index.get(w)!));
      }
    }
    if (low.get(v) === index.get(v)) {
      for (;;) {
        const w = stack.pop()!;
        onStack.delete(w);
        out.set(w, found);
        if (w === v) break;
      }
      found++;
    }
  };
  for (const v of [...next.keys()].sort()) if (!index.has(v)) visit(v);
  return out;
}

/**
 * The edges of the compact layout (the sidebar view and the mini map), as they were before the
 * tab drew entry points above their clusters: every graph edge, plus a faint edge from each entry
 * file the cluster level pulls out of its cluster to that cluster when the graph has none.
 */
function buildCompactEdges(graph: FlowGraph, placedById: Map<string, PlacedNode>): PlacedEdge[] {
  const allEdges: { edge: FlowEdge; faint: boolean }[] = graph.edges.map((edge) => ({
    edge,
    faint: edge.typeOnly,
  }));
  if (graph.level === "cluster") {
    const existing = new Set(graph.edges.map((e) => `${e.from}->${e.to}`));
    for (const n of graph.nodes) {
      if (n.level === "file" && n.entry && n.parent && n.parent.startsWith("c:")) {
        const key = `${n.id}->${n.parent}`;
        if (!existing.has(key) && placedById.has(n.id) && placedById.has(n.parent)) {
          allEdges.push({
            edge: {
              from: n.id,
              to: n.parent,
              kinds: ["import"],
              count: 1,
              typeOnly: false,
              cfg: false,
            },
            faint: true,
          });
        }
      }
    }
  }
  const outCount = new Map<string, number>();
  const inCount = new Map<string, number>();
  for (const { edge } of allEdges) {
    outCount.set(edge.from, (outCount.get(edge.from) ?? 0) + 1);
    inCount.set(edge.to, (inCount.get(edge.to) ?? 0) + 1);
  }
  const outSeen = new Map<string, number>();
  const inSeen = new Map<string, number>();
  const out: PlacedEdge[] = [];
  for (const { edge, faint } of allEdges) {
    const from = placedById.get(edge.from);
    const to = placedById.get(edge.to);
    if (!from || !to) continue;
    const oTotal = outCount.get(edge.from) ?? 1;
    const oIdx = outSeen.get(edge.from) ?? 0;
    outSeen.set(edge.from, oIdx + 1);
    const iTotal = inCount.get(edge.to) ?? 1;
    const iIdx = inSeen.get(edge.to) ?? 0;
    inSeen.set(edge.to, iIdx + 1);
    const fromPortX = from.x + ((oIdx + 1) / (oTotal + 1)) * from.w;
    const toPortX = to.x + ((iIdx + 1) / (iTotal + 1)) * to.w;
    const isTestEdge = from.node.level === "tests" || to.node.level === "tests";
    const cycle =
      !isTestEdge &&
      (from.y > to.y + 4 || (Math.abs(from.y - to.y) < 12 && from.node.id !== to.node.id));
    const geom =
      sideBySide(from, to, placedById) ??
      buildEdgePath(from, to, fromPortX, toPortX, cycle, isTestEdge);
    out.push({ edge, members: [edge], ...geom, cycle, faint, isTestEdge });
  }
  return out;
}

/**
 * Two nodes of one row with nothing between them are joined by a straight arrow across the gap,
 * which the compact layout keeps wide enough to show it (G8-DESIGN-2 N-P2-7: `core → io` shrank to
 * an arrowhead between two touching boxes). Null for any other pair.
 */
function sideBySide(
  from: PlacedNode,
  to: PlacedNode,
  placedById: ReadonlyMap<string, PlacedNode>,
): { d: string; labelX: number; labelY: number } | null {
  if (from.y !== to.y || from.node.id === to.node.id) return null;
  const right = to.x >= from.x + from.w;
  const left = to.x + to.w <= from.x;
  if (!right && !left) return null;
  const x1 = right ? from.x + from.w : from.x;
  const x2 = right ? to.x : to.x + to.w;
  const [lo, hi] = x1 < x2 ? [x1, x2] : [x2, x1];
  for (const p of placedById.values()) {
    if (p === from || p === to || p.y !== from.y) continue;
    if (p.x < hi && p.x + p.w > lo) return null;
  }
  const y = Math.round(from.y + from.h / 2);
  return {
    d: `M${Math.round(x1)} ${y} H${Math.round(x2)}`,
    labelX: (x1 + x2) / 2,
    labelY: y,
  };
}

/** How `orderLayers` reads the items of a layer: blocks of boxes in the tab, nodes in the mini map. */
interface LayerOrder<T> {
  /** The parent among whose siblings an item moves. */
  parentOf(item: T): string | null;
  /** The start order among siblings, and the tie between equal barycenters. */
  keyOf(item: T): string;
  /** A module's face file: first among its siblings, and it keeps its slot. */
  isFace(item: T): boolean;
  /** The IDs of the nodes an item stands for; links between them are the item's own. */
  idsOf(item: T): readonly string[];
  /** By node ID: the nodes that use it, and the nodes it uses. */
  users: ReadonlyMap<string, readonly string[]>;
  used: ReadonlyMap<string, readonly string[]>;
  /** Writes where each node of a layer in this order stands, by ID. */
  place(layer: readonly T[], at: Map<string, number>): void;
}

/** By node ID, the nodes that use it and the nodes it uses; `anchor` maps where an edge leaves. */
function linksOf(
  edges: readonly FlowEdge[],
  anchor: (id: string) => string = (id) => id,
): { users: Map<string, string[]>; used: Map<string, string[]> } {
  const users = new Map<string, string[]>();
  const used = new Map<string, string[]>();
  const link = (links: Map<string, string[]>, key: string, other: string) => {
    const list = links.get(key);
    if (list) list.push(other);
    else links.set(key, [other]);
  };
  for (const e of edges) {
    const from = anchor(e.from);
    link(users, e.to, from);
    link(used, from, e.to);
  }
  return { users, used };
}

/**
 * The order within each layer (section 12.6), for the tab and the mini map alike. Each layer
 * starts with the siblings of one parent together, a module's face file first, then by key. Two
 * passes then order each run of siblings by the barycenter of its links: down, each layer by the
 * nodes of the layers above that use it; up, from the second layer from the bottom, each layer by
 * the nodes of the layers below that it uses, so an item moves toward what it uses. Each pass
 * reads only the layers it has ordered; ties go by key, and a face file or an item with no link
 * in the pass's direction keeps its slot. Barycenters are summed in order of position, so the
 * order the graph lists its edges in never changes the result.
 */
function orderLayers<T>(layers: readonly (readonly T[])[], spec: LayerOrder<T>): T[][] {
  const out = layers.map((layer) =>
    [...layer].sort((a, b) => {
      const pa = spec.parentOf(a) ?? "";
      const pb = spec.parentOf(b) ?? "";
      if (pa !== pb) return pa.localeCompare(pb);
      const aFace = spec.isFace(a);
      const bFace = spec.isFace(b);
      if (aFace !== bFace) return aFace ? -1 : 1;
      return spec.keyOf(a).localeCompare(spec.keyOf(b));
    }),
  );
  const barycenter = (
    item: T,
    links: ReadonlyMap<string, readonly string[]>,
    at: ReadonlyMap<string, number>,
  ): number | null => {
    const ids = spec.idsOf(item);
    const own = new Set(ids);
    const xs: number[] = [];
    for (const id of ids) {
      for (const other of links.get(id) ?? []) {
        if (own.has(other)) continue;
        const x = at.get(other);
        if (x !== undefined) xs.push(x);
      }
    }
    if (xs.length === 0) return null;
    xs.sort((a, b) => a - b);
    return xs.reduce((s, x) => s + x, 0) / xs.length;
  };
  const orderRuns = (
    layer: readonly T[],
    links: ReadonlyMap<string, readonly string[]>,
    at: ReadonlyMap<string, number>,
  ): T[] => {
    const ordered = layer.slice();
    let start = 0;
    while (start < layer.length) {
      let end = start + 1;
      while (end < layer.length && spec.parentOf(layer[end]!) === spec.parentOf(layer[start]!)) {
        end++;
      }
      const run = layer.slice(start, end);
      const bary = new Map(
        run.map((item) => [item, spec.isFace(item) ? null : barycenter(item, links, at)]),
      );
      const movable = run
        .filter((item) => bary.get(item) !== null)
        .sort((a, b) => bary.get(a)! - bary.get(b)! || spec.keyOf(a).localeCompare(spec.keyOf(b)));
      let next = 0;
      run.forEach((item, i) => {
        ordered[start + i] = bary.get(item) === null ? item : movable[next++]!;
      });
      start = end;
    }
    return ordered;
  };

  const down = new Map<string, number>();
  out.forEach((layer, i) => {
    out[i] = orderRuns(layer, spec.users, down);
    spec.place(out[i]!, down);
  });
  const up = new Map<string, number>();
  for (let i = out.length - 1; i >= 0; i--) {
    if (i < out.length - 1) out[i] = orderRuns(out[i]!, spec.used, up);
    spec.place(out[i]!, up);
  }
  return out;
}

export interface FullLayoutOptions {
  /**
   * The width the map has at zoom 1: the canvas. The layers spread over it and the tests lane sits
   * at its right edge (P2-8: no empty third on the right). A graph wider than it keeps its own
   * width. Without it, the widest layer sets the width.
   */
  width?: number;
  /**
   * The height the map has at zoom 1: the canvas. A graph shorter than it spreads its layers down
   * it, the gap between two layers growing to at most twice its least (G8-DESIGN-2 P2-8: the bottom
   * half of the canvas stayed empty). A taller graph keeps its own height.
   */
  height?: number;
}

/**
 * Computes the full Project Map coordinates in flow order (P1). The same graph, expansion and
 * canvas size always give the same coordinates. Each layer is a row; only where the dashed box of
 * an open folder or module would then cover what is not in it (`app/src` over the boxes of `src`)
 * the open ones stand in columns of their own (frames.ts).
 */
export function computeFullLayout(graph: FlowGraph, options: FullLayoutOptions = {}): FullLayout {
  const layout = layOut(graph, options, false);
  return framesClash(graph, layout) ? layOut(graph, options, true) : layout;
}

/** Whether the frame of an open folder, module or cluster covers a box or frame that is not in it. */
function framesClash(graph: FlowGraph, layout: FullLayout): boolean {
  const parent = new Map(graph.nodes.map((n) => [n.id, n.parent]));
  const within = (id: string, group: string): boolean => {
    const seen = new Set<string>();
    for (let cur = parent.get(id) ?? null; cur && !seen.has(cur); cur = parent.get(cur) ?? null) {
      if (cur === group) return true;
      seen.add(cur);
    }
    return false;
  };
  const drawn = [...layout.nodes, ...layout.groups];
  return layout.groups.some((g) =>
    drawn.some(
      (o) =>
        o !== g &&
        o.x < g.x + g.w &&
        g.x < o.x + o.w &&
        o.y < g.y + g.h &&
        g.y < o.y + o.h &&
        !within(o.node.id, g.node.id) &&
        !within(g.node.id, o.node.id),
    ),
  );
}

/** The layout itself; with `apart`, no frame covers what is not in it. */
function layOut(graph: FlowGraph, options: FullLayoutOptions, apart: boolean): FullLayout {
  const byId = new Map<string, FlowNode>();
  for (const n of graph.nodes) byId.set(n.id, n);

  const clusterMeta = new Map<string, FlowCluster>();
  for (const c of graph.clusters) clusterMeta.set(c.node, c);

  const openContainers = graph.nodes.filter((n) => n.open);
  const openClusters = new Set(
    openContainers.filter((n) => n.level === "cluster").map((n) => n.id),
  );
  const laneNodes = graph.nodes
    .filter((n) => !n.open && (n.level === "tests" || n.level === "other"))
    .sort((a, b) => {
      const rank = (l: string) => (l === "tests" ? 0 : 1);
      return rank(a.level) - rank(b.level) || a.id.localeCompare(b.id);
    });
  const mainNodes = graph.nodes.filter(
    (n) => !n.open && n.level !== "tests" && n.level !== "other",
  );
  const visibleMainIds = new Set(mainNodes.map((n) => n.id));
  const unreachedSet = findUnreached(graph, visibleMainIds);
  const labels = entryLabels(graph);

  // Build composite blocks: each open cluster becomes one self-contained block so its internal
  // modules never collide with sibling clusters (map-clusters-*.png).
  const clusterChildren = new Map<string, FlowNode[]>();
  const standaloneNodes: FlowNode[] = [];
  const topEntries: FlowNode[] = [];

  const ancestorOpenCluster = (n: FlowNode): string | null => {
    let cur = n.parent;
    const seen = new Set<string>();
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      if (openClusters.has(cur)) return cur;
      cur = byId.get(cur)?.parent ?? null;
    }
    return null;
  };

  for (const n of mainNodes) {
    if (isTopEntry(graph, n)) {
      topEntries.push(n);
      continue;
    }
    const cid = ancestorOpenCluster(n);
    if (cid) {
      const list = clusterChildren.get(cid) ?? [];
      list.push(n);
      clusterChildren.set(cid, list);
    } else {
      standaloneNodes.push(n);
    }
  }

  // The open folders and modules drawn as a dashed box: those with two boxes or more in them.
  const inFrame = new Map<string, number>();
  const counted = new Set<string>();
  for (const n of mainNodes) {
    for (let cur: FlowNode | undefined = n; cur && !counted.has(cur.id);) {
      counted.add(cur.id);
      if (cur.parent) inFrame.set(cur.parent, (inFrame.get(cur.parent) ?? 0) + 1);
      cur = cur.parent ? byId.get(cur.parent) : undefined;
    }
  }
  /** The dashed box a box or another dashed box stands in, within its open cluster. */
  const frameOf = (id: string): string | null => {
    const seen = new Set<string>();
    let cur = byId.get(id)?.parent ?? null;
    while (cur && !seen.has(cur) && !openClusters.has(cur)) {
      seen.add(cur);
      if (byId.get(cur)?.open && (inFrame.get(cur) ?? 0) > 1) return cur;
      cur = byId.get(cur)?.parent ?? null;
    }
    return null;
  };

  const blocks: LayoutBlock[] = [];
  const standaloneBlock = (n: FlowNode): LayoutBlock => {
    const { w, h } = nodeSize(n, labels.get(n.id), isTopEntry(graph, n));
    return {
      key: n.id,
      layer: graph.layers[n.id] ?? 0,
      unreached: unreachedSet.has(n.id),
      w,
      h,
      items: [{ node: n, rx: 0, ry: 0, w, h }],
      memberIds: [n.id],
      parentId: n.parent,
      tops: [],
    };
  };
  for (const n of standaloneNodes) blocks.push(standaloneBlock(n));

  for (const cid of [...openClusters].sort()) {
    const cNode = byId.get(cid);
    const kids = (clusterChildren.get(cid) ?? []).sort(
      (a, b) => (graph.layers[a.id] ?? 0) - (graph.layers[b.id] ?? 0) || a.id.localeCompare(b.id),
    );
    if (!cNode || kids.length === 0) continue;
    const cols = Math.min(3, Math.max(2, Math.ceil(Math.sqrt(kids.length))));
    const cellW = 216;
    const cellH = 82;
    const innerGapX = 18;
    const innerGapY = 18;
    const meta = clusterMeta.get(cid);
    const bottomPad = meta?.opened ? CLUSTER_NOTE_BOTTOM : GROUP_PAD_BOTTOM;

    // Rows of cells, as wide as `cols` of them. With `apart`, the boxes of an open folder or module
    // of the cluster are one cell of their own, with their own rows in it.
    type Cells = { items: LayoutBlock["items"]; w: number; h: number };
    const cells = (list: readonly FlowNode[], frame: string | null): Cells => {
      const units = new Map<string, FlowNode[]>();
      for (const child of list) {
        let key = child.id;
        if (apart) {
          for (let f = frameOf(key); f !== null && f !== frame; f = frameOf(f)) key = f;
        }
        units.set(key, [...(units.get(key) ?? []), child]);
      }
      const parts = [...units].map(([key, members]): Cells => {
        if (key === members[0]!.id)
          return {
            items: [{ node: members[0]!, rx: 0, ry: 0, w: cellW, h: cellH }],
            w: cellW,
            h: cellH,
          };
        const inner = cells(members, key);
        return {
          items: inner.items.map((i) => ({
            ...i,
            rx: i.rx + GROUP_PAD_X,
            ry: i.ry + GROUP_PAD_TOP,
          })),
          w: inner.w + GROUP_PAD_X * 2,
          h: inner.h + GROUP_PAD_TOP + GROUP_PAD_BOTTOM,
        };
      });
      const most = Math.max(cols * cellW + (cols - 1) * innerGapX, ...parts.map((p) => p.w));
      const out: Cells = { items: [], w: 0, h: 0 };
      let x = 0;
      let y = 0;
      for (const p of parts) {
        if (x > 0 && x + p.w > most) {
          x = 0;
          y = out.h + innerGapY;
        }
        for (const i of p.items) out.items.push({ ...i, rx: i.rx + x, ry: i.ry + y });
        out.w = Math.max(out.w, x + p.w);
        out.h = Math.max(out.h, y + p.h);
        x += p.w + innerGapX;
      }
      return out;
    };
    const inner = cells(kids, null);
    const items = inner.items.map((i) => ({
      ...i,
      rx: i.rx + GROUP_PAD_X,
      ry: i.ry + GROUP_PAD_TOP,
    }));
    const boxW = GROUP_PAD_X * 2 + inner.w;
    const boxH = GROUP_PAD_TOP + inner.h + bottomPad;
    const minLayer = Math.min(...kids.map((k) => graph.layers[k.id] ?? 1));
    const allUnreached = kids.every((k) => unreachedSet.has(k.id));

    blocks.push({
      key: cid,
      layer: minLayer,
      unreached: allUnreached,
      w: boxW,
      h: boxH,
      items,
      clusterGroup: { node: cNode, w: boxW, h: boxH, openedNote: meta?.opened ?? null },
      memberIds: kids.map((k) => k.id),
      parentId: cNode.parent,
      tops: [],
    });
  }

  // Entry points in one row at the top of the map (section 12.6, `map-clusters-*.png`): each entry
  // file the cluster level pulls out of a cluster belongs to that cluster's block, and the map draws
  // it in the row of entry points, above its cluster's column, with a dotted line down into it. An
  // entry whose cluster is not drawn keeps a box of its own.
  const attached = new Map<string, string>();
  const blockByKey = new Map(blocks.map((b) => [b.key, b]));
  for (const n of topEntries.sort((a, b) => a.id.localeCompare(b.id))) {
    const block = blockByKey.get(n.parent!);
    if (!block) {
      blocks.push(standaloneBlock(n));
      continue;
    }
    const label = labels.get(n.id) ?? n.path;
    const { w, h } = nodeSize(n, label, true);
    block.tops.push({ node: n, rx: 0, ry: 0, w, h, label });
    block.memberIds.push(n.id);
    attached.set(n.id, block.key);
  }

  // Group blocks by layer; ensure unreached blocks sit after all reached layers.
  const reachedBlocks = blocks.filter((b) => !b.unreached);
  const unreachedBlocks = blocks.filter((b) => b.unreached);
  const layerMap = new Map<number, LayoutBlock[]>();
  const maxReachedLayer = reachedBlocks.reduce((m, b) => Math.max(m, b.layer), -1);
  for (const b of reachedBlocks) {
    const list = layerMap.get(b.layer) ?? [];
    list.push(b);
    layerMap.set(b.layer, list);
  }
  const unreachedStartLayer = maxReachedLayer + 1;
  if (unreachedBlocks.length > 0) {
    const minUnreached = Math.min(...unreachedBlocks.map((b) => b.layer));
    for (const b of unreachedBlocks) {
      const normalized = unreachedStartLayer + Math.max(0, b.layer - minUnreached);
      const list = layerMap.get(normalized) ?? [];
      list.push(b);
      layerMap.set(normalized, list);
    }
  }

  const layerNums = [...layerMap.keys()].sort((a, b) => a - b);

  // The entry files of a block side by side, and the column the block and they take: as wide as
  // the wider of the two, so the blocks under two neighbouring columns never overlap.
  const topsWidth = (b: LayoutBlock) =>
    b.tops.reduce((sum, t) => sum + t.w, 0) + Math.max(0, b.tops.length - 1) * ENTRY_TOP_GAP_X;
  const columnWidth = (b: LayoutBlock) => Math.max(b.w, topsWidth(b));
  const entryRowWidth = (cols: readonly LayoutBlock[]) =>
    cols.reduce((sum, b) => sum + columnWidth(b), 0) + Math.max(0, cols.length - 1) * GAP_X;

  // The layers spread over the width the map has (P2-8); the widest layer, or the row of entry
  // points, sets it otherwise.
  const rowWidth = (row: LayoutBlock[]) =>
    row.reduce((sum, b) => sum + b.w, 0) + Math.max(0, row.length - 1) * GAP_X;
  const naturalRowW = Math.max(
    360,
    entryRowWidth(blocks.filter((b) => b.tops.length > 0)),
    ...layerNums.map((l) => rowWidth(layerMap.get(l)!)),
  );
  const laneW = laneNodes.reduce((m, n) => Math.max(m, nodeSize(n).w), 0);
  // How far the dashed boxes of open folders and modules reach past the boxes in them. The room
  // beside the boxes holds one such box, so a map with a folder open is no wider than its canvas
  // (it was by 18 px, and opened at 98%, or on more rows); a box in a box takes the rest.
  const openGroups = (n: FlowNode): number => {
    const seen = new Set<string>();
    let depth = 0;
    for (let cur = n.parent; cur && !seen.has(cur); cur = byId.get(cur)?.parent ?? null) {
      seen.add(cur);
      const at = byId.get(cur);
      if (at?.open && at.level !== "cluster") depth += 1;
    }
    return depth;
  };
  const overhang = GROUP_PAD_X * mainNodes.reduce((m, n) => Math.max(m, openGroups(n)), 0);
  const laneSpace =
    laneNodes.length > 0
      ? Math.max(LANE_GAP_X, overhang + GROUP_LANE_GAP) + laneW
      : Math.max(0, overhang + GROUP_PAD_X - PAD_X);
  // Set again once the rows are cut to the room below (bands and wrapped rows); the order of the
  // layers is found on the uncut rows.
  let maxRowW = Math.max(naturalRowW, Math.floor((options.width ?? 0) - PAD_X * 2 - laneSpace));
  // The width a row may take: the canvas at the first view's smallest zoom, less the lane, so that
  // no title or line of the map opens smaller than 11 px (G8-DESIGN-5 N5-P1-3: fitted at 60%, the
  // first view drew them at 6 to 8 px). A row wider than that is cut: the entry columns of the
  // cluster level into bands, a layer without them onto more rows. Without a canvas, no limit.
  const roomAt = (zoom: number) =>
    options.width !== undefined
      ? Math.max(360, Math.floor(options.width / zoom) - PAD_X * 2 - laneSpace)
      : Number.POSITIVE_INFINITY;
  const roomW = roomAt(FIRST_VIEW_MIN_ZOOM);

  const placedNodes: PlacedNode[] = [];
  const placedGroups: PlacedGroup[] = [];
  const placedById = new Map<string, PlacedNode>();
  const groupById = new Map<string, PlacedGroup>();

  /** Where each of a row of boxes `widths` wide starts: spaced evenly over the width, at least GAP_X apart. */
  const spreadStarts = (widths: readonly number[]): number[] => {
    const free = maxRowW - widths.reduce((sum, w) => sum + w, 0);
    const gap = Math.max(GAP_X, free / (widths.length + 1));
    let cursorX = PAD_X + (free - (widths.length - 1) * gap) / 2;
    return widths.map((w) => {
      const bx = Math.round(cursorX);
      cursorX += w + gap;
      return bx;
    });
  };
  const rowStarts = (row: readonly LayoutBlock[]): number[] => spreadStarts(row.map((b) => b.w));
  /** The center of each box of a row, in the order given, where the row would place it. */
  const setCenters = (row: readonly LayoutBlock[], centers: Map<string, number>) => {
    const starts = rowStarts(row);
    row.forEach((b, i) => {
      const bx = starts[i]!;
      for (const item of b.items) centers.set(item.node.id, bx + item.rx + item.w / 2);
      for (const t of b.tops) centers.set(t.node.id, bx + b.w / 2);
      if (b.clusterGroup) centers.set(b.clusterGroup.node.id, bx + b.clusterGroup.w / 2);
    });
  };

  // The order within each layer (orderLayers), by where the boxes stand: their centers as the
  // rows place them. An entry uses others from its cluster's box (buildEdges).
  const ordered = orderLayers(
    layerNums.map((l) => layerMap.get(l)!),
    {
      parentOf: (b) => b.parentId,
      keyOf: (b) => b.key,
      isFace: (b) =>
        b.items.length === 1 && b.parentId !== null
          ? byId.get(b.parentId)?.face === b.items[0]!.node.path
          : false,
      idsOf: (b) => [...b.memberIds, ...(b.clusterGroup ? [b.clusterGroup.node.id] : [])],
      ...linksOf(graph.edges, (id) => attached.get(id) ?? id),
      place: setCenters,
    },
  );
  layerNums.forEach((l, i) => layerMap.set(l, ordered[i]!));

  // The entry columns: the blocks with entry files in flow order (by layer, then in their layer's
  // order), each a column spread over the width like a layer's boxes. Each such block stands under
  // its column, so its entries are right above it and a chain of clusters, each with its own entry,
  // runs across the width instead of down one column under entries between its layers (G8-DESIGN-4
  // N4-P1-2). The columns stand in one row of entry points as far as the room allows, else in bands
  // that each fit it, one under the other (G8-DESIGN-5 N5-P1-3): each band its row of entry points,
  // then its clusters layer by layer, so flow still runs top to bottom in every band.
  const columns = layerNums.flatMap((l) => layerMap.get(l)!.filter((b) => b.tops.length > 0));
  const bands: LayoutBlock[][] = [];
  for (const b of columns) {
    const band = bands[bands.length - 1];
    if (band && entryRowWidth([...band, b]) <= roomW) band.push(b);
    else bands.push([b]);
  }
  if (bands.length === 0) bands.push([]);
  const lastBand = bands.length - 1;
  const bandOf = new Map<LayoutBlock, number>();
  bands.forEach((band, i) => band.forEach((b) => bandOf.set(b, i)));
  // The other blocks of a layer go with the band of their nearest column in it, the left one first;
  // a layer without a column goes with the band of the layer before it, and the unreached boxes
  // with the last band, at the bottom of the map.
  let previousBand = 0;
  for (const l of layerNums) {
    const row = layerMap.get(l)!;
    const unreachedRow = row.every((b) => b.unreached) && reachedBlocks.length > 0;
    if (!row.some((b) => bandOf.has(b))) {
      for (const b of row) bandOf.set(b, unreachedRow ? lastBand : previousBand);
    } else {
      row.forEach((b, i) => {
        if (bandOf.has(b)) return;
        let k = i - 1;
        while (k >= 0 && !bandOf.has(row[k]!)) k--;
        if (k >= 0) {
          bandOf.set(b, bandOf.get(row[k]!)!);
          return;
        }
        k = i + 1;
        while (k < row.length && !bandOf.has(row[k]!)) k++;
        bandOf.set(b, k < row.length ? bandOf.get(row[k]!)! : previousBand);
      });
    }
    previousBand = Math.max(...row.map((b) => bandOf.get(b)!));
  }

  // The rows the map draws, top to bottom: band by band, each layer of the band a row; a row
  // without an entry column wider than the room wraps onto more rows, in its order (a narrow editor,
  // map-narrow-*.png: three modules side by side were zoomed out to 60%), unless a scale a little
  // smaller shows it whole (G8-DESIGN-7 P1-2: in the session window every module stood under the
  // one before it).
  type PlaceRow = {
    layer: number;
    blocks: LayoutBlock[];
    band: number;
    /** With `apart`: the dashed boxes, one in another, that begin over the row and end under it. */
    heads?: number;
    tails?: number;
  };
  const layerRows: PlaceRow[] = [];
  for (let band = 0; band < bands.length; band++) {
    for (const l of layerNums) {
      const blocks = layerMap.get(l)!.filter((b) => bandOf.get(b) === band);
      if (blocks.length > 0) layerRows.push({ layer: l, blocks, band });
    }
  }
  const wrapped = (room: number): PlaceRow[] =>
    layerRows.flatMap((r) =>
      r.blocks.some((b) => b.tops.length > 0) || rowWidth(r.blocks) <= room
        ? [r]
        : wrapLayer(
            r.blocks,
            r.blocks.map((b) => b.w),
            room,
            GAP_X,
          ).map((blocks) => ({ ...r, blocks })),
    );
  let placeRows = wrapped(roomW);
  if (columns.length === 0) {
    // Fewer rows at the scale a little smaller: the map is drawn for that one.
    const tight = wrapped(roomAt(ROW_MIN_ZOOM));
    if (tight.length < placeRows.length) placeRows = tight;
  }
  maxRowW = Math.max(
    360,
    ...bands.map(entryRowWidth),
    ...placeRows.map((r) => rowWidth(r.blocks)),
    Math.floor((options.width ?? 0) - PAD_X * 2 - laneSpace),
  );

  // With `apart`, the open folders and modules stand in columns of their own (frames.ts). The
  // columns take the room `overhang` keeps for the dashed boxes: they are part of the width here.
  let columnAt: Map<LayoutBlock, number> | null = null;
  if (apart && columns.length === 0) {
    const centers = new Map<LayoutBlock, number>();
    for (const r of layerRows) {
      const starts = rowStarts(r.blocks);
      r.blocks.forEach((b, i) => centers.set(b, starts[i]! + b.w / 2));
    }
    const layered = layerRows.flatMap((r) => r.blocks.map((b) => ({ ...b, layer: r.layer, b })));
    const units = frameTree(layered, frameOf, (b) => centers.get(b.b)!);
    const reserved = laneSpace - (laneNodes.length > 0 ? LANE_GAP_X + laneW : 0);
    const at = (zoom: number) => placeFrames(units, roomAt(zoom) + reserved, GAP_X, GROUP_PAD_X);
    let places = at(FIRST_VIEW_MIN_ZOOM);
    const tight = at(ROW_MIN_ZOOM);
    if (tight.rows.length < places.rows.length) places = tight;
    placeRows = places.rows.map((r) => ({ ...r, band: 0, blocks: r.blocks.map((b) => b.b) }));
    maxRowW = Math.max(
      360,
      places.width,
      Math.floor((options.width ?? 0) - PAD_X * 2 - laneSpace) + reserved,
    );
    const left = PAD_X + Math.floor((maxRowW - places.width) / 2);
    columnAt = new Map([...places.xs].map(([b, x]) => [b.b, left + x]));
  }
  const columnX = columnAt;

  const pinned = new Map<LayoutBlock, number>();
  const entryX = new Map<string, number>();
  for (const band of bands) {
    const columnStarts = spreadStarts(band.map(columnWidth));
    band.forEach((b, i) => {
      const colX = columnStarts[i]!;
      const colW = columnWidth(b);
      pinned.set(b, colX + Math.round((colW - b.w) / 2));
      let x = colX + Math.round((colW - topsWidth(b)) / 2);
      for (const t of b.tops) {
        entryX.set(t.node.id, x);
        x += t.w + ENTRY_TOP_GAP_X;
      }
    });
  }
  const bandsWithEntries = bands.filter((band) => band.length > 0).length;

  /**
   * Where each block of a row starts: under its column for a block with entry files; the others
   * spread evenly between their neighbours (over the whole width in a row without such a block);
   * then pushed right where two would come closer than GAP_X.
   */
  const rowPositions = (row: readonly LayoutBlock[]): number[] => {
    if (columnX) return row.map((b) => columnX.get(b)!);
    if (!row.some((b) => pinned.has(b))) return rowStarts(row);
    const xs: number[] = [];
    let i = 0;
    while (i < row.length) {
      const fixed = pinned.get(row[i]!);
      if (fixed !== undefined) {
        xs.push(fixed);
        i++;
        continue;
      }
      let j = i;
      while (j < row.length && !pinned.has(row[j]!)) j++;
      const run = row.slice(i, j);
      const left = i > 0 ? xs[i - 1]! + row[i - 1]!.w : PAD_X;
      const right = j < row.length ? pinned.get(row[j]!)! : PAD_X + maxRowW;
      const free = right - left - run.reduce((sum, b) => sum + b.w, 0);
      const gap = Math.max(GAP_X, free / (run.length + 1));
      let x = left + gap;
      for (const b of run) {
        xs.push(Math.round(x));
        x += b.w + gap;
      }
      i = j;
    }
    for (let k = 1; k < row.length; k++) {
      xs[k] = Math.max(xs[k]!, xs[k - 1]! + row[k - 1]!.w + GAP_X);
    }
    return xs;
  };

  // What each row adds above its boxes: the line of unreached nodes, the head of a group that
  // starts in it.
  const startedParents = new Set<string>();
  let unreachedLineDrawn = false;
  // In bands of columns, a band can hold unreached boxes over a reached one: the line stands where
  // everything under it is unreached.
  const lastReached = placeRows.reduce(
    (last, r, i) => (r.blocks.some((b) => !b.unreached) ? i : last),
    -1,
  );
  const rowsAbove = placeRows.map(({ layer: l, blocks: row, heads, tails }, li) => {
    let above = 0;
    const unreachedLine =
      !unreachedLineDrawn &&
      unreachedBlocks.length > 0 &&
      (columnX ? li === lastReached + 1 : l === unreachedStartLayer) &&
      reachedBlocks.length > 0;
    if (unreachedLine) {
      above += UNREACHED_GAP;
      unreachedLineDrawn = true;
    }
    const needsGroupHead = row.some(
      (b) =>
        !b.clusterGroup &&
        b.parentId !== null &&
        byId.get(b.parentId)?.open === true &&
        !startedParents.has(b.parentId),
    );
    if (heads !== undefined) {
      above += GROUP_PAD_TOP * heads;
    } else if (needsGroupHead) {
      above += GROUP_PAD_TOP;
      for (const b of row) {
        if (b.parentId && byId.get(b.parentId)?.open) startedParents.add(b.parentId);
      }
    }
    const rowMaxH = Math.max(0, ...row.map((b) => b.h));
    return { unreachedLine, above, rowMaxH, below: GROUP_PAD_BOTTOM * (tails ?? 0) };
  });

  // The gap between two rows: `gapMin`, or more, up to `gapMax`, where the canvas is taller than
  // the graph.
  const column = placeRows.every((r) => r.blocks.length === 1);
  const gapMin = column ? COLUMN_GAP_Y : GAP_Y;
  const gapMax = column ? COLUMN_GAP_Y_MAX : GAP_Y_MAX;
  const naturalH =
    PAD_TOP +
    bandsWithEntries * (ENTRY_TOP_H + ENTRY_ROW_GAP) +
    rowsAbove.reduce((sum, r) => sum + r.above + r.rowMaxH + r.below, 0) +
    Math.max(0, placeRows.length - 1) * gapMin +
    PAD_BOTTOM;
  const spare = Math.max(0, (options.height ?? 0) - naturalH);
  const gapY =
    placeRows.length > 1
      ? gapMin + Math.min(gapMax - gapMin, Math.floor(spare / (placeRows.length - 1)))
      : gapMin;

  let cursorY = PAD_TOP;
  let unreachedY: number | null = null;
  let currentBand = -1;
  const entryY = new Map<number, number>();

  placeRows.forEach(({ layer: l, blocks: row, band }, li) => {
    if (band !== currentBand) {
      currentBand = band;
      if (bands[band]!.length > 0) {
        entryY.set(band, cursorY);
        cursorY += ENTRY_TOP_H + ENTRY_ROW_GAP;
      }
    }
    const { unreachedLine, above, rowMaxH, below } = rowsAbove[li]!;
    if (unreachedLine) unreachedY = cursorY - Math.round(gapY * 0.45);
    cursorY += above;

    const starts = rowPositions(row);
    const top = cursorY;

    for (const [i, b] of row.entries()) {
      const bx = starts[i]!;
      for (const item of b.items) {
        const placed: PlacedNode = {
          node: item.node,
          x: bx + item.rx,
          y: top + item.ry,
          w: item.w,
          h: item.h,
          layer: l,
          unreached: b.unreached,
          ...(labels.has(item.node.id) ? { label: labels.get(item.node.id)! } : {}),
        };
        placedNodes.push(placed);
        placedById.set(item.node.id, placed);
      }
      for (const t of b.tops) {
        const placed: PlacedNode = {
          node: t.node,
          x: entryX.get(t.node.id) ?? bx,
          y: entryY.get(band) ?? PAD_TOP,
          w: t.w,
          h: t.h,
          layer: l,
          unreached: b.unreached,
          label: t.label,
        };
        placedNodes.push(placed);
        placedById.set(t.node.id, placed);
      }
      if (b.clusterGroup) {
        const grp: PlacedGroup = {
          node: b.clusterGroup.node,
          x: bx,
          y: top,
          w: b.clusterGroup.w,
          h: b.clusterGroup.h,
          isCluster: true,
          openedNote: b.clusterGroup.openedNote,
        };
        placedGroups.push(grp);
        groupById.set(grp.node.id, grp);
      }
    }
    cursorY = top + rowMaxH + below + gapY;
  });

  // Compute bounding boxes for non-cluster open containers (folders & modules), deepest first.
  const nonClusterOpen = openContainers
    .filter((n) => n.level !== "cluster")
    .sort((a, b) => b.path.length - a.path.length || a.id.localeCompare(b.id));

  // A folder or module open into one box only is not drawn as a box around it: that read as one
  // box inside another (G8-DESIGN-3 N3-P2-33, `report · 1 module · 1 file` around `report`). It
  // keeps the place of its one box, so the lines from and to it still join that box.
  const unboxed: PlacedGroup[] = [];
  for (const container of nonClusterOpen) {
    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    let members = 0;

    for (const p of placedNodes) {
      if (p.node.parent === container.id) {
        members += 1;
        minX = Math.min(minX, p.x);
        minY = Math.min(minY, p.y);
        maxX = Math.max(maxX, p.x + p.w);
        maxY = Math.max(maxY, p.y + p.h);
      }
    }
    for (const g of [...placedGroups, ...unboxed]) {
      if (g.node.parent === container.id) {
        members += 1;
        minX = Math.min(minX, g.x);
        minY = Math.min(minY, g.y);
        maxX = Math.max(maxX, g.x + g.w);
        maxY = Math.max(maxY, g.y + g.h);
      }
    }
    if (!Number.isFinite(minX)) continue;
    if (members === 1) {
      const grp: PlacedGroup = {
        node: container,
        x: minX,
        y: minY,
        w: maxX - minX,
        h: maxY - minY,
        isCluster: false,
        openedNote: null,
      };
      unboxed.push(grp);
      groupById.set(grp.node.id, grp);
      continue;
    }
    const grp: PlacedGroup = {
      node: container,
      x: Math.max(8, minX - GROUP_PAD_X),
      y: minY - GROUP_PAD_TOP,
      w: maxX - minX + GROUP_PAD_X * 2,
      h: maxY - minY + GROUP_PAD_TOP + GROUP_PAD_BOTTOM,
      isCluster: false,
      openedNote: null,
    };
    placedGroups.push(grp);
    groupById.set(grp.node.id, grp);
  }

  // The name of the top group stays inside the canvas: the map moves down as far as it needs.
  const groupTop = Math.min(Number.POSITIVE_INFINITY, ...placedGroups.map((g) => g.y));
  const down = Number.isFinite(groupTop) ? Math.max(0, GROUP_LABEL_ROOM + 4 - groupTop) : 0;
  if (down > 0) {
    for (const p of placedNodes) p.y += down;
    for (const g of [...placedGroups, ...unboxed]) g.y += down;
    // Set in the loop over the layers above, which narrowing does not see.
    const line = unreachedY as number | null;
    if (line !== null) unreachedY = line + down;
    cursorY += down;
  }

  // Place tests & other files in the right-hand lane so they never overlap main nodes or groups.
  let mainRight = PAD_X + maxRowW;
  let groupRight = 0;
  let mainBottom = Math.max(240, cursorY);
  for (const p of placedNodes) {
    mainRight = Math.max(mainRight, p.x + p.w);
    mainBottom = Math.max(mainBottom, p.y + p.h);
  }
  for (const g of placedGroups) {
    groupRight = Math.max(groupRight, g.x + g.w);
    mainBottom = Math.max(mainBottom, g.y + g.h);
  }

  const laneX = Math.max(mainRight + LANE_GAP_X, groupRight + GROUP_LANE_GAP);
  let laneY = Math.min(PAD_TOP + 120, Math.max(PAD_TOP, Math.round(mainBottom * 0.22)));
  let maxRight = Math.max(mainRight, groupRight + GROUP_PAD_X - PAD_X);
  let maxBottom = mainBottom;

  for (const n of laneNodes) {
    const { w, h } = nodeSize(n);
    const placed: PlacedNode = {
      node: n,
      x: laneX,
      y: laneY,
      w,
      h,
      layer: layerNums.length + (n.level === "tests" ? 0 : 1),
      unreached: false,
    };
    placedNodes.push(placed);
    placedById.set(n.id, placed);
    laneY += h + LANE_GAP_Y;
    maxRight = Math.max(maxRight, placed.x + placed.w);
    maxBottom = Math.max(maxBottom, placed.y + placed.h);
  }

  // Sort groups outermost-first for rendering so nested borders layer cleanly.
  placedGroups.sort((a, b) => b.w * b.h - a.w * a.h || a.node.id.localeCompare(b.node.id));

  const topsOf = new Map<string, PlacedNode[]>();
  for (const [entry, cluster] of attached) {
    const p = placedById.get(entry);
    if (!p) continue;
    const list = topsOf.get(cluster) ?? [];
    list.push(p);
    topsOf.set(cluster, list);
  }
  const edges = buildEdges(graph, placedById, groupById, {
    attached,
    parentOf: (id) => byId.get(id)?.parent ?? null,
    topsOf,
    limits: { left: 8, right: Math.round((Math.max(mainRight, groupRight) + laneX) / 2) },
  });
  const tabOrder = [...placedNodes]
    .sort(
      (a, b) => a.layer - b.layer || a.y - b.y || a.x - b.x || a.node.id.localeCompare(b.node.id),
    )
    .map((p) => p.node.id);

  return {
    width: Math.max(600, maxRight + PAD_X),
    height: Math.max(360, maxBottom + PAD_BOTTOM),
    nodes: placedNodes,
    groups: placedGroups,
    edges,
    unreachedY,
    tabOrder,
  };
}

/** What the canvas keeps free under the lowest box of a map that just fits it. */
const FIT_EDGE = 4;

/**
 * How a map whose lowest box ends at `bottom` stands in a canvas `room` px high at `zoom`. It fits
 * when all of its boxes do, whatever empty room is under them, also when the last few px have to
 * come from the empty room over its highest box: `up` is how far it moves up for that. A scroll bar
 * for those px showed nothing new (G8-DESIGN-8 P2-11, map.png).
 */
export function fitDown(
  layout: Pick<FullLayout, "nodes" | "groups">,
  bottom: number,
  zoom: number,
  room: number,
): { fits: boolean; up: number } {
  // The path's step markers stand 8 px over a box, and a group's name over its frame.
  const highest = Math.min(
    ...layout.nodes.map((n) => n.y - 8),
    ...layout.groups.map((g) => g.y - GROUP_LABEL_ROOM),
  );
  const over = Math.ceil(bottom * zoom) + FIT_EDGE - room;
  return { fits: over <= Math.max(0, highest) * zoom, up: Math.max(0, over) };
}

/**
 * The group boxes grown to hold their boxes as tall as they are drawn (G8-DESIGN-2 N-P2-22): a box
 * grows below its layout height for what an agent does there now (two lines of `editing …`, a row
 * of chips), which never moves a box, but the dashed box of its folder or module, and the box of an
 * open cluster, must still hold it. The Tests and Other files boxes of a cluster are its own but
 * stand in the lane beside every frame: they count in the height of the map, and no frame grows for
 * them. `heights` are the drawn heights by node ID; a group never shrinks. Returns the groups in
 * their order, the height of the map, and `bottom`, where its lowest box ends: under that the map
 * is empty.
 */
export function fitGroups(
  layout: Pick<FullLayout, "nodes" | "groups" | "height">,
  heights: ReadonlyMap<string, number>,
): { groups: PlacedGroup[]; height: number; bottom: number } {
  const parent = new Map<string, string | null>();
  for (const n of layout.nodes) parent.set(n.node.id, n.node.parent);
  for (const g of layout.groups) parent.set(g.node.id, g.node.parent);
  const within = (id: string, group: string) => {
    const seen = new Set<string>();
    let cur = parent.get(id) ?? null;
    while (cur && !seen.has(cur)) {
      if (cur === group) return true;
      seen.add(cur);
      cur = parent.get(cur) ?? null;
    }
    return false;
  };
  const drawn = layout.nodes.map((n) => ({
    id: n.node.id,
    x: n.x,
    right: n.x + n.w,
    bottom: n.y + Math.max(n.h, heights.get(n.node.id) ?? 0),
  }));
  // Innermost first: a group holds the groups inside it as they grew.
  const order = [...layout.groups].sort(
    (a, b) => a.w * a.h - b.w * b.h || a.node.id.localeCompare(b.node.id),
  );
  const grown = new Map<string, PlacedGroup>();
  for (const g of order) {
    const pad = g.openedNote ? CLUSTER_NOTE_BOTTOM : GROUP_PAD_BOTTOM;
    let bottom = g.y + g.h;
    for (const n of drawn) {
      const beside = n.x >= g.x + g.w || n.right <= g.x;
      if (!beside && within(n.id, g.node.id)) bottom = Math.max(bottom, n.bottom + pad);
    }
    for (const inner of grown.values()) {
      if (within(inner.node.id, g.node.id)) bottom = Math.max(bottom, inner.y + inner.h + pad);
    }
    grown.set(g.node.id, { ...g, h: bottom - g.y });
  }
  const groups = layout.groups.map((g) => grown.get(g.node.id) ?? g);
  const lowest = Math.max(0, ...drawn.map((n) => n.bottom), ...groups.map((g) => g.y + g.h));
  return { groups, height: Math.max(layout.height, lowest + PAD_BOTTOM), bottom: lowest };
}

/**
 * The smallest zoom the first view of the map takes, to show the agent's path whole or the map's
 * whole width or project: 11/12, where the 12 px lines of the boxes stay 11 px (their titles are
 * 13 px). At 60% they came down to 6 to 8 px (G8-DESIGN-5 N5-P1-3); what does not fit at this zoom
 * scrolls, and the person can still zoom out further with the toolbar.
 */
export const FIRST_VIEW_MIN_ZOOM = 0.92;
/**
 * The scale a layer may take to stay one row where the canvas at `FIRST_VIEW_MIN_ZOOM` is a little
 * too narrow for it (G8-DESIGN-7 P1-2): three modules side by side in the session window's 912 px,
 * two in an editor of 690 px. The 12 px lines of the boxes stay over 10 px, and the map of the
 * project over one screen instead of a column that runs out of it. The first view goes under
 * `FIRST_VIEW_MIN_ZOOM` only as far as this, and only where it then shows the map's whole width.
 */
export const ROW_MIN_ZOOM = 0.86;
const FIRST_VIEW_MARGIN = 24;

/**
 * Where the map opens (P1-16): the pan and zoom that show `focus` (the boxes of the agent path, in
 * order, or those an agent edits or reads now) in a viewport of `view.w` by `view.h`, whose bottom
 * `view.bottom` pixels the path trail covers. The zoom is 1, or less as far as
 * `FIRST_VIEW_MIN_ZOOM` when the boxes do not fit; if they do not fit even then, the view centers
 * the last box (where the agent is now). The zoom is also small enough, as far as
 * `ROW_MIN_ZOOM`, for the map's whole width to fit the viewport: in a narrow editor the map
 * opened at 100% and centered, so both of its sides were cut, the label of the group at its left
 * among them (G8-SCENES-1 map-narrow: `src` cut at 691 px). A map narrower than the viewport is
 * centered across it, one shorter than it starts at its top, and the view never scrolls past the
 * map's edges. Without focus, the map opens at its top, centered across. A selected box (`selected`, the one the side
 * panel describes) is shown too: it joins the boxes to show, last, so the view centers it when they
 * do not fit (G8-DESIGN-2 N-P2-21: the selected cluster opened cut at the canvas's top).
 *
 * At the cluster level (`overview`, section 12.8) the map opens on the whole project instead: the
 * whole map, zoomed out as far as `FIRST_VIEW_MIN_ZOOM`; a map too big for that opens at that zoom
 * at its top, the first band of entry points (`overview.entries`) whole, and shows the clusters
 * open in it (`overview.open`, where agents work) and the selected box where they fit with it; one
 * too big even for those opens at the row of entry points, so the person sees where the code starts.
 * Following the agent there scrolled the entry points and the clusters above the open one out of the
 * canvas (G8-DESIGN-4 N4-P1-2); the rest of the map scrolls (G8-DESIGN-5 N5-P1-3).
 */
export function firstView(
  layout: Pick<FullLayout, "width" | "height" | "nodes" | "groups">,
  view: { w: number; h: number; bottom?: number },
  focus: readonly string[],
  selected: string | null = null,
  overview: { entries: readonly string[]; open: readonly string[] } | null = null,
): { x: number; y: number; zoom: number } {
  if (overview) return overviewView(layout, view, overview, selected);
  // A selected cluster comes with the entry files drawn over it (G8-DESIGN-3 N-P2-21).
  const selectedBox = selected
    ? (layout.nodes.find((n) => n.node.id === selected) ??
      layout.groups.find((g) => g.node.id === selected))
    : undefined;
  const entriesOver = selectedBox
    ? layout.nodes
        .filter((n) => n.node.parent === selected && n.node.entry !== null && n.y < selectedBox.y)
        .map((n) => n.node.id)
    : [];
  const shown = selected
    ? [
        ...focus.filter((id) => id !== selected && !entriesOver.includes(id)),
        ...entriesOver,
        selected,
      ]
    : focus;
  const boxes = shown
    .map(
      (id) =>
        layout.nodes.find((n) => n.node.id === id) ?? layout.groups.find((g) => g.node.id === id),
    )
    .filter((b): b is PlacedNode | PlacedGroup => b !== undefined);
  const availH = Math.max(1, view.h - (view.bottom ?? 0));
  const across = Math.min(1, view.w / Math.max(1, layout.width));
  const acrossZoom = Math.floor(across * 100 + 1e-6) / 100;
  // Under FIRST_VIEW_MIN_ZOOM only where that shows the map's whole width.
  const least =
    acrossZoom >= ROW_MIN_ZOOM ? Math.min(FIRST_VIEW_MIN_ZOOM, acrossZoom) : FIRST_VIEW_MIN_ZOOM;
  let zoom = Math.max(least, acrossZoom);
  let cx = layout.width / 2;
  let cy = 0;
  if (boxes.length > 0) {
    // The path's step markers sit 8 px over each box's top left corner.
    const left = Math.min(...boxes.map((b) => b.x)) - 8 - FIRST_VIEW_MARGIN;
    let top = Math.min(...boxes.map((b) => b.y)) - 8 - FIRST_VIEW_MARGIN;
    // A group whose name the top edge would cut is shown with its name (N3-P2-34).
    for (const g of [...layout.groups].sort((p, q) => q.y - p.y)) {
      if (g.y - GROUP_LABEL_ROOM < top && g.y + 10 > top) top = g.y - GROUP_LABEL_ROOM - 4;
    }
    const right = Math.max(...boxes.map((b) => b.x + b.w)) + FIRST_VIEW_MARGIN;
    const bottom = Math.max(...boxes.map((b) => b.y + b.h)) + FIRST_VIEW_MARGIN;
    const fit = Math.min(1, view.w / (right - left), availH / (bottom - top));
    zoom = Math.max(least, Math.floor(Math.min(fit, across) * 100) / 100);
    const center = fit >= least ? null : boxes[boxes.length - 1]!;
    cx = center ? center.x + center.w / 2 : (left + right) / 2;
    cy = center ? center.y + center.h / 2 : (top + bottom) / 2;
  }
  const axis = (size: number, viewport: number, at: number, centerShort: boolean) => {
    const scaled = size * zoom;
    if (scaled <= viewport) return centerShort ? Math.round((viewport - scaled) / 2) : 0;
    const wanted = viewport / 2 - at * zoom;
    return Math.round(Math.min(0, Math.max(viewport - scaled, wanted)));
  };
  let y = boxes.length > 0 ? axis(layout.height, availH, cy, false) : 0;
  // The canvas's top edge does not cut a box in two: it moves up to show that box whole, or down
  // past it when that would hide the box the view is about (N-P2-21: the box over the selected
  // cluster stood cut at the top).
  if (y < 0) {
    const last = boxes[boxes.length - 1];
    const viewTop = -y / zoom;
    const viewH = availH / zoom;
    // What the top edge must not cut: a box, and the line of a group's name.
    const bands = [
      ...layout.nodes.map((n) => ({ top: n.y, bottom: n.y + n.h, gap: 8 })),
      ...layout.groups.map((g) => ({ top: g.y - GROUP_LABEL_ROOM, bottom: g.y + 10, gap: 4 })),
    ]
      .filter((b) => b.top < viewTop - 1 && b.bottom > viewTop + 1)
      .sort((a, b) => a.top - b.top);
    const keeps = (top: number) => !last || (last.y >= top && last.y + last.h <= top + viewH);
    for (const b of bands) {
      // The smaller of the two moves that keeps the box the view is about whole.
      const top = [Math.max(0, b.top - b.gap), b.bottom + b.gap]
        .filter(keeps)
        .sort((p, q) => Math.abs(p - viewTop) - Math.abs(q - viewTop))[0];
      if (top === undefined) continue;
      y = Math.round(Math.min(0, Math.max(availH - layout.height * zoom, -top * zoom)));
      break;
    }
  }
  return {
    x: axis(layout.width, view.w, cx, true),
    y,
    zoom,
  };
}

/** The cluster level's first view (`firstView` with `overview`). */
function overviewView(
  layout: Pick<FullLayout, "width" | "height" | "nodes" | "groups">,
  view: { w: number; h: number; bottom?: number },
  overview: { entries: readonly string[]; open: readonly string[] },
  selected: string | null,
): { x: number; y: number; zoom: number } {
  const availH = Math.max(1, view.h - (view.bottom ?? 0));
  const width = Math.max(1, layout.width);
  const height = Math.max(1, layout.height);
  const axis = (size: number, viewport: number, at: number, zoom: number, centerShort: boolean) => {
    const scaled = size * zoom;
    if (scaled <= viewport) return centerShort ? Math.round((viewport - scaled) / 2) : 0;
    const wanted = viewport / 2 - at * zoom;
    return Math.round(Math.min(0, Math.max(viewport - scaled, wanted)));
  };
  const whole = Math.min(1, view.w / width, availH / height);
  if (whole >= FIRST_VIEW_MIN_ZOOM) {
    const zoom = Math.floor(whole * 100) / 100;
    return { x: axis(width, view.w, width / 2, zoom, true), y: 0, zoom };
  }
  const ids = new Set([...overview.entries, ...overview.open, ...(selected ? [selected] : [])]);
  const boxes = [
    ...layout.nodes.filter((n) => ids.has(n.node.id)),
    ...layout.groups.filter((g) => ids.has(g.node.id)),
  ];
  if (boxes.length === 0) {
    const zoom = FIRST_VIEW_MIN_ZOOM;
    return { x: axis(width, view.w, width / 2, zoom, true), y: 0, zoom };
  }
  // The name of a group over its box, and the path's markers over a box's corner, stay in view.
  const left = Math.min(...boxes.map((b) => b.x)) - 8 - FIRST_VIEW_MARGIN;
  const top = Math.max(
    0,
    Math.min(...boxes.map((b) => b.y)) - GROUP_LABEL_ROOM - FIRST_VIEW_MARGIN,
  );
  const right = Math.max(...boxes.map((b) => b.x + b.w)) + FIRST_VIEW_MARGIN;
  const bottom = Math.max(...boxes.map((b) => b.y + b.h)) + FIRST_VIEW_MARGIN;
  const fit = Math.min(1, view.w / (right - left), availH / (bottom - top));
  // At the smallest zoom, which shows the most of the project with its text still legible
  // (G8-DESIGN-5 N5-P1-3); the rest scrolls.
  const zoom = FIRST_VIEW_MIN_ZOOM;
  // Those boxes whole, from the top where they fit there; else from their top, the row of the
  // entry points.
  const cy = fit >= FIRST_VIEW_MIN_ZOOM ? (top + bottom) / 2 : top + availH / (2 * zoom);
  return {
    x: axis(width, view.w, (left + right) / 2, zoom, true),
    y: axis(height, availH, cy, zoom, false),
    zoom,
  };
}

/**
 * The widest gap between two layers of the compact layout: as wide as the mini map of the mockups
 * spaces its four layers (`session-live-*.png`), so a map of fewer layers keeps that look and is
 * shorter instead of spreading over the whole view.
 */
const COMPACT_GAP_Y_MAX = 34;
/**
 * The narrowest gap between two layers of the compact layout: room for a line that runs beside the
 * rows to bend out of its box's bottom corner and into its target's top corner (ROW_BEND_MIN,
 * routeAroundRows). Squeezed to 10 px to fit a short sidebar view, the lines left and entered their
 * boxes by the side and drew brackets around them (G8-DESIGN-5 N3-P2-43).
 */
const COMPACT_GAP_Y_MIN = 16;
/**
 * The narrowest gap where a map of up to `TIGHT_LAYERS` layers fits its view by it (`computeFitLayout`):
 * a line that bends in it still has its room, and one of the agent's path that turns in it keeps
 * ROUTE_CLEAR / 2 from the boxes over and under it.
 */
const COMPACT_GAP_Y_TIGHT = 10;
/** As many layers fit the sidebar view by less room between them; a map of more scrolls. */
const TIGHT_LAYERS = 6;
/** The height of a node of the compact layout, and in a view too short for that; its text is one size. */
const COMPACT_NODE_H = 26;
const COMPACT_NODE_H_LOW = 22;
/** The lowest that still holds a line of that text and the marker of a step (computeFitLayout). */
const COMPACT_NODE_H_LEAST = 20;
/**
 * The vertical gap between the rows of one layer of the compact layout that wrapped: as wide as the
 * narrowest gap between layers, room for a line into a lower row to bend into its top corner. At
 * 10 px it went into the box's side, around the row above, a bracket (G8-DESIGN-5 N3-P2-43).
 */
const WRAP_GAP_Y = 16;
/** The gap between two nodes of one compact row that use each other: room for the arrow. */
const SIDE_ARROW_GAP = 24;
const SIDE_ARROW_GAP_NOLABEL = 14;

/**
 * The widths of one row of the compact layout by the label each node needs (`need`): every node
 * at least the equal width `base` while the row has room for that, else exactly its need plus an
 * equal share of what is left. A row is wrapped so that its needs fit (`wrapLayer`); only a node
 * whose name alone is wider than `room` has less, a row of its own as wide as `room`, where its
 * label ends in an ellipsis. The widths and the gaps never exceed `room`.
 */
function rowWidths(need: readonly number[], base: number, room: number, gap: number): number[] {
  const space = room - Math.max(0, need.length - 1) * gap;
  const sum = (ws: readonly number[]) => ws.reduce((total, w) => total + w, 0);
  const atLeastBase = need.map((w) => Math.max(w, base));
  if (sum(atLeastBase) <= space) return atLeastBase;
  if (sum(need) <= space) {
    const share = Math.floor((space - sum(need)) / need.length);
    return need.map((w) => w + share);
  }
  const total = sum(need);
  return need.map((w) => Math.max(1, Math.floor((w * space) / total)));
}

/**
 * The rows of one layer of the compact layout: the layer's nodes in their order, cut into the
 * fewest rows in which every node has the width its label needs (`need`, with `gap` between two
 * nodes, within `room`), and those rows as even in width as that number of rows allows. A node
 * that needs more than `room` by itself has a row of its own.
 */
function wrapLayer<T>(items: readonly T[], need: readonly number[], room: number, gap: number) {
  const fit = need.map((w) => Math.min(w, room));
  const pack = (capacity: number): T[][] => {
    const rows: T[][] = [];
    let row: T[] = [];
    let used = 0;
    items.forEach((item, i) => {
      const w = fit[i]!;
      if (row.length > 0 && used + gap + w > capacity) {
        rows.push(row);
        row = [];
        used = 0;
      }
      used += (row.length > 0 ? gap : 0) + w;
      row.push(item);
    });
    if (row.length > 0) rows.push(row);
    return rows;
  };
  const fewest = pack(room).length;
  if (fewest <= 1) return [items.slice()];
  // The narrowest capacity that needs no more rows than the room does: the rows come out even.
  let lo = Math.max(...fit);
  let hi = room;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (pack(mid).length <= fewest) hi = mid;
    else lo = mid + 1;
  }
  return pack(lo);
}

/** Points along a downward flow edge as `buildEdgePath` draws it: `M x y V y` or `M x y C …`. */
function flowEdgePoints(d: string): { x: number; y: number }[] {
  const v = (d.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
  const steps = 48;
  const at = (i: number) => i / steps;
  if (/^M[^A-Z]*V[^A-Z]*$/.test(d) && v.length === 3) {
    return Array.from({ length: steps + 1 }, (_, i) => ({
      x: v[0]!,
      y: v[1]! + (v[2]! - v[1]!) * at(i),
    }));
  }
  if (/^M[^A-Z]*C[^A-Z]*$/.test(d) && v.length === 8) {
    const [x0, y0, x1, y1, x2, y2, x3, y3] = v as [
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
    ];
    return Array.from({ length: steps + 1 }, (_, i) => {
      const t = at(i);
      const u = 1 - t;
      return {
        x: u * u * u * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3,
        y: u * u * u * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3,
      };
    });
  }
  return [];
}

/** An SVG path through `points` (each turn a right angle) with rounded turns of radius `r`. */
function roundedPath(points: readonly { x: number; y: number }[], r: number): string {
  const pts = points.filter(
    (p, i) => i === 0 || p.x !== points[i - 1]!.x || p.y !== points[i - 1]!.y,
  );
  const n = (value: number) => Math.round(value);
  let d = `M${n(pts[0]!.x)} ${n(pts[0]!.y)}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const [a, p, b] = [pts[i - 1]!, pts[i]!, pts[i + 1]!];
    const lenIn = Math.hypot(p.x - a.x, p.y - a.y);
    const lenOut = Math.hypot(b.x - p.x, b.y - p.y);
    const k = Math.min(r, lenIn / 2, lenOut / 2);
    const inX = p.x - ((p.x - a.x) / lenIn) * k;
    const inY = p.y - ((p.y - a.y) / lenIn) * k;
    const outX = p.x + ((b.x - p.x) / lenOut) * k;
    const outY = p.y + ((b.y - p.y) / lenOut) * k;
    d += ` L${n(inX)} ${n(inY)} Q${n(p.x)} ${n(p.y)} ${n(outX)} ${n(outY)}`;
  }
  const last = pts[pts.length - 1]!;
  return `${d} L${n(last.x)} ${n(last.y)}`;
}

/** How far a line of the compact layout keeps from the boxes it runs beside (routeAroundRows). */
const ROW_CLEAR = 12;
/** How far apart two lines of the compact layout run when they pass the same boxes. */
const ROW_LANE = 8;
/** The least gap under or over a box in which a line of the compact layout bends to its corner. */
const ROW_BEND_MIN = 16;
/** The same in a map that fits its view by narrower gaps (COMPACT_GAP_Y_TIGHT). */
const ROW_BEND_TIGHT = COMPACT_GAP_Y_TIGHT;

/**
 * What the sides of the rerouted lines cost (routeAroundRows): two lines of one box down both sides
 * of another draw a bracket around it, a crossing reads as other lines than there are, a line over
 * its target's neighbour reads as that neighbour's, and lines of different boxes down both sides of
 * one between them say nothing wrong, also where they end on one box: that costs least, once for
 * each box they pass so, however many lines there are.
 */
const ROW_BRACKET = 5;
const ROW_CROSSING = 4;
const ROW_OVER_MATE = 3;
const ROW_FACING = 2;
/** Up to this many rerouted lines every choice of sides is tried; more settle one by one. */
const ROW_SIDES_MAX = 6;

/** Points along a path drawn with M, L, H, V, Q and C, eight to a curve. */
function pathPoints(d: string): { x: number; y: number }[] {
  const out: { x: number; y: number }[] = [];
  let at = { x: 0, y: 0 };
  for (const [, cmd, args] of d.matchAll(/([MLHVQC])([^MLHVQC]*)/g)) {
    const v = (args!.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
    if (cmd === "H") at = { x: v[0]!, y: at.y };
    else if (cmd === "V") at = { x: at.x, y: v[0]! };
    else if (cmd === "M" || cmd === "L") at = { x: v[0]!, y: v[1]! };
    else {
      // A quadratic curve is the cubic one with its control points two thirds of the way.
      const end = { x: v[v.length - 2]!, y: v[v.length - 1]! };
      const c1 =
        cmd === "C"
          ? { x: v[0]!, y: v[1]! }
          : { x: at.x + ((v[0]! - at.x) * 2) / 3, y: at.y + ((v[1]! - at.y) * 2) / 3 };
      const c2 =
        cmd === "C"
          ? { x: v[2]!, y: v[3]! }
          : { x: end.x + ((v[0]! - end.x) * 2) / 3, y: end.y + ((v[1]! - end.y) * 2) / 3 };
      for (let i = 1; i < 8; i++) {
        const t = i / 8;
        const u = 1 - t;
        const mix = (k: "x" | "y") =>
          u * u * u * at[k] + 3 * u * u * t * c1[k] + 3 * u * t * t * c2[k] + t * t * t * end[k];
        out.push({ x: mix("x"), y: mix("y") });
      }
      at = end;
    }
    out.push(at);
  }
  return out;
}

/** How many times two drawn lines cross; lines that only meet at an end do not. */
function crossingsOf(
  a: readonly { x: number; y: number }[],
  b: readonly { x: number; y: number }[],
): number {
  const side = (
    p: { x: number; y: number },
    q: { x: number; y: number },
    r: { x: number; y: number },
  ) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  let count = 0;
  for (let i = 1; i < a.length; i++) {
    for (let j = 1; j < b.length; j++) {
      const [p, q, r, s] = [a[i - 1]!, a[i]!, b[j - 1]!, b[j]!];
      if (side(p, q, r) * side(p, q, s) < 0 && side(r, s, p) * side(r, s, q) < 0) count += 1;
    }
  }
  return count;
}

/**
 * A flow edge of the compact layout that would pass behind a node it does not connect (into a
 * wrapped row, or past a layer) runs instead down a channel beside the rows in between, clear of
 * their boxes, as the mockup draws `commands → io` beside `report` (`sidebar-live-*.png`). It
 * leaves its node from the bottom where the channel is under the node; else it bends out from the
 * node's bottom corner where the gap under the node has room, else from the node's side. It enters
 * its target the same way: from above where the channel is over the target, by a bend into the
 * target's top corner where the gap over it has room, else into its side.
 *
 * Which side each line takes is chosen for all of them together, by what is drawn: two lines of one
 * box keep to one side of a box they pass (along both sides of `report` they drew a bracket around
 * it, G8-DESIGN-3 and G8-DESIGN-4 N3-P2-43), no line crosses another where the sides can avoid it
 * (G8-DESIGN-7 P2-2: `checkout → util` and `commands → budget` ran down one side and crossed), so
 * lines of different boxes may take the two sides of a box (`commands → io` and `budget → io` beside
 * `core`), and a line takes the side its target is on instead of running over the target's
 * neighbour; then the shortest way, and right where that says nothing, as the mockup draws it. The
 * lines on one side run beside each other in the order of their targets: the one that ends higher
 * nearer the boxes, then the one whose target is further from that side. The other edges keep their
 * path.
 */
function routeAroundRows(
  edges: PlacedEdge[],
  placed: readonly PlacedNode[],
  placedById: ReadonlyMap<string, PlacedNode>,
  limits: { left: number; right: number },
  bendMin = ROW_BEND_MIN,
): PlacedEdge[] {
  type Plan = { i: number; from: PlacedNode; to: PlacedNode; between: PlacedNode[] };
  const plans: Plan[] = [];
  edges.forEach((pe, i) => {
    const from = placedById.get(pe.edge.from);
    const to = placedById.get(pe.edge.to);
    if (!from || !to || pe.isTestEdge || to.y < from.y + from.h) return;
    const top = from.y + from.h;
    const bottom = to.y;
    const between = placed.filter(
      (p) => p.node.level !== "tests" && p.y >= top && p.y + p.h <= bottom,
    );
    if (between.length === 0) return;
    const points = flowEdgePoints(pe.d);
    const behind = points.some((pt) =>
      between.some(
        (p) => pt.x > p.x - 1 && pt.x < p.x + p.w + 1 && pt.y > p.y - 1 && pt.y < p.y + p.h + 1,
      ),
    );
    if (behind && points.length > 0) plans.push({ i, from, to, between });
  });
  if (plans.length === 0) return edges;

  const rowMates = (box: PlacedNode) =>
    placed.filter(
      (q) => q !== box && q.node.level !== "tests" && q.y < box.y + box.h && q.y + q.h > box.y,
    );
  /** True when nothing of `box`'s row stands between its side and the channel at `x`. */
  const sideFree = (box: PlacedNode, x: number) => {
    const [a, b] = x < box.x ? [x - 2, box.x] : [box.x + box.w, x + 2];
    return rowMates(box).every((q) => q.x + q.w <= a || q.x >= b);
  };
  const over = (x: number, box: PlacedNode) => x >= box.x + 6 && x <= box.x + box.w - 6;
  const middle = (box: PlacedNode) => box.x + box.w / 2;

  type End = "straight" | "bend" | "side" | "turn";
  type Choice = {
    plan: Plan;
    right: boolean;
    x: number;
    exit: End;
    entry: End;
    y1: number;
    y2: number;
    exitBend: number;
    entryBend: number;
    beside: Set<string>;
  };
  // Within the map: a channel the clearance would put outside it keeps to its edge, as long as it
  // stays clear of the boxes it passes.
  const inside = (v: number) => Math.min(limits.right, Math.max(limits.left, v));
  /** The channel of a line on one side, clear of the lines already there; null without room. */
  const channel = (plan: Plan, right: boolean, taken: readonly Choice[]): Choice | null => {
    const { from, to, between } = plan;
    const lo = Math.min(...between.map((p) => p.x));
    const hi = Math.max(...between.map((p) => p.x + p.w));
    const gapUnder = Math.min(...between.map((p) => p.y)) - (from.y + from.h);
    const gapOver = to.y - Math.max(...between.map((p) => p.y + p.h));
    const end = (at: number, box: PlacedNode, gap: number): End =>
      over(at, box) ? "straight" : gap >= bendMin ? "bend" : sideFree(box, at) ? "side" : "turn";
    const ends = (at: number) => {
      const exit = end(at, from, gapUnder);
      const entry = end(at, to, gapOver);
      return {
        exit,
        entry,
        y1: exit === "side" ? from.y + from.h / 2 : from.y + from.h,
        y2: entry === "side" ? to.y + to.h / 2 : to.y,
      };
    };
    let x = inside(right ? hi + ROW_CLEAR : lo - ROW_CLEAR);
    for (let k = 0; k < 4; k++) {
      const { y1, y2 } = ends(x);
      const clash = taken.some(
        (l) => Math.abs(l.x - x) < ROW_LANE && Math.min(y2, l.y2) > Math.max(y1, l.y1),
      );
      const next = inside(x + (right ? ROW_LANE : -ROW_LANE));
      if (!clash || next === x) break;
      x = next;
    }
    if (right ? x < hi + 4 : x > lo - 4) return null;
    // The boxes the channel runs right beside: the outermost box of each row passed.
    const rows = new Map<number, PlacedNode>();
    for (const p of between) {
      const o = rows.get(p.y);
      if (!o || (right ? p.x + p.w > o.x + o.w : p.x < o.x)) rows.set(p.y, p);
    }
    return {
      plan,
      right,
      x,
      ...ends(x),
      exitBend: Math.max(8, Math.min(22, gapUnder - 6)),
      entryBend: Math.max(8, Math.min(22, gapOver - 6)),
      beside: new Set([...rows.values()].map((p) => p.node.id)),
    };
  };

  /** The lines as drawn with these channels, in the order of `choices`. */
  const draw = (choices: readonly Choice[]): string[] => {
    // Where each bend meets its box: the line of the outermost channel nearest the box's corner,
    // so the bends of one box nest without crossing.
    const bendAt = new Map<Choice, { exit?: number; entry?: number }>();
    const corners = (pick: (c: Choice) => PlacedNode, end: "exit" | "entry") => {
      const groups = new Map<string, Choice[]>();
      for (const c of choices) {
        if (c[end] !== "bend") continue;
        const key = `${pick(c).node.id}|${c.right}`;
        groups.set(key, [...(groups.get(key) ?? []), c]);
      }
      for (const group of groups.values()) {
        group.sort((a, b) => (a.right ? b.x - a.x : a.x - b.x));
        group.forEach((c, k) => {
          const box = pick(c);
          const at = c.right
            ? Math.max(box.x + 8, box.x + box.w - 8 - k * ROW_LANE)
            : Math.min(box.x + box.w - 8, box.x + 8 + k * ROW_LANE);
          bendAt.set(c, { ...bendAt.get(c), [end]: at });
        });
      }
    };
    corners((c) => c.plan.from, "exit");
    corners((c) => c.plan.to, "entry");
    return choices.map((c) => {
      const { i, from, to, between } = c.plan;
      const points = flowEdgePoints(edges[i]!.d);
      const start = points[0]!;
      const end = points[points.length - 1]!;
      const x = c.x;
      const yA = from.y + from.h + (Math.min(...between.map((p) => p.y)) - from.y - from.h) / 2;
      const lastBottom = Math.max(...between.map((p) => p.y + p.h));
      const yB = lastBottom + (to.y - lastBottom) / 2;
      const route: { x: number; y: number }[] = [];
      let head = "";
      let tail = "";
      const y0 = from.y + from.h;
      if (c.exit === "straight") route.push({ x, y: y0 });
      else if (c.exit === "bend") {
        const px = bendAt.get(c)?.exit ?? x;
        const b = c.exitBend;
        head = `M${n1(px)} ${n1(y0)} C${n1(px)} ${n1(y0 + b / 2)}, ${n1(x)} ${n1(y0 + b / 2)}, ${n1(x)} ${n1(y0 + b)}`;
        route.push({ x, y: y0 + b });
      } else if (c.exit === "side") {
        route.push({ x: x < from.x ? from.x : from.x + from.w, y: c.y1 }, { x, y: c.y1 });
      } else route.push(start, { x: start.x, y: yA }, { x, y: yA });
      if (c.entry === "straight") route.push({ x, y: to.y });
      else if (c.entry === "bend") {
        const qx = bendAt.get(c)?.entry ?? x;
        const b = c.entryBend;
        route.push({ x, y: to.y - b });
        tail = ` C${n1(x)} ${n1(to.y - b / 2)}, ${n1(qx)} ${n1(to.y - b / 2)}, ${n1(qx)} ${n1(to.y)}`;
      } else if (c.entry === "side") {
        route.push({ x, y: c.y2 }, { x: x < to.x ? to.x : to.x + to.w, y: c.y2 });
      } else route.push({ x, y: yB }, { x: end.x, y: yB }, end);
      const d = roundedPath(route, 4);
      return (head ? head + d.replace(/^M/, " L") : d) + tail;
    });
  };

  const planned = new Set(plans.map((p) => p.i));
  const others = edges.filter((_, i) => !planned.has(i)).map((pe) => pathPoints(pe.d));
  type Drawn = { choices: Choice[]; lines: string[]; score: number; cost: number };
  /** The lines with each plan on its side (`rights[k]`), and what that costs. */
  const tried = (rights: readonly boolean[]): Drawn => {
    const nearFirst = plans
      .map((plan, k) => ({ plan, right: rights[k]! }))
      .sort(
        (a, b) =>
          a.plan.to.y - b.plan.to.y ||
          (a.right === b.right
            ? (a.right ? 1 : -1) * (middle(a.plan.to) - middle(b.plan.to))
            : 0) ||
          b.plan.from.y - a.plan.from.y ||
          a.plan.i - b.plan.i,
      );
    const choices: Choice[] = [];
    let score = 0;
    let cost = 0;
    for (const { plan, right } of nearFirst) {
      // The other side where this one has no room.
      const c = channel(plan, right, choices) ?? channel(plan, !right, choices);
      if (c) choices.push(c);
    }
    const lines = draw(choices);
    const drawn = lines.map(pathPoints);
    const weight = { straight: 0, bend: 0, side: 1, turn: 2 };
    // The boxes that lines of different boxes run down both sides of, each once.
    const faced = new Set<string>();
    choices.forEach((c, k) => {
      const { from, to } = c.plan;
      score += weight[c.exit] + weight[c.entry];
      cost += Math.abs(middle(from) - c.x) + Math.abs(middle(to) - c.x);
      if (c.entry !== "straight" && !sideFree(to, c.x)) score += ROW_OVER_MATE;
      for (let j = 0; j < k; j++) {
        const o = choices[j]!;
        score += ROW_CROSSING * crossingsOf(drawn[j]!, drawn[k]!);
        if (o.right === c.right) continue;
        const both = [...o.beside].filter((id) => c.beside.has(id));
        if (both.length > 0 && o.plan.from === from) score += ROW_BRACKET;
        else for (const id of both) faced.add(id);
      }
      for (const other of others) score += ROW_CROSSING * crossingsOf(other, drawn[k]!);
    });
    score += ROW_FACING * faced.size;
    return { choices, lines, score, cost };
  };
  const better = (a: Drawn, b: Drawn) =>
    a.score < b.score || (a.score === b.score && a.cost < b.cost - 1e-6);

  // Every line right first, so a tie keeps it there.
  let sides = plans.map(() => true);
  let best = tried(sides);
  if (plans.length <= ROW_SIDES_MAX) {
    for (let mask = 1; mask < 1 << plans.length; mask++) {
      const next = tried(plans.map((_, k) => (mask & (1 << k)) === 0));
      if (better(next, best)) best = next;
    }
  } else {
    for (let pass = 0; pass < 3; pass++) {
      let changed = false;
      for (let k = 0; k < plans.length; k++) {
        const flipped = sides.map((right, j) => (j === k ? !right : right));
        const next = tried(flipped);
        if (!better(next, best)) continue;
        best = next;
        sides = flipped;
        changed = true;
      }
      if (!changed) break;
    }
  }

  const out = [...edges];
  best.choices.forEach((c, k) => {
    const pe = edges[c.plan.i]!;
    out[c.plan.i] = { ...pe, d: best.lines[k]!, labelX: c.x, labelY: (c.y1 + c.y2) / 2 };
  });
  return out;
}

/** A coordinate of a path, rounded to a tenth of a pixel. */
function n1(v: number): string {
  return String(Math.round(v * 10) / 10);
}

/**
 * Compact layout for the sidebar `lemon.map` view (240–296 px) and the session window's mini map
 * (`WHERE IN THE CODE`, 180–324 px). Hides node labels below 200 px width (section 12.8, P6).
 * Layers run top to bottom, each in the tab's order (orderLayers, section 12.6); a layer whose
 * labels do not fit the width in one row wraps onto more rows, read left to right and top to
 * bottom in the layer's order, and the map grows in height.
 */
export function computeCompactLayout(
  graph: FlowGraph,
  width: number,
  height: number,
  /**
   * The width a node needs to show its whole label (the mini map estimates it from the name, the
   * icon and the step marker). With it, each node is as wide as its label: a layer without room
   * for all of them wraps onto more rows, and the tests lane widens for its own names as far as
   * the flow keeps room for its widest one. Only a name wider than the view by itself is cut.
   * Below 200 px, where the map has no labels, it is not used.
   */
  labelWidth?: (node: FlowNode) => number,
  /** Nodes this high, with gaps as narrow as COMPACT_GAP_Y_TIGHT (computeFitLayout). */
  tight?: { nodeH: number },
): CompactLayout {
  const safeW = Math.max(120, Math.round(width));
  const safeH = Math.max(110, Math.round(height));
  const hideLabels = safeW < COMPACT_LABEL_MIN_WIDTH;
  const need =
    labelWidth && !hideLabels ? (n: FlowNode) => Math.max(1, Math.ceil(labelWidth(n))) : null;

  const visible = graph.nodes.filter(
    (n) => !n.open && n.level !== "other" && n.level !== "external",
  );
  const laneTests = visible
    .filter((n) => n.level === "tests")
    .sort((a, b) => a.id.localeCompare(b.id));
  const main = visible.filter((n) => n.level !== "tests");

  if (main.length === 0 && laneTests.length === 0) {
    return { width: safeW, height: safeH, hideLabels, nodes: [], edges: [], tabOrder: [] };
  }

  const byLayer = new Map<number, FlowNode[]>();
  for (const n of main) {
    const l = graph.layers[n.id] ?? 0;
    const list = byLayer.get(l) ?? [];
    list.push(n);
    byLayer.set(l, list);
  }
  const layerNums = [...byLayer.keys()].sort((a, b) => a - b);
  // The order within each layer is the tab's (orderLayers), by where the nodes stand in their
  // layer as a share of it: wrapping moves x, so the index, not the pixel, says where a node is,
  // and a layer of two and a layer of five read on one scale. A wrapped layer keeps this order.
  const parentFace = new Map(graph.nodes.map((n) => [n.id, n.face]));
  const ordered = orderLayers(
    layerNums.map((l) => byLayer.get(l)!),
    {
      parentOf: (n) => n.parent,
      keyOf: (n) => n.id,
      isFace: (n) => n.parent !== null && parentFace.get(n.parent) === n.path,
      idsOf: (n) => [n.id],
      ...linksOf(graph.edges),
      place: (layer, at) => layer.forEach((n, i) => at.set(n.id, (i + 0.5) / layer.length)),
    },
  );
  layerNums.forEach((l, i) => byLayer.set(l, ordered[i]!));

  const padX = hideLabels ? 6 : 8;
  const padY = 4;
  const gapX = hideLabels ? 6 : 8;
  const hasTests = laneTests.length > 0;
  const inner = safeW - padX * 2;
  // The tests lane is as wide as its widest name, as far as the flow keeps room for its own widest
  // name, and at most half the map.
  const baseLaneW = hasTests ? (hideLabels ? 28 : Math.min(68, Math.round(safeW * 0.22))) : 0;
  const laneW =
    hasTests && need
      ? Math.max(
          baseLaneW,
          Math.min(
            Math.max(...laneTests.map(need)),
            inner - 8 - Math.max(0, ...main.map(need)),
            Math.floor(inner / 2),
          ),
        )
      : baseLaneW;
  const mainW = inner - (hasTests ? laneW + 8 : 0);

  // A layer whose nodes use each other keeps a wider gap between its nodes, so the arrow across it
  // shows (G8-DESIGN-2 N-P2-7).
  const layerOf = new Map(main.map((n) => [n.id, graph.layers[n.id] ?? 0]));
  const joinedLayers = new Set(
    graph.edges
      .filter((e) => layerOf.has(e.from) && layerOf.get(e.from) === layerOf.get(e.to))
      .filter((e) => e.from !== e.to)
      .map((e) => layerOf.get(e.from)!),
  );
  const gapOf = (layer: number) =>
    joinedLayers.has(layer) ? (hideLabels ? SIDE_ARROW_GAP_NOLABEL : SIDE_ARROW_GAP) : gapX;

  // One row per layer, or more where the layer's labels do not fit the width in one row.
  const rows: { layer: number; nodes: FlowNode[]; wrapped: boolean }[] = [];
  for (const l of layerNums) {
    const layer = byLayer.get(l)!;
    const parts = need ? wrapLayer(layer, layer.map(need), mainW, gapOf(l)) : [layer];
    parts.forEach((nodes, i) => rows.push({ layer: l, nodes, wrapped: i > 0 }));
  }

  // The layers spread over the height the view offers, each gap at least COMPACT_GAP_Y_MIN and at
  // most COMPACT_GAP_Y_MAX, and the map is as tall as its rows: a map of one or two layers does not
  // stand over an empty box as tall as the view (G8-DESIGN-3 N3-P2-20). The rows of a wrapped layer
  // stay close.
  const layerCount = Math.max(1, layerNums.length);
  const wraps = rows.filter((r) => r.wrapped).length;
  const nodeH = hideLabels
    ? 18
    : (tight?.nodeH ?? (safeH < 126 ? COMPACT_NODE_H_LOW : COMPACT_NODE_H));
  const rowsH = padY * 2 + Math.max(1, rows.length) * nodeH;
  // Where the map fits by it, the rows of a wrapped layer come as close as the layers do.
  const tightGap = Math.floor((safeH - rowsH) / Math.max(1, rows.length - 1));
  const wrapGap = tight
    ? Math.min(WRAP_GAP_Y, Math.max(COMPACT_GAP_Y_TIGHT, tightGap))
    : WRAP_GAP_Y;
  const fixedH = rowsH + wraps * wrapGap;
  const gapY =
    layerCount > 1
      ? Math.min(
          COMPACT_GAP_Y_MAX,
          Math.max(
            tight ? COMPACT_GAP_Y_TIGHT : COMPACT_GAP_Y_MIN,
            Math.floor((safeH - fixedH) / (layerCount - 1)),
          ),
        )
      : 0;
  const laneH = hasTests ? padY * 2 + laneTests.length * (nodeH + 8) - 8 : 0;
  const actualH = Math.max(fixedH + (layerCount - 1) * gapY, laneH);

  const placed: PlacedNode[] = [];
  const placedById = new Map<string, PlacedNode>();

  let y = padY;
  rows.forEach((row, rowIdx) => {
    if (rowIdx > 0) y += nodeH + (row.wrapped ? wrapGap : gapY);
    const count = row.nodes.length;
    const gap = gapOf(row.layer);
    const maxW = Math.max(
      hideLabels ? 18 : 48,
      Math.floor((mainW - Math.max(0, count - 1) * gap) / count),
    );
    const nodeW = hideLabels ? Math.min(34, maxW) : Math.min(104, maxW);
    const widths = need ? rowWidths(row.nodes.map(need), nodeW, mainW, gap) : null;
    const totalW =
      (widths ? widths.reduce((sum, w) => sum + w, 0) : count * nodeW) +
      Math.max(0, count - 1) * gap;
    let x = padX + Math.max(0, Math.floor((mainW - totalW) / 2));

    row.nodes.forEach((n, i) => {
      const w = widths?.[i] ?? nodeW;
      const p: PlacedNode = { node: n, x, y, w, h: nodeH, layer: row.layer, unreached: false };
      placed.push(p);
      placedById.set(n.id, p);
      x += w + gap;
    });
  });

  if (hasTests) {
    const tx = padX + mainW + 8;
    const midY = Math.max(padY, Math.floor(actualH / 2 - (laneTests.length * (nodeH + 6)) / 2));
    laneTests.forEach((n, idx) => {
      const p: PlacedNode = {
        node: n,
        x: tx,
        y: midY + idx * (nodeH + 8),
        w: laneW,
        h: nodeH,
        layer: layerNums.length,
        unreached: false,
      };
      placed.push(p);
      placedById.set(n.id, p);
    });
  }

  const edges = routeAroundRows(
    buildEdges(graph, placedById, new Map()).filter((e) => !e.isTestEdge),
    placed,
    placedById,
    { left: 2, right: hasTests ? padX + mainW + 4 : safeW - 2 },
    tight ? ROW_BEND_TIGHT : ROW_BEND_MIN,
  );
  const tabOrder = [...placed]
    .sort(
      (a, b) => a.layer - b.layer || a.y - b.y || a.x - b.x || a.node.id.localeCompare(b.node.id),
    )
    .map((p) => p.node.id);

  return {
    width: safeW,
    height: actualH,
    hideLabels,
    nodes: placed,
    edges,
    tabOrder,
  };
}

/**
 * The compact layout of a view that keeps the map within `height` (the sidebar's, MiniMap `fit`).
 * Up to `TIGHT_LAYERS` layers fit by less room between them, then in lower boxes; the text stays as
 * large as it is (G8-DESIGN-8 P2-35: a map of six modules opened with its lowest box out of sight
 * and an arrow into nothing). Null where the map has to scroll.
 */
export function computeFitLayout(
  graph: FlowGraph,
  width: number,
  height: number,
  labelWidth?: (node: FlowNode) => number,
): CompactLayout | null {
  const whole = computeCompactLayout(graph, width, height, labelWidth);
  if (whole.height <= height) return whole;
  const layers = new Set(whole.nodes.filter((n) => n.node.level !== "tests").map((n) => n.layer))
    .size;
  if (layers > TIGHT_LAYERS) return null;
  for (const nodeH of [COMPACT_NODE_H, COMPACT_NODE_H_LOW, COMPACT_NODE_H_LEAST]) {
    const close = computeCompactLayout(graph, width, height, labelWidth, { nodeH });
    if (close.height <= height) return close;
  }
  return null;
}

type Point = { x: number; y: number };

/** The vertical channels a drawn line runs down (`M x y L x y Q … L x y`, or `M x y V y`). */
function lanesOf(d: string): Lane[] {
  const out: Lane[] = [];
  let at: Point | null = null;
  for (const [, command, args] of d.matchAll(/([MLVQC])([^MLVQC]*)/g)) {
    const v = (args!.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
    const next: Point = command === "V" ? { x: at!.x, y: v[0]! } : { x: v.at(-2)!, y: v.at(-1)! };
    if (at && (command === "L" || command === "V") && next.x === at.x) {
      out.push({ x: at.x, y1: Math.min(at.y, next.y), y2: Math.max(at.y, next.y) });
    }
    at = next;
  }
  return out;
}

/** How near a box a step line may turn, the widest first: rows of the sidebar's map stand close. */
const STEP_TURNS = [ROUTE_TURN, ROW_BEND_MIN / 2, ROUTE_CLEAR / 2];
/** How far it keeps from the lines beside it: as in the map of the tab, else as in the sidebar's. */
const STEP_SPACINGS = [LANE_SPACING, ROW_LANE, ROW_LANE / 2, 0];

/** The way of a step from `start` down to `end` around `boxes`, clear of the drawn lines if it can. */
function stepAround(
  start: Point,
  end: Point,
  boxes: readonly Box[],
  limits: { left: number; right: number },
  taken: readonly Lane[],
): Point[] | null {
  const margins = [limits.left, limits.right];
  for (const spacing of STEP_SPACINGS) {
    for (const turn of STEP_TURNS) {
      const route = routeAround(start, end, boxes, limits, end.y - turn, taken, null, {
        turn,
        spacing,
        margins,
      });
      if (route) return route;
    }
  }
  return null;
}

/**
 * The way of a step between two boxes side by side with others between them: under the row, else
 * over it, from the middle of one to the middle of the other.
 */
function stepBeside(a: Box, b: Box, boxes: readonly Box[]): Point[] | null {
  const [xa, xb] = [Math.round(a.x + a.w / 2), Math.round(b.x + b.w / 2)];
  const [l, r] = [Math.min(xa, xb), Math.max(xa, xb)];
  const top = Math.min(a.y, b.y);
  const bottom = Math.max(a.y + a.h, b.y + b.h);
  const row = [
    a,
    b,
    ...boxes.filter((o) => o.x < r && o.x + o.w > l && o.y < bottom && o.y + o.h > top),
  ];
  const under = Math.max(...row.map((o) => o.y + o.h));
  const over = Math.min(...row.map((o) => o.y));
  for (const turn of STEP_TURNS) {
    for (const [y, ya, yb] of [
      [under + turn, a.y + a.h, b.y + b.h],
      [over - turn, a.y, b.y],
    ] as const) {
      const route = [
        { x: xa, y: Math.round(ya) },
        { x: xa, y: Math.round(y) },
        { x: xb, y: Math.round(y) },
        { x: xb, y: Math.round(yb) },
      ];
      const kept = boxes.map((o) => ({ ...o, y: o.y - turn / 2, h: o.h + turn }));
      if (y > 0 && !kept.some((o) => crosses(polylinePoints(route), o))) return route;
    }
  }
  return null;
}

/** One stretch of the agent path that no line of the map joins: drawn on its own. */
export interface PathStepLine {
  from: string;
  to: string;
  d: string;
}

/**
 * The agent path between two of its steps that no drawn line joins, either way (section 12.7: the
 * path is "a line in the tool's color through" its nodes). The path walks the import lines where
 * they are; between two boxes no import joins (an agent reads a file, then the test lane) it was
 * only its numbered markers, while the legend promised a line (G8-DESIGN-3 N3-P2-36). Each stretch
 * runs from the side of one box that faces the other to the facing side of the other, curved, once
 * however often the path walks it, and around a box that stands between them, in no channel of
 * `lines`, the lines that are drawn. Straight behind it, `total.ts -> format.ts` read as two lines,
 * one into the box between and one out of it. The tests lane draws no lines (section 12.2), the path's neither:
 * its steps there are their markers, as in `map-modules-*.png`. `steps` is the step numbers of each box (`pathSteps`);
 * `joined(a, b)` says whether a drawn line joins two boxes, in either direction.
 */
export function pathStepLines(
  boxes: readonly Pick<PlacedNode, "node" | "x" | "y" | "w" | "h">[],
  steps: ReadonlyMap<string, readonly number[]>,
  joined: (a: string, b: string) => boolean,
  lines: readonly { d: string }[],
  limits: { left: number; right: number },
): PathStepLine[] {
  const taken = lines.flatMap((line) => lanesOf(line.d));
  const order: string[] = [];
  for (const [id, nums] of steps) for (const n of nums) order[n - 1] = id;
  const byId = new Map(boxes.map((b) => [b.node.id, b]));
  const seen = new Set<string>();
  const out: PathStepLine[] = [];
  for (let i = 1; i < order.length; i++) {
    const [fromId, toId] = [order[i - 1], order[i]];
    if (fromId === undefined || toId === undefined || fromId === toId) continue;
    const pair = [fromId, toId].sort().join("|");
    if (seen.has(pair)) continue;
    seen.add(pair);
    const a = byId.get(fromId);
    const b = byId.get(toId);
    if (!a || !b || joined(fromId, toId)) continue;
    if (a.node.level === "tests" || b.node.level === "tests") continue;
    const r = (v: number) => Math.round(v);
    const others = boxes.filter((o) => o !== a && o !== b);
    let d: string;
    if (b.y >= a.y + a.h || b.y + b.h <= a.y) {
      const down = b.y >= a.y + a.h;
      const x1 = a.x + a.w / 2;
      const y1 = down ? a.y + a.h : a.y;
      const x2 = b.x + b.w / 2;
      const y2 = down ? b.y : b.y + b.h;
      const ym = (y1 + y2) / 2;
      d = `M${r(x1)} ${r(y1)}C${r(x1)} ${r(ym)} ${r(x2)} ${r(ym)} ${r(x2)} ${r(y2)}`;
      if (others.some((o) => crosses(flowEdgePoints(d), o))) {
        const [start, end] = [
          { x: r(x1), y: r(y1) },
          { x: r(x2), y: r(y2) },
        ].sort((p, q) => p.y - q.y) as [Point, Point];
        const route = stepAround(start, end, others, limits, taken);
        if (route) {
          taken.push({ x: route[2]!.x, y1: route[2]!.y, y2: route[3]!.y });
          d = roundedPath(down ? route : route.reverse(), 6);
        }
      }
    } else {
      const right = b.x >= a.x + a.w / 2;
      const x1 = right ? a.x + a.w : a.x;
      const y1 = a.y + a.h / 2;
      const x2 = right ? b.x : b.x + b.w;
      const y2 = b.y + b.h / 2;
      const xm = (x1 + x2) / 2;
      d = `M${r(x1)} ${r(y1)}C${r(xm)} ${r(y1)} ${r(xm)} ${r(y2)} ${r(x2)} ${r(y2)}`;
      if (others.some((o) => crosses(flowEdgePoints(d), o))) {
        const route = stepBeside(a, b, others);
        if (route) d = roundedPath(route, 6);
      }
    }
    out.push({ from: fromId, to: toId, d });
  }
  return out;
}
