// The folders of a project, which frame each stands in and which use each other (docs/desktop.md
// section 12.3), read from `flow.graph`. The clusters are those of the host (docs/extension.md
// section 12.6), so every map of a project has the same numbers.
import type { FlowNode } from "../../../../shared/flow.ts";
import { matters } from "./marks.ts";
import type { MapInput, Marks } from "./types.ts";

/** A folder with the files that lie directly in it, or everything in a closed cluster. */
export interface Folder {
  id: string;
  kind: "folder" | "tests" | "cluster";
  path: string;
  files: string[];
  /** Files LEMON knows only the number of. */
  unnamed: number;
  /** An entry point of the project is in it. */
  entry: boolean;
  /** The frame it stands in, null for none. */
  frame: string | null;
  /** Its name in that frame; null for the files of the frame's own folder. */
  title: string | null;
}

export interface Project {
  folders: Folder[];
  /** By ID: the folder a frame is named after. */
  frames: Map<string, { path: string; title: string }>;
  /** The folder of a file, as an index into `folders`. */
  folderOf: Map<string, number>;
  /** Which folder uses which, and in how many places. */
  uses: { from: number; to: number; count: number }[];
  /** The test files with their results. */
  tests: { path: string; result: string }[];
  testFiles: number;
}

export const NO_MARKS: Marks = new Map();

export const folderPath = (path: string): string => {
  const at = path.lastIndexOf("/");
  return at < 0 ? "" : path.slice(0, at);
};
export const fileName = (path: string): string => path.slice(path.lastIndexOf("/") + 1);
/**
 * What a heading leaves out of a folder: the whole path, or the whole name of the project and of the
 * smaller folders. Null when the heading says all of it.
 */
export const leftOut = (
  heading: string | null,
  { path, title }: { path: string; title: string | null },
): string | null => {
  const whole = path || (title ?? "");
  return heading === null || heading === whole ? null : whole;
};

/** The order people read names in: capital letters do not come first, and equal ones stay apart. */
export const byName = (a: string, b: string): number => {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  return x < y ? -1 : x > y ? 1 : a < b ? -1 : a > b ? 1 : 0;
};

/**
 * Sorts by `byName`. The host sends the files in nearly this order, so most lists are only looked
 * through; the others have each name in small letters once, for a large project has very many.
 */
function sortNames(paths: string[]): string[] {
  if (paths.every((path, i) => i === 0 || byName(paths[i - 1]!, path) <= 0)) return paths;
  const low = new Map(paths.map((path) => [path, path.toLowerCase()]));
  return paths.sort((a, b) => {
    const x = low.get(a)!;
    const y = low.get(b)!;
    return x < y ? -1 : x > y ? 1 : a < b ? -1 : a > b ? 1 : 0;
  });
}

const outside = (path: string): boolean => /^(\/|\.\.(\/|$)|[A-Za-z]:)/.test(path);

/**
 * The frame of each folder: the folder above it; and for a folder that has others below it, itself,
 * so that its own files stand among them. A frame around one box says nothing, so that box stands in
 * the next frame above it, named by its way from there.
 */
export function framesOf(paths: readonly string[]): Map<string, string> {
  const above = new Set<string>();
  for (const path of paths)
    for (let up = path; up !== "";) {
      up = folderPath(up);
      if (above.has(up)) break;
      above.add(up);
    }
  const members = new Map<string, string[]>();
  for (const path of paths) {
    const frame = above.has(path) ? path : folderPath(path);
    const list = members.get(frame);
    if (list) list.push(path);
    else members.set(frame, [path]);
  }
  const depth = (path: string) => path.split("/").length;
  for (const frame of [...members.keys()].sort((a, b) => depth(b) - depth(a) || (a < b ? -1 : 1))) {
    const list = members.get(frame)!;
    if (frame === "" || list.length > 1) continue;
    let up = folderPath(frame);
    while (up !== "" && !members.has(up)) up = folderPath(up);
    members.delete(frame);
    members.set(up, [...(members.get(up) ?? []), ...list]);
  }
  const out = new Map<string, string>();
  for (const [frame, list] of members) for (const path of list) out.set(path, frame);
  return out;
}

const SMALLER = "c:~smaller/";

export function projectOf(input: MapInput): Project {
  const { graph } = input;
  const marks = input.marks ?? NO_MARKS;
  // What has others in it; files have not, and there are many of them.
  const nodes = new Map<string, FlowNode>();
  for (const node of graph.nodes) if (node.level !== "file") nodes.set(node.id, node);
  const clusters = new Map(graph.clusters.map((c) => [c.node, c]));

  const tests: Project["tests"] = [];
  let testFiles = 0;
  const isTest = new Set<string>();
  const topOf = (node: FlowNode): string | null => {
    for (let up = node.parent; up !== null; up = nodes.get(up)?.parent ?? null)
      if (clusters.has(up)) return up;
    return null;
  };

  // The files by folder. A folder of a cluster is its own, also where another has the same path.
  interface Seed {
    path: string;
    cluster: string | null;
    files: string[];
    unnamed: number;
    entry: boolean;
  }
  const seeds = new Map<string, Seed>();
  const seedOf = (path: string, cluster: string | null): Seed => {
    const known = seeds.get(path);
    if (known) return known;
    const seed: Seed = { path, cluster, files: [], unnamed: 0, entry: false };
    seeds.set(path, seed);
    return seed;
  };
  const folderAt = new Map<string, Seed>();
  const put = (path: string, cluster: string | null): Seed => {
    const seed = seedOf(folderPath(path), cluster);
    seed.files.push(path);
    folderAt.set(path, seed);
    return seed;
  };
  // Where the folder of a file that is no source belongs: to the cluster of the nearest folder above.
  const clusterAbove = (path: string): string | null => {
    if (clusters.size === 0) return null;
    for (let up = folderPath(path); ; up = folderPath(up)) {
      const seed = seeds.get(up);
      if (seed) return seed.cluster;
      if (clusters.has(`c:${up}/`)) return `c:${up}/`;
      if (up === "") return clusters.has(SMALLER) ? SMALLER : null;
    }
  };

  const parentCluster = new Map<string, string | null>();
  for (const node of graph.nodes) {
    if (node.level === "tests") {
      testFiles += node.files;
      for (const test of node.tests ?? []) {
        tests.push(test);
        isTest.add(test.path);
      }
    } else if (node.level === "file") {
      const key = node.parent ?? "";
      let cluster = parentCluster.get(key);
      if (cluster === undefined) parentCluster.set(key, (cluster = topOf(node)));
      const seed = put(node.path, cluster);
      if (node.entry !== null) seed.entry = true;
    }
  }
  const late = (path: string) => {
    if (path === "" || outside(path) || isTest.has(path) || folderAt.has(path)) return;
    put(path, clusterAbove(path));
  };
  for (const node of graph.nodes) if (node.level === "asset") late(node.path);
  for (const path of input.others ?? []) late(path);
  // What an agent works on, changed or deleted is on the map, whatever the index says of it.
  for (const path of marks.keys()) late(path);
  if (!input.others)
    for (const node of graph.nodes) {
      if (node.level !== "other") continue;
      const listed = node.face !== null && folderAt.has(node.face);
      if (node.face !== null) late(node.face);
      const seed = node.face !== null ? folderAt.get(node.face) : undefined;
      const rest = Math.max(0, node.files - (listed || seed ? 1 : 0));
      (seed ?? seedOf(node.path, clusterAbove(`${node.path}/-`))).unnamed += rest;
    }

  // A cluster opens by itself where somebody works, a check failed or the person looks (12.6).
  const opened = new Set<string>();
  for (const { node, opened: why } of graph.clusters)
    if (why || input.open?.has(node)) opened.add(node);
  const openAt = (path: string) => {
    const cluster = folderAt.get(path)?.cluster ?? null;
    if (cluster !== null) opened.add(cluster);
  };
  if (clusters.size > 0) {
    for (const [path, mark] of marks)
      if (mark.work || mark.check?.state === "failed" || mark.reach?.how === "start") openAt(path);
    if (input.selected) openAt(input.selected);
    for (const id of input.closed ?? []) opened.delete(id);
  }

  const frames: Project["frames"] = new Map();
  const folders: Folder[] = [];
  const folderOf = new Map<string, number>();
  const add = (folder: Folder) => {
    folders.push(folder);
    return folders.length - 1;
  };
  const relative = (path: string, base: string) =>
    path === base ? null : base === "" ? path : path.slice(base.length + 1);

  const free: Seed[] = [];
  const inside = new Map<string, Seed[]>();
  for (const seed of seeds.values()) {
    if (seed.files.length === 0 && seed.unnamed === 0) continue;
    if (seed.cluster === null) free.push(seed);
    else {
      const list = inside.get(seed.cluster);
      if (list) list.push(seed);
      else inside.set(seed.cluster, [seed]);
    }
  }
  const sorted = (list: Seed[]) =>
    list.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const take = (seed: Seed, id: string, frame: string | null, title: string | null) => {
    const at = add({
      id,
      kind: "folder",
      path: seed.path,
      files: sortNames(seed.files),
      unnamed: seed.unnamed,
      entry: seed.entry,
      frame,
      title,
    });
    for (const path of seed.files) folderOf.set(path, at);
  };

  const frameOf = framesOf(sorted(free).map((seed) => seed.path));
  for (const seed of free) {
    const frame = frameOf.get(seed.path)!;
    if (frame !== "" && !frames.has(`${frame}/`))
      frames.set(`${frame}/`, { path: frame, title: frame });
    const title = seed.path === "" ? input.project : relative(seed.path, frame);
    take(seed, `${seed.path}/`, frame === "" ? null : `${frame}/`, title);
  }
  for (const [cluster, list] of [...inside].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const node = nodes.get(cluster);
    const path = node?.path ?? "";
    // `(root)`, the files at the top, is the project; the smaller folders carry their own name.
    const smaller = cluster === SMALLER;
    const name = smaller ? (node?.name ?? "") : path === "" ? input.project : path;
    sorted(list);
    // A cluster of one folder has nothing to open but its files, which its box opens itself.
    if (opened.has(cluster) || list.length === 1) {
      const alone = list.length === 1;
      if (!alone) frames.set(cluster, { path, title: name });
      for (const seed of list) {
        const own = !smaller && seed.path === path;
        const title =
          alone || (smaller && seed.path === "")
            ? seed.path || input.project
            : own
              ? null
              : relative(seed.path, smaller ? "" : path);
        take(seed, `${seed.path}/`, alone ? null : cluster, title);
      }
      continue;
    }
    const at = add({
      id: cluster,
      kind: "cluster",
      path,
      files: list.flatMap((seed) => sortNames(seed.files)),
      unnamed: list.reduce((sum, seed) => sum + seed.unnamed, 0),
      entry: list.some((seed) => seed.entry),
      frame: null,
      title: name,
    });
    for (const seed of list) for (const file of seed.files) folderOf.set(file, at);
  }
  if (testFiles > 0) {
    const at = add({
      id: "tests",
      kind: "tests",
      path: "",
      files: sortNames(tests.map((test) => test.path)),
      unnamed: Math.max(0, testFiles - tests.length),
      entry: false,
      frame: null,
      title: "test",
    });
    for (const test of tests) folderOf.set(test.path, at);
  }

  nameFrames(frames);

  // An import of a whole module goes to the folder of its first file.
  const folderOfNode = new Map<string, number>();
  for (const node of graph.nodes) {
    if (node.level !== "file" && node.level !== "asset") continue;
    const at = folderOf.get(node.path);
    if (at === undefined) continue;
    folderOfNode.set(node.id, at);
    if (node.parent !== null && !folderOfNode.has(node.parent)) folderOfNode.set(node.parent, at);
  }
  const counts = new Map<number, number>();
  for (const edge of graph.edges) {
    const from = folderOfNode.get(edge.from);
    const to = folderOfNode.get(edge.to);
    if (from === undefined || to === undefined || from === to) continue;
    const key = from * folders.length + to;
    counts.set(key, (counts.get(key) ?? 0) + edge.count);
  }
  const uses = Array.from(Float64Array.from(counts.keys()).sort(), (key) => ({
    from: Math.floor(key / folders.length),
    to: key % folders.length,
    count: counts.get(key)!,
  }));
  return { folders, frames, folderOf, uses, tests, testFiles };
}

/** Each frame gets the shortest end of its path that no other one has. A name that is no path stays. */
function nameFrames(frames: Project["frames"]): void {
  let open = [...frames.values()].filter(({ path, title }) => title === path && path !== "");
  for (let words = 1; open.length > 0; words++) {
    const tails = new Map<string, number>();
    for (const { path } of frames.values()) {
      const tail = path.split("/").slice(-words).join("/");
      tails.set(tail, (tails.get(tail) ?? 0) + 1);
    }
    open = open.filter((frame) => {
      const parts = frame.path.split("/");
      frame.title = parts.slice(-words).join("/");
      return words < parts.length && tails.get(frame.title)! > 1;
    });
  }
}

/** The files a box lists although it does not show all of them. */
export const listed = (path: string, marks: Marks, selected: string | null | undefined): boolean =>
  path === selected || matters(marks.get(path));
