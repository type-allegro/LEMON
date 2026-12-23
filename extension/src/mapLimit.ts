// What the Project Map says when a folder does not fit in it (docs/extension.md section 12.6): the
// thing that helps in that state. The page says it by its own estimate before it asks the host, the
// extension by the host's graph.
import type { FlowGraph } from "./shared/flow";
import type { Coded } from "./shared/journal";

/** The most boxes a map shows. */
export const MAX_BOXES = 300;

/** A folder with more parts has no room beside the boxes of the map's top level (24 clusters). */
const PARTS_THAT_FIT = 250;

const args = { limit: MAX_BOXES };

/** Another folder is open, and closing the others makes room for `node` in a map of `boxes`. */
function closingHelps(graph: FlowGraph, node: string, boxes: number): boolean {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const above = (id: string): string[] => {
    const out: string[] = [];
    for (let up = byId.get(id)?.parent; up && !out.includes(up); up = byId.get(up)?.parent)
      out.push(up);
    return out;
  };
  const holders = new Set([node, ...above(node)]);
  const closed = new Set<string>();
  let inside = 0;
  for (const box of graph.nodes) {
    if (box.open) continue;
    const other = above(box.id).filter((id) => byId.get(id)?.open && !holders.has(id));
    if (other.length === 0) continue;
    inside += 1;
    // A closed folder is a box again: the outermost of the others.
    closed.add(other.at(-1)!);
  }
  return inside > 0 && boxes - inside + closed.size <= MAX_BOXES;
}

/**
 * The folder `node` with `parts` boxes stays closed, because the map would then have `boxes`. Close
 * another folder where that makes room; else the top level has fewer boxes beside the folder,
 * unless it is shown already or the folder alone is too large; else Find shows a file at the side
 * without opening its folder.
 */
export function limitNotice(graph: FlowGraph, node: string, boxes: number, parts: number): Coded {
  if (closingHelps(graph, node, boxes))
    return {
      code: "map.limit.300",
      args,
      text: `Close another folder first: the map shows at most ${MAX_BOXES} boxes.`,
    };
  if (graph.level === "cluster" || graph.level === "folder" || parts > PARTS_THAT_FIT)
    return {
      code: "map.limit.parts",
      args,
      text: `The map shows at most ${MAX_BOXES} boxes, and this folder does not fit. Find a file by its name to see it at the side.`,
    };
  // The name of the toolbar's first level (webview/map/Toolbar.tsx).
  const level: Coded =
    graph.clusters.length > 0
      ? { code: "map.level.cluster", args: {}, text: "Clusters" }
      : { code: "map.level.folder", args: {}, text: "Folders" };
  return {
    code: "map.limit.level",
    args: { ...args, level },
    text: `The map shows at most ${MAX_BOXES} boxes, and this folder would make it more. Choose ${level.text}, then open it there.`,
  };
}

/** The same for the file `node` that Find found in a closed folder: the side panel shows it. */
export function foundNotice(graph: FlowGraph, node: string, boxes: number): Coded {
  if (closingHelps(graph, node, boxes)) return limitNotice(graph, node, boxes, 0);
  return {
    code: "map.limit.found",
    args,
    text: `The map shows at most ${MAX_BOXES} boxes, so the folder of this file stays closed. The panel at the side shows the file.`,
  };
}
