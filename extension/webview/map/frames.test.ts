// The dashed boxes of open folders and modules (docs/extension.md section 12.6): a frame holds the
// boxes of its own folder or module only, and covers no other box or frame, at every width. Seen in
// flowres-words-many-dark-en.png: `app/src` was drawn over the boxes of `src`.
import { describe, expect, it } from "vitest";
import type { FlowGraph } from "../../src/shared/flow";
import { computeFullLayout, fitGroups, isTopEntry, type FullLayout } from "./layout";
import {
  clusterLanesGraph,
  ledgerSuiteGraph,
  madeUpGraph,
  makeNode,
  shopGraph,
} from "./testFixtures";

/** Every frame that covers a box or a frame that is not its own, and every two boxes that overlap. */
function clashes(layout: FullLayout, graph: FlowGraph): string[] {
  const parent = new Map(graph.nodes.map((n) => [n.id, n.parent]));
  const within = (id: string, group: string) => {
    for (let cur = parent.get(id) ?? null; cur; cur = parent.get(cur) ?? null)
      if (cur === group) return true;
    return false;
  };
  type Rect = { x: number; y: number; w: number; h: number };
  const meet = (a: Rect, b: Rect) =>
    a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  const inside = (a: Rect, b: Rect) =>
    a.x >= b.x && a.y >= b.y && a.x + a.w <= b.x + b.w && a.y + a.h <= b.y + b.h;
  const out: string[] = [];
  layout.groups.forEach((g, i) => {
    for (const n of layout.nodes) {
      // An entry point stands over its cluster, not in it (section 12.6).
      const own = within(n.node.id, g.node.id) && !isTopEntry(graph, n.node);
      if (own ? !inside(n, g) : meet(n, g)) out.push(`${g.node.id} and ${n.node.id}`);
    }
    for (const o of layout.groups.slice(i + 1)) {
      const nested = within(o.node.id, g.node.id)
        ? inside(o, g)
        : within(g.node.id, o.node.id)
          ? inside(g, o)
          : !meet(g, o);
      if (!nested) out.push(`${g.node.id} and ${o.node.id}`);
    }
  });
  layout.nodes.forEach((n, i) => {
    for (const o of layout.nodes.slice(i + 1))
      if (meet(n, o)) out.push(`${n.node.id} on ${o.node.id}`);
  });
  return out;
}

/** The boxes under the line `Not reached from an entry point` that an entry point does reach. */
function wronglyUnreached(layout: FullLayout): string[] {
  const y = layout.unreachedY;
  if (y === null) return [];
  return layout.nodes.filter((n) => n.y > y && !n.unreached && n.layer >= 0).map((n) => n.node.id);
}

describe("a frame holds the boxes of its own folder or module only", () => {
  it("draws `app/src` beside `src`, and keeps the unreached under their line", () => {
    for (const width of [1540, 1200, 912, 690]) {
      const graph = shopGraph();
      const layout = computeFullLayout(graph, { width, height: 820 });
      expect(clashes(layout, graph), `at ${width}`).toEqual([]);
      expect(wronglyUnreached(layout), `at ${width}`).toEqual([]);
      expect(layout.unreachedY, `at ${width}`).not.toBeNull();
    }
  });

  it("holds for 40 made-up repositories at four widths, with and without a canvas", () => {
    const bad: string[] = [];
    for (let seed = 1; seed <= 40; seed++) {
      const graph = madeUpGraph(seed);
      for (const width of [1540, 1200, 690, undefined]) {
        const layout = computeFullLayout(graph, width ? { width, height: 820 } : {});
        const found = [...clashes(layout, graph), ...wronglyUnreached(layout)];
        if (found.length > 0) bad.push(`${seed} at ${width}: ${found.slice(0, 2).join(", ")}`);
        expect(layout.nodes.length).toBe(graph.nodes.filter((n) => !n.open).length);
      }
    }
    expect(bad.slice(0, 8), `${bad.length} of 160`).toEqual([]);
  });

  it("holds inside an open cluster with two of its modules open", () => {
    const base = ledgerSuiteGraph();
    const cluster = base.nodes.find((n) => n.level === "cluster" && !n.open)!;
    const files = ["a", "b"].flatMap((m) =>
      [0, 1, 2].map((f) => ({ id: `f:${cluster.path}${m}/f${f}.ts`, m, layer: f })),
    );
    const graph: FlowGraph = {
      ...base,
      nodes: [
        ...base.nodes.map((n) => (n === cluster ? { ...n, open: true } : n)),
        ...["a", "b"].map((m) =>
          makeNode({
            id: `m:${cluster.path}${m}/`,
            level: "module",
            path: `${cluster.path}${m}/`,
            name: m,
            parent: cluster.id,
            open: true,
          }),
        ),
        ...files.map((f) =>
          makeNode({
            id: f.id,
            level: "file",
            path: f.id.slice(2),
            name: f.id.split("/").pop()!,
            parent: `m:${cluster.path}${f.m}/`,
          }),
        ),
      ],
      layers: {
        ...base.layers,
        ...Object.fromEntries(files.map((f) => [f.id, (base.layers[cluster.id] ?? 0) + f.layer])),
      },
    };
    for (const width of [1540, 912]) {
      expect(clashes(computeFullLayout(graph, { width }), graph), `at ${width}`).toEqual([]);
    }
  });

  it("stays as wide as the canvas while the frames fit it beside or under each other", () => {
    for (const width of [1540, 1200, 912]) {
      const layout = computeFullLayout(shopGraph(), { width, height: 820 });
      expect(layout.width, `at ${width}`).toBeLessThanOrEqual(Math.ceil(width / 0.86));
    }
  });

  it("keeps a map without such a clash as it was, and grown frames apart", () => {
    const graph = shopGraph();
    const layout = computeFullLayout(graph, { width: 1540, height: 820 });
    // Two lines more in every box, as an agent's mark gives it.
    const tall = new Map(layout.nodes.map((n) => [n.node.id, n.h + 18]));
    const grown = { ...layout, groups: fitGroups(layout, tall).groups };
    expect(clashes(grown, graph)).toEqual([]);
    expect(computeFullLayout(graph, { width: 1540, height: 820 })).toEqual(layout);
  });
});

describe("the Tests and Other files boxes of a cluster stand in the lane, not in its frame", () => {
  const inLane = (n: FullLayout["nodes"][number]) =>
    n.node.level === "tests" || n.node.level === "other";
  const cases = (["cluster", "module", "file"] as const).flatMap((level) =>
    [1540, 1200, 912, 690].map((width) => [level, width] as const),
  );

  it.each(cases)("%s level at %i px: no frame is drawn over another", (level, width) => {
    const graph = clusterLanesGraph(level);
    const layout = computeFullLayout(graph, { width, height: 820 });
    const lane = layout.nodes.filter(inLane);
    expect(lane.length).toBeGreaterThan(1);
    for (const more of [0, 40]) {
      const tall = new Map(layout.nodes.map((n) => [n.node.id, n.h + more]));
      const { groups } = fitGroups(layout, tall);
      const right = Math.max(...groups.map((g) => g.x + g.w));
      for (const n of lane) expect(n.x, n.node.id).toBeGreaterThan(right);
      const flow = { ...layout, groups, nodes: layout.nodes.filter((n) => !inLane(n)) };
      if (more === 0) {
        expect(clashes(flow, graph)).toEqual([]);
        expect(groups).toEqual(layout.groups);
      }
      // A box that stands in the frame makes it grow, by its height as it is drawn.
      for (const n of flow.nodes) {
        const frame = groups.find((g) => g.node.id === n.node.parent);
        if (frame) expect(frame.y + frame.h, n.node.id).toBeGreaterThanOrEqual(n.y + n.h + more);
      }
    }
  });

  it("still counts them in the height of the map", () => {
    const layout = computeFullLayout(clusterLanesGraph("module"), { width: 1200, height: 820 });
    const last = layout.nodes.filter(inLane).sort((a, b) => b.y - a.y)[0]!;
    const { height, bottom } = fitGroups(layout, new Map([[last.node.id, layout.height + 500]]));
    expect(bottom).toBe(last.y + layout.height + 500);
    expect(height).toBeGreaterThan(bottom);
  });
});

describe("the lines around boxes", () => {
  it("have no turn aside of a few pixels where a port nearly meets its channel", () => {
    const kinks: string[] = [];
    for (let seed = 1; seed <= 40; seed++) {
      for (const width of [1540, 1200, 912, 690]) {
        for (const line of computeFullLayout(madeUpGraph(seed), { width }).edges) {
          const turns = [...line.d.matchAll(/Q(-?[\d.]+) (-?[\d.]+)/g)].map((m) => [
            +m[1]!,
            +m[2]!,
          ]);
          turns.forEach(([x, y], i) => {
            const next = turns[i + 1];
            if (next && next[1] === y && Math.abs(next[0]! - x!) < 8)
              kinks.push(`${seed} at ${width}: ${line.edge.from} to ${line.edge.to}, ${line.d}`);
          });
        }
      }
    }
    expect(kinks.length, kinks[0]).toBe(0);
  });
});
