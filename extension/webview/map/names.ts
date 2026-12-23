// The name a node of the map shows in the person's language (docs/extension.md sections 6.13 and
// 12.8): the host names the other files and the smaller folders in English, and the catalog has
// their labels. The map tab and the caption of the sidebar view both name nodes this way.
import type { FlowGraph, FlowNode, UnplacedEntry } from "../../src/shared/flow";
import type { Coded } from "../../src/shared/journal";
import { t, tc } from "../l10n";

/** The cluster of the smaller folders, as host/src/flow/cluster.rs names it. */
const SMALLER = "c:~smaller/";

/**
 * The host makes one `Other files` node per folder level (section 12.2, `o:<folder>/`): the one of
 * the workspace root is `Other files`, any other names its folder, so two of them never read alike.
 * The smaller folders are `<n> smaller folders`, and the one folder they hold when there is only
 * one, by its name (`face` lists their names): `1 smaller folder` over `scripts` named one box
 * twice (G8-DESIGN-3 N3-P2-40).
 */
export function nodeName(
  n: Pick<FlowNode, "id" | "level" | "name" | "modules"> & { path?: string; face?: string | null },
): string {
  if (n.level === "other") {
    const folder = (n.path ?? "").replace(/\/+$/, "");
    return folder === "" ? t("map.otherFiles") : t("map.otherFilesIn", { folder });
  }
  if (n.id === SMALLER) {
    const m = /^(\d+)/.exec(n.name);
    const count = m ? Number(m[1]) : n.modules || 1;
    if (count === 1 && n.face) return n.face;
    return t("map.smallerFolders", { count });
  }
  return n.name;
}

/**
 * The title of an `Other files` box in the tab (section 12.2): `Other files` when it is the only
 * one the map draws, else what tells it apart from the others, its folder (shortened in the middle
 * to `max` characters, keeping the folder's own name) and the workspace root's `Top level`. Three
 * boxes titled `Other files` (the root's, `.claude` and `.vscode`) read as one thing three times
 * (G8-DESIGN-4 N4-P2-27).
 */
export function otherTitle(n: Pick<FlowNode, "path">, alone: boolean, max: number): string {
  if (alone) return t("map.otherFiles");
  const folder = n.path.replace(/\/+$/, "");
  return folder === "" ? t("map.otherFiles.topLevel") : shortPath(folder, max);
}

/**
 * `path` in at most `max` characters, shortened in the middle (`packages/…/index.js`) so that the
 * part telling it apart from the paths of `others` stays: the file name always, then the folders
 * where it first differs from another of them (`app` of `packages/app/index.js` beside
 * `packages/api/index.js`), then its first folder, then the folders nearest the file. Each run of
 * folders left out becomes one `…`. A path that fits, or has no folder in its middle, is whole; a
 * file name longer than `max` by itself is returned whole too, for the box to cut at its end.
 */
export function shortPath(path: string, max: number, others: readonly string[] = []): string {
  if (path.length <= max) return path;
  const segs = path.split("/");
  const last = segs.length - 1;
  if (last < 2) return path;
  const render = (keep: ReadonlySet<number>) => {
    const out: string[] = [];
    segs.forEach((seg, i) => {
      if (keep.has(i)) out.push(seg);
      else if (out[out.length - 1] !== "…") out.push("…");
    });
    return out.join("/");
  };
  const differing = new Set<number>();
  for (const other of others) {
    if (other === path) continue;
    const o = other.split("/");
    let i = 0;
    while (i < last && i < o.length - 1 && o[i] === segs[i]) i++;
    if (i < last) differing.add(i);
  }
  const order = [
    ...[...differing].sort((a, b) => a - b),
    0,
    ...segs.map((_, i) => last - 1 - i).filter((i) => i > 0),
  ];
  const keep = new Set<number>([last]);
  if (render(keep).length > max) return segs[last]!;
  for (const i of order) {
    if (keep.has(i)) continue;
    keep.add(i);
    if (render(keep).length > max) keep.delete(i);
  }
  return render(keep);
}

/** What the map says of a file a `package.json` names and it draws no entry for (section 12.4). */
export function unplacedEntry(u: UnplacedEntry): string {
  const args = { manifest: u.manifest, file: u.file };
  return u.exists ? t("map.entry.unread", args) : t("map.entry.unplaced", args);
}

/** The names without a source that a node's box holds: its files, or a folder's own manifest. */
export function unplacedIn(
  graph: Pick<FlowGraph, "unplacedEntries">,
  node: Pick<FlowNode, "level" | "path">,
  files: readonly string[],
): UnplacedEntry[] {
  const folder = node.path.replace(/\/+$/, "");
  const own = folder === "" ? "package.json" : `${folder}/package.json`;
  return (graph.unplacedEntries ?? []).filter(
    (u) => files.includes(u.manifest) || (node.level === "folder" && u.manifest === own),
  );
}

const LEVELS: readonly string[] = [
  "cluster",
  "folder",
  "module",
  "file",
  "tests",
  "other",
  "external",
  "asset",
] satisfies FlowNode["level"][];

/**
 * A line naming nodes of the map, in the person's language: the caption of the sidebar view, or a
 * Run's line on a node of the tab. The extension sends each node it names with its id and level
 * beside its English name (`editingNode` and `editingLevel` beside `editing`, the same for
 * `reading` and for a Run's `path`), and the node is named as the map tab names it: by its level,
 * not by the English name.
 */
export function namedText(line: Coded, graph: FlowGraph | null): string {
  const args = { ...line.args };
  const roles = Object.keys(line.args)
    .filter((key) => key.endsWith("Node"))
    .map((key) => key.slice(0, -"Node".length));
  for (const role of roles) {
    const id = line.args[`${role}Node`];
    const level = line.args[`${role}Level`];
    if (typeof id !== "string") continue;
    const node = graph?.nodes.find((n) => n.id === id);
    if (node) args[role] = nodeName(node);
    else if (typeof level === "string" && LEVELS.includes(level)) {
      const name = String(line.args[role] ?? id);
      args[role] = nodeName({ id, level: level as FlowNode["level"], name, modules: 0 });
    }
  }
  return tc({ ...line, args });
}
