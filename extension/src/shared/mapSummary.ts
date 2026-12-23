// What the map says about a graph in numbers (docs/extension.md sections 6.4 and 12.8): the files
// and the modules of its index, its first entry point and when the index last read the files. None
// of them changes with the level or with what is open. The toolbar of the Project Map (`28 files ·
// read 1 min ago`) and the line under the session window's mini map (`Entry bin/cli.ts · 7 modules ·
// 28 files · updated 11:08 PM`) count the same way, so the two never disagree (G8-DESIGN-3 N3-P2-41).
import type { FlowGraph, FlowNode } from "./flow";

export interface MapSummary {
  /** The path of the first entry point, or null when the graph has none. */
  entry: string | null;
  modules: number;
  files: number;
  /** When the index last read the files (`FlowGraph.read`, host clock, Unix ms). */
  updated: number;
}

/**
 * The files of the graph's index, whatever its level and its open boxes draw of it. An older host
 * does not send the number: then the files of every box that is not open into its parts (an open
 * box's files are its parts' files) and is not an external package.
 */
export function mapFileCount(graph: Pick<FlowGraph, "nodes" | "totalFiles">): number {
  return (
    graph.totalFiles ??
    graph.nodes.reduce((sum, n) => (n.open || n.level === "external" ? sum : sum + n.files), 0)
  );
}

/** The modules a closed box stands for: itself for a module, its modules for a folder or cluster. */
function modulesOf(n: FlowNode): number {
  if (n.open) return 0;
  if (n.level === "module") return 1;
  if (n.level === "folder" || n.level === "cluster") return n.modules;
  return 0;
}

/**
 * The modules of the graph's index, whatever is drawn. An older host does not send the number: then
 * those the closed boxes stand for, none at the file level.
 */
function mapModuleCount(graph: Pick<FlowGraph, "nodes" | "totalModules">): number {
  return graph.totalModules ?? graph.nodes.reduce((sum, n) => sum + modulesOf(n), 0);
}

/**
 * The counts of a graph. `entries` holds paths (host/src/flow/view.rs); a graph that names an entry
 * by a node's ID gets that node's path.
 */
export function mapSummary(graph: FlowGraph): MapSummary {
  const first = graph.entries[0] ?? null;
  const entry = first === null ? null : (graph.nodes.find((n) => n.id === first)?.path ?? first);
  return {
    entry,
    modules: mapModuleCount(graph),
    files: mapFileCount(graph),
    updated: graph.read,
  };
}
