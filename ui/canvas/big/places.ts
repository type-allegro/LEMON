// Where the features of a large plan stand (docs/canvas-timeline.md section 12, and SPEC.md 7.5 of the
// reference), in whole columns and rows. Pure: the places hang on the features and on nothing else,
// neither on how far each is nor on the window.
//
// A feature stands one row below the lowest one it comes after. Those that come after the same one are
// gathered below its middle, each with everything that comes after it, and where a row would go past
// the last column it is moved to the left by as much as it has to be.

/** A feature as far as its place hangs on it. */
export interface Tied {
  id: string;
  after: readonly string[];
}

export interface Place {
  column: number;
  row: number;
}

export interface Places {
  /** By the ID of the feature, in the order of the plan. */
  at: ReadonlyMap<string, Place>;
  /** How many columns and rows the plan takes, with those that stay free. */
  columns: number;
  rows: number;
}

/** So many columns lie beside the panel. A plan has more only when one of its rows needs them. */
const COLUMNS = 6;

/**
 * The row of each feature. The host refuses features that wait for each other in a circle; if there
 * were some, what closes the circle would not count.
 */
function rowsOf(features: readonly Tied[]): Map<string, number> {
  const byId = new Map(features.map((feature) => [feature.id, feature]));
  const rows = new Map<string, number>();
  const open = new Set<string>();
  const rowOf = (feature: Tied): number => {
    const known = rows.get(feature.id);
    if (known !== undefined) return known;
    open.add(feature.id);
    let row = 0;
    for (const id of feature.after) {
      const before = byId.get(id);
      if (before && !open.has(id)) row = Math.max(row, rowOf(before) + 1);
    }
    open.delete(feature.id);
    rows.set(feature.id, row);
    return row;
  };
  features.forEach(rowOf);
  return rows;
}

/** A feature with all that is gathered below it, in columns from its own. */
interface Tree {
  id: string;
  below: readonly { tree: Tree; column: number }[];
  /** The first and the last column that is taken, for its own row and each one below. */
  from: readonly number[];
  to: readonly number[];
}

/**
 * Puts trees side by side, as near as they fit, and none of them past the column before `edge`. Gives
 * the column of each.
 */
function beside(trees: readonly Tree[], edge = -Infinity): number[] {
  const taken: number[] = [];
  return trees.map(({ from, to }) => {
    const column = Math.max(0, ...from.map((first, i) => (taken[i] ?? edge - 1) + 1 - first));
    to.forEach((last, i) => (taken[i] = column + last));
    return column;
  });
}

function treeOf(id: string, followers: ReadonlyMap<string, readonly string[]>): Tree {
  const trees = (followers.get(id) ?? []).map((one) => treeOf(one, followers));
  const columns = beside(trees);
  // An even number leaves the column below the middle free, so that as many stand at each side.
  const half = trees.length / 2;
  if (trees.length > 0 && Number.isInteger(half)) {
    const more = Math.max(0, 2 - (columns[half]! - columns[half - 1]!));
    for (let i = half; i < columns.length; i++) columns[i]! += more;
  }
  const middle = Math.floor(((columns[0] ?? 0) + (columns.at(-1) ?? 0)) / 2);
  const below = trees.map((tree, i) => ({ tree, column: columns[i]! - middle }));
  const depth = Math.max(0, ...trees.map(({ from }) => from.length));
  /** The end of what is taken in each row below. */
  const edge = (side: "from" | "to", most: (...all: number[]) => number) =>
    Array.from({ length: depth }, (_, i) =>
      most(
        ...below.flatMap(({ tree, column }) =>
          tree[side].length > i ? column + tree[side][i]! : [],
        ),
      ),
    );
  return { id, below, from: [0, ...edge("from", Math.min)], to: [0, ...edge("to", Math.max)] };
}

export function placesOf(features: readonly Tied[]): Places {
  const rows = rowsOf(features);
  // Each one is gathered below one of those right above it: of several below the one in the middle.
  const followers = new Map<string, string[]>();
  const first: string[] = [];
  for (const { id, after } of features) {
    const above = [...new Set(after)].filter((one) => rows.get(one) === rows.get(id)! - 1);
    const under = above[(above.length - 1) >> 1];
    if (under === undefined) first.push(id);
    else followers.set(under, [...(followers.get(under) ?? []), id]);
  }

  const trees = first.map((id) => treeOf(id, followers));
  const starts = beside(trees, 0);
  let row = trees.map((tree, i) => ({ tree, column: starts[i]! }));
  const all: { id: string; column: number }[][] = [];
  const widest = Math.max(0, ...countsOf(rows));
  const last = Math.max(COLUMNS, widest) - 1;
  while (row.length > 0) {
    // Nothing stands on another one, and nothing past the last column.
    let end = -1;
    for (const one of row) end = one.column = Math.max(one.column, end + 1);
    end = last + 1;
    for (const one of row.toReversed()) end = one.column = Math.min(one.column, end - 1);
    all.push(row.map(({ tree, column }) => ({ id: tree.id, column })));
    // Those below follow the one they are gathered under to where it stands now.
    row = row.flatMap(({ tree, column }) =>
      tree.below.map((one) => ({ tree: one.tree, column: column + one.column })),
    );
  }

  // A plan that needs fewer columns stands in the middle of them.
  const taken = all.flat().map(({ column }) => column);
  const least = Math.min(...taken, last);
  const free = last - (Math.max(...taken, least) - least);
  const shift = Math.floor(free / 2) - least;
  const columns = new Map(all.flat().map(({ id, column }) => [id, column + shift]));
  return {
    at: new Map(features.map(({ id }) => [id, { column: columns.get(id)!, row: rows.get(id)! }])),
    columns: last + 1,
    rows: all.length,
  };
}

/** How many features stand in each row. */
function countsOf(rows: ReadonlyMap<string, number>): number[] {
  const counts: number[] = [];
  for (const row of rows.values()) counts[row] = (counts[row] ?? 0) + 1;
  return counts;
}
