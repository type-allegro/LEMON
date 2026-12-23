// @vitest-environment jsdom
// The order within a layer of the Project Map (docs/extension.md section 12.6), in the tab and in
// the mini map alike: barycenters in two passes, down and up, within the siblings of one parent,
// ties by path; the same graph, expansion and width always give the same positions.
import { describe, expect, it } from "vitest";
import type { FlowEdge, FlowGraph } from "../../src/shared/flow";
import { computeCompactLayout, computeFullLayout, type PlacedNode } from "./layout";
import { miniLabelWidth } from "./MiniMap";
import {
  clusteredGraph,
  expenseModulesGraph,
  ledgerSuiteGraph,
  makeNode,
  pulledGraph,
} from "./testFixtures";

interface Placed {
  nodes: PlacedNode[];
  groups?: { node: { id: string }; x: number; y: number; w: number; h: number }[];
}

function edge(from: string, to: string): FlowEdge {
  return { from, to, kinds: ["import"], count: 1, typeOnly: false, cfg: false };
}

function centerOf(lay: Placed, id: string): number {
  const p = lay.nodes.find((n) => n.node.id === id);
  if (!p) throw new Error(`${id} is not placed`);
  return p.x + p.w / 2;
}

/** Pairs of edges between the same two layers whose ends stand in opposite orders. */
function crossings(graph: FlowGraph, lay: Placed): number {
  let count = 0;
  graph.edges.forEach((e1, i) => {
    for (const e2 of graph.edges.slice(i + 1)) {
      if (e1.from === e2.from || e1.to === e2.to) continue;
      if (graph.layers[e1.from] !== graph.layers[e2.from]) continue;
      if (graph.layers[e1.to] !== graph.layers[e2.to]) continue;
      const top = centerOf(lay, e1.from) - centerOf(lay, e2.from);
      const bottom = centerOf(lay, e1.to) - centerOf(lay, e2.to);
      if (top * bottom < 0) count++;
    }
  });
  return count;
}

/** Where every box and group stands, by ID, whatever order the layout lists them in. */
function positions(lay: Placed): Record<string, [number, number, number, number]> {
  const out: Record<string, [number, number, number, number]> = {};
  for (const p of lay.nodes) out[p.node.id] = [p.x, p.y, p.w, p.h];
  for (const g of lay.groups ?? []) out[`group ${g.node.id}`] = [g.x, g.y, g.w, g.h];
  return out;
}

/** Each layer's nodes as a person reads them: row by row, top to bottom, each left to right. */
function readingOrder(graph: FlowGraph, lay: Placed): Record<number, string[]> {
  const out: Record<number, string[]> = {};
  const nodes = lay.nodes.filter((p) => graph.layers[p.node.id] !== undefined);
  for (const p of nodes.sort((a, b) => a.y - b.y || a.x - b.x)) {
    (out[graph.layers[p.node.id]!] ??= []).push(p.node.id);
  }
  return out;
}

/** The mini map's layout, with each node as wide as its label, as MiniMap asks for it. */
function miniLayout(graph: FlowGraph, width: number) {
  return computeCompactLayout(graph, width, 114, (n) => miniLabelWidth(n.name));
}

describe("section 12.6: barycenters in two passes, down and up", () => {
  it("moves a box toward the boxes below that it uses (the pass up)", () => {
    const graph = pulledGraph();
    for (const width of [undefined, 1240]) {
      const lay = computeFullLayout(graph, width === undefined ? {} : { width });
      // The pass down orders the bottom layer by the boxes above that use it.
      expect(centerOf(lay, "m:y/")).toBeLessThan(centerOf(lay, "m:x/"));
      expect(centerOf(lay, "m:x/")).toBeLessThan(centerOf(lay, "m:z/"));
      // b, which uses only z, stands right of c instead of in its key order between a and c.
      expect(centerOf(lay, "m:a/")).toBeLessThan(centerOf(lay, "m:c/"));
      expect(centerOf(lay, "m:c/")).toBeLessThan(centerOf(lay, "m:b/"));
      expect(crossings(graph, lay)).toBe(0);
    }
  });

  it("keeps a box among the siblings of its parent, wherever the boxes it uses stand", () => {
    // a (in p) uses x (in q) and b (in q) uses y (in p): the pass up would swap a and b, but a
    // stays with p's boxes, so the boxes of the folders p and q never interleave.
    const folder = (id: string) =>
      makeNode({ id, level: "folder", path: id.slice(2, -1), name: id.slice(2, -1), open: true });
    const graph: FlowGraph = {
      ...expenseModulesGraph(),
      nodes: [
        makeNode({ id: "m:e/", level: "module", path: "e", name: "e" }),
        folder("d:p/"),
        folder("d:q/"),
        makeNode({ id: "m:p/a/", level: "module", path: "p/a", name: "a", parent: "d:p/" }),
        makeNode({ id: "m:p/y/", level: "module", path: "p/y", name: "y", parent: "d:p/" }),
        makeNode({ id: "m:q/b/", level: "module", path: "q/b", name: "b", parent: "d:q/" }),
        makeNode({ id: "m:q/x/", level: "module", path: "q/x", name: "x", parent: "d:q/" }),
      ],
      edges: [
        edge("m:e/", "m:p/a/"),
        edge("m:e/", "m:q/b/"),
        edge("m:p/a/", "m:q/x/"),
        edge("m:q/b/", "m:p/y/"),
      ],
      entries: [],
      layers: { "m:e/": 0, "m:p/a/": 1, "m:q/b/": 1, "m:p/y/": 2, "m:q/x/": 2 },
    };
    const lay = computeFullLayout(graph, { width: 1240 });
    expect(centerOf(lay, "m:p/a/")).toBeLessThan(centerOf(lay, "m:q/b/"));
    expect(centerOf(lay, "m:p/y/")).toBeLessThan(centerOf(lay, "m:q/x/"));
    const p = lay.groups.find((g) => g.node.id === "d:p/")!;
    const q = lay.groups.find((g) => g.node.id === "d:q/")!;
    expect(p.x + p.w).toBeLessThanOrEqual(q.x);
  });

  it("gives the same graph, expansion and width the same positions, in any order given", () => {
    const graphs: [string, FlowGraph][] = [
      ["pulled", pulledGraph()],
      ["expense-cli modules", expenseModulesGraph()],
      ["clusters, one open", clusteredGraph(true)],
      ["clusters, all closed", clusteredGraph(false)],
      ["six packages", ledgerSuiteGraph()],
    ];
    for (const [name, graph] of graphs) {
      for (const width of [undefined, 900, 1240, 2400]) {
        const options = width === undefined ? {} : { width };
        const first = computeFullLayout(graph, options);
        expect(computeFullLayout(structuredClone(graph), options), name).toEqual(first);
        const reordered: FlowGraph = {
          ...structuredClone(graph),
          nodes: structuredClone(graph.nodes).reverse(),
          edges: structuredClone(graph.edges).reverse(),
        };
        expect(positions(computeFullLayout(reordered, options)), `${name} reordered`).toEqual(
          positions(first),
        );
      }
    }
  });
});

describe("section 12.6: the mini map orders its layers as the tab does", () => {
  it("moves a node toward the nodes below that it uses, as the tab does, on a layer that does not wrap", () => {
    const graph = pulledGraph();
    const tab = readingOrder(graph, computeFullLayout(graph, { width: 1240 }));
    for (const width of [240, 300]) {
      const lay = miniLayout(graph, width);
      // Layer 1 stands on one row.
      const ys = new Set(lay.nodes.filter((p) => graph.layers[p.node.id] === 1).map((p) => p.y));
      expect(ys.size, `${width} px`).toBe(1);
      expect(readingOrder(graph, lay)[1], `${width} px`).toEqual(["m:a/", "m:c/", "m:b/"]);
      expect(readingOrder(graph, lay), `${width} px`).toEqual(tab);
      expect(crossings(graph, lay), `${width} px`).toBe(0);
    }
  });

  it("keeps that order in a layer that wraps, read row by row", () => {
    const graph = pulledGraph((n) => `module-${n}`);
    const tab = readingOrder(graph, computeFullLayout(graph, { width: 1240 }));
    const lay = miniLayout(graph, 300);
    const ys = new Set(lay.nodes.filter((p) => graph.layers[p.node.id] === 1).map((p) => p.y));
    expect(ys.size).toBeGreaterThan(1);
    expect(readingOrder(graph, lay)).toEqual(tab);
  });

  it("gives the same graph and width the same layout, in any order given", () => {
    const graphs: [string, FlowGraph][] = [
      ["pulled", pulledGraph()],
      ["expense-cli modules", expenseModulesGraph()],
      ["clusters, one open", clusteredGraph(true)],
      ["clusters, all closed", clusteredGraph(false)],
      ["six packages", ledgerSuiteGraph()],
    ];
    for (const [name, graph] of graphs) {
      for (const width of [180, 240, 300]) {
        for (const labels of [true, false]) {
          const of = (g: FlowGraph) =>
            labels ? miniLayout(g, width) : computeCompactLayout(g, width, 114);
          const first = of(graph);
          const label = `${name} at ${width} px${labels ? ", labels" : ""}`;
          expect(of(structuredClone(graph)), label).toEqual(first);
          const reordered: FlowGraph = {
            ...structuredClone(graph),
            nodes: structuredClone(graph.nodes).reverse(),
            edges: structuredClone(graph.edges).reverse(),
          };
          expect(positions(of(reordered)), `${label}, reordered`).toEqual(positions(first));
        }
      }
    }
  });
});
