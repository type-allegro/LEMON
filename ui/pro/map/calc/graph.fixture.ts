// Graphs for the tests, built from a list of files and who uses whom as the host builds them
// (docs/extension.md sections 12.2 and 12.6; host/src/flow/view.rs and cluster.rs).
import type { FlowEdge, FlowGraph, FlowNode } from "../../../../shared/flow.ts";

export interface Made {
  files: readonly string[];
  /** `[a, b]`: the file a uses the file b. */
  uses?: readonly (readonly [string, string])[];
  entries?: readonly string[];
  tests?: readonly { path: string; result: "passed" | "failed" | "not-run" }[];
  others?: readonly string[];
  /** The clusters that open by themselves. */
  opened?: readonly string[];
}

const dirOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));
const topOf = (path: string) => (path.includes("/") ? path.slice(0, path.indexOf("/")) : "");
const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const idOf = (kind: string, dir: string) => `${kind}:${dir}/`;

const node = (id: string, level: FlowNode["level"], path: string, more: Partial<FlowNode>) => ({
  id,
  level,
  path,
  name: nameOf(path) || "(root)",
  language: "ts" as const,
  entry: null,
  face: null,
  files: 0,
  modules: 0,
  lines: 0,
  unresolved: 0,
  parent: null,
  openable: false,
  open: false,
  tests: null,
  ...more,
});

export function graphOf(made: Made): FlowGraph {
  const entries = new Set(made.entries);
  const counts = new Map<string, number>();
  for (const path of made.files) counts.set(topOf(path), (counts.get(topOf(path)) ?? 0) + 1);
  const modules = new Set(made.files.map(dirOf));
  const clustered = made.files.length > 400 || modules.size > 60;
  const clusters = new Set(
    clustered
      ? [...counts]
          .filter(([, files]) => files > 40)
          .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
          .slice(0, 24)
          .map(([dir]) => dir)
      : [],
  );
  const holder = (top: string) =>
    !clustered ? idOf("d", top) : clusters.has(top) ? idOf("c", top) : "c:~smaller/";
  const nodes: FlowNode[] = [];
  const holders = new Map<string, string[]>();
  for (const top of counts.keys()) {
    const id = holder(top);
    holders.set(id, [...(holders.get(id) ?? []), top]);
  }
  for (const [id, tops] of holders) {
    const files = tops.reduce((sum, top) => sum + counts.get(top)!, 0);
    const smaller = id === "c:~smaller/";
    nodes.push(
      node(id, clustered ? "cluster" : "folder", smaller ? "" : tops[0]!, {
        files,
        openable: true,
        open: true,
        ...(smaller ? { name: `${tops.length} smaller folders` } : {}),
      }),
    );
  }
  for (const dir of modules)
    nodes.push(
      node(idOf("m", dir), "module", dir, { parent: holder(topOf(`${dir}/`)), open: true }),
    );
  for (const path of made.files)
    nodes.push(
      node(`f:${path}`, "file", path, {
        files: 1,
        parent: idOf("m", dirOf(path)),
        entry: entries.has(path) ? "bin" : null,
      }),
    );
  if (made.tests?.length)
    nodes.push(
      node("t:test/", "tests", "test", { files: made.tests.length, tests: [...made.tests] }),
    );
  const others = new Map<string, string[]>();
  for (const path of made.others ?? [])
    others.set(topOf(path), [...(others.get(topOf(path)) ?? []), path]);
  for (const [top, list] of others)
    nodes.push(node(idOf("o", top), "other", top, { files: list.length, face: list[0]! }));
  const edges = (made.uses ?? []).map(([from, to]): FlowEdge => ({
    from: `f:${from}`,
    to: `f:${to}`,
    kinds: ["import"],
    count: 1,
    typeOnly: false,
    cfg: false,
  }));
  return {
    revision: 1,
    level: "file",
    nodes: nodes.sort((a, b) => (a.id < b.id ? -1 : 1)),
    edges,
    entries: [...entries],
    layers: {},
    clusters: [...holders.keys()]
      .filter((id) => id.startsWith("c:"))
      .map((id) => ({
        node: id,
        files: holders.get(id)!.reduce((sum, top) => sum + counts.get(top)!, 0),
        modules: 1,
        opened: made.opened?.includes(id)
          ? { code: "flow.cluster.opened.agent", args: {}, text: "Opened: an agent works here" }
          : null,
      })),
    excluded: { patterns: [], files: 0 },
    indexing: null,
    read: 0,
  };
}

/** Numbers that look random and are the same on every run. */
export function randomFrom(seed: number): () => number {
  let state = seed >>> 0 || 1;
  return () => {
    state = (Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x9e3779b9) >>> 0;
    let t = Math.imul(state ^ (state >>> 12), 0x297a2d39);
    t = (t ^ (t >>> 15)) >>> 0;
    return t / 4294967296;
  };
}

/**
 * A project as large ones are: areas of folders, each folder on one of eight levels, whose files use
 * those of deeper levels, mostly of their own area, a few common folders, and some the other way.
 */
export function projectOfSize(files: number, folders: number, seed = 7): Made {
  const random = randomFrom(seed);
  const pick = (n: number) => Math.min(n - 1, Math.floor(random() * n));
  const areas = Math.max(1, Math.round(Math.sqrt(folders) / 2));
  const dirs = Array.from({ length: folders }, (_, i) => {
    const area = `area${String(i % areas).padStart(2, "0")}`;
    return i < areas ? area : i % 3 === 0 ? `${area}/part${i % 5}/f${i}` : `${area}/f${i}`;
  });
  const level = dirs.map((_, i) => (i < areas ? 0 : 1 + pick(7)));
  const paths = Array.from({ length: files }, (_, i) => `${dirs[i % folders]}/file${i}.ts`);
  const uses: [string, string][] = [];
  for (let i = 0; i < files; i++) {
    const from = i % folders;
    for (let k = 0; k < 3; k++) {
      // Half of the uses stay in the folder, as in real projects.
      if (random() < 0.5) {
        const j = i + folders * (1 + pick(3));
        if (j < files) uses.push([paths[i]!, paths[j]!]);
        continue;
      }
      const common = random() < 0.3;
      const inArea = Math.floor(folders / areas);
      const to = common ? folders - 1 - pick(6) : (from % areas) + areas * pick(inArea);
      if (level[to]! <= level[from]! && random() > 0.04) continue;
      const j = to + folders * pick(Math.floor(files / folders));
      if (to !== from && paths[j]) uses.push([paths[i]!, paths[j]!]);
    }
  }
  return { files: paths, uses, entries: paths.slice(0, 2) };
}

/** Every folder uses many of the next ones and some of the last: far more than a project does. */
export function denseProject(files: number, folders: number, seed = 7): Made {
  const random = randomFrom(seed);
  const tops = Math.max(1, Math.round(Math.sqrt(folders) / 2));
  const dirs = Array.from({ length: folders }, (_, i) => {
    const top = `area${String(i % tops).padStart(2, "0")}`;
    const mid = `part${Math.floor(i / tops) % 7}`;
    return i < tops ? top : i % 3 === 0 ? `${top}/${mid}/f${i}` : `${top}/f${i}`;
  });
  const paths = Array.from({ length: files }, (_, i) => `${dirs[i % folders]}/file${i}.ts`);
  const uses: [string, string][] = [];
  for (let i = 0; i < files; i++)
    for (let k = 0; k < 3; k++) {
      // Most uses stay near, some go to common folders, a few run backwards.
      const near = i + 1 + Math.floor(random() * 40);
      const j = random() < 0.2 ? files - 1 - Math.floor(random() * files * 0.05) : near;
      const to = random() < 0.03 ? Math.floor(random() * i) : Math.min(files - 1, j);
      if (to !== i) uses.push([paths[i]!, paths[to]!]);
    }
  return { files: paths, uses, entries: paths.slice(0, 2) };
}
