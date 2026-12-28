// The files as a tree (docs/desktop.md section 12.2): folders before files, and which rows are on
// screen while some folders are open.
import type { ChangedPath } from "../../../shared/app.ts";
import type { FlowGraph } from "../../../shared/flow.ts";
import { folderOf, nameOf } from "./paths.ts";

export interface Entry {
  path: string;
  name: string;
  /** What is in a folder; null for a file. */
  inside: readonly Entry[] | null;
}

export interface Row {
  path: string;
  name: string;
  /** 0 at the top. */
  depth: number;
  /** Whether a folder is open; null for a file. */
  open: boolean | null;
  /** Its number among the rows of its folder, from 1, and how many these are. */
  place: number;
  of: number;
}

export interface Then {
  notYet: ReadonlyMap<string, number>;
  gone: readonly string[];
}

/** The files with tests stand in a box of their own. */
const filesOf = ({ nodes, others = [] }: FlowGraph): string[] => [
  ...nodes.flatMap(({ level, path, tests }) => [
    ...(level === "file" ? [path] : []),
    ...(tests ?? []).map((test) => test.path),
  ]),
  ...others,
];

/**
 * Every file the tree shows: those of the index and those that changed today, for one that was
 * deleted is in no index. `then`: what another time had more or less than now.
 */
export function pathsOf(
  graph: FlowGraph | null,
  changed: readonly ChangedPath[],
  then: Then | null,
): string[] {
  if (graph === null) return [];
  const paths = new Set(filesOf(graph));
  for (const { path } of changed) paths.add(path);
  for (const path of then?.gone ?? []) paths.add(path);
  for (const path of then?.notYet.keys() ?? []) paths.delete(path);
  return [...paths].sort();
}

const { compare } = new Intl.Collator("en", { sensitivity: "base", numeric: true });
const inOrder = (a: Entry, b: Entry) =>
  Number(a.inside === null) - Number(b.inside === null) ||
  compare(a.name, b.name) ||
  (a.path < b.path ? -1 : 1);

export function treeOf(paths: readonly string[]): readonly Entry[] {
  const top: Entry[] = [];
  const folders = new Map<string, Entry[]>([["", top]]);
  const insideOf = (path: string): Entry[] => {
    const known = folders.get(path);
    if (known) return known;
    const inside: Entry[] = [];
    folders.set(path, inside);
    insideOf(folderOf(path)).push({ path, name: nameOf(path), inside });
    return inside;
  };
  for (const path of paths)
    insideOf(folderOf(path)).push({ path, name: nameOf(path), inside: null });
  for (const inside of folders.values()) inside.sort(inOrder);
  return top;
}

export function rowsOf(tree: readonly Entry[], isOpen: (folder: string) => boolean): Row[] {
  const rows: Row[] = [];
  const add = (entries: readonly Entry[], depth: number) =>
    entries.forEach(({ path, name, inside }, i) => {
      const open = inside && isOpen(path);
      rows.push({ path, name, depth, open, place: i + 1, of: entries.length });
      if (open) add(inside, depth + 1);
    });
  add(tree, 0);
  return rows;
}

/** The folders a file lies in, the nearest first. */
export function foldersOf(path: string): string[] {
  const folders: string[] = [];
  for (let folder = folderOf(path); folder !== ""; folder = folderOf(folder)) folders.push(folder);
  return folders;
}
export const waysTo = (paths: Iterable<string>): Set<string> =>
  new Set([...paths].flatMap(foldersOf));

/** The files that matter when a project is opened (section 12.2). */
export interface Matters {
  /** Somebody works on them now, or they are marked. */
  now: Iterable<string>;
  /** What else changed. */
  changed: Iterable<string>;
}

/**
 * The folders that are open at first: those whose files use each other. When these rows do not fit
 * the panel (`room`), or no file uses another, the way to each file that matters now, and the way to
 * what else changed only when all of that fits.
 */
export function openAtFirst(
  tree: readonly Entry[],
  { nodes, edges }: Pick<FlowGraph, "nodes" | "edges">,
  matters: Matters,
  room: number,
): Set<string> {
  const files = new Map(
    nodes.flatMap(({ id, level, path }) => (level === "file" ? [[id, path]] : [])),
  );
  const used = waysTo(
    edges.flatMap(({ from, to }) => {
      const [a, b] = [files.get(from), files.get(to)];
      return a !== undefined && b !== undefined ? [a, b] : [];
    }),
  );
  const fits = (open: ReadonlySet<string>) =>
    rowsOf(tree, (folder) => open.has(folder)).length <= room;
  if (used.size > 0 && fits(used)) return used;
  const now = waysTo(matters.now);
  const all = new Set([...now, ...waysTo(matters.changed)]);
  return fits(all) ? all : now;
}

/** The next row after `from` whose name begins with `typed`, from the top again after the last. */
export function findName(rows: readonly Row[], typed: string, from: number): number | null {
  const wanted = typed.toLowerCase();
  // With more than one letter the row that was found may be the one that is meant.
  const first = typed.length > 1 ? 0 : 1;
  for (let i = first; i < rows.length + first; i++) {
    const at = (Math.max(from, 0) + i) % rows.length;
    if (rows[at]!.name.toLowerCase().startsWith(wanted)) return at;
  }
  return null;
}
