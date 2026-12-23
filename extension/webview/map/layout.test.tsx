// @vitest-environment jsdom
// P1 (docs/extension.md section 12.10): compute coordinates twice -> identical; nodes never overlap.
import { describe, expect, it } from "vitest";
import { computeCompactLayout, computeFullLayout, type PlacedNode } from "./layout";
import { clusteredGraph, expenseModulesGraph, makeNode } from "./testFixtures";

function overlaps(a: PlacedNode, b: PlacedNode): boolean {
  return !(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y);
}

describe("P1: Project Map flow-order layout", () => {
  it("computes identical coordinates twice and places nodes without overlap on expense-cli", () => {
    const graph = expenseModulesGraph();
    const first = computeFullLayout(graph);
    const second = computeFullLayout(graph);
    expect(first).toEqual(second);

    expect(first.nodes.length).toBe(8);
    for (let i = 0; i < first.nodes.length; i++) {
      for (let j = i + 1; j < first.nodes.length; j++) {
        expect(
          overlaps(first.nodes[i]!, first.nodes[j]!),
          `${first.nodes[i]!.node.id} vs ${first.nodes[j]!.node.id}`,
        ).toBe(false);
      }
    }

    // Flow runs top to bottom: entry at top, commands below it, io at bottom, tests to the right.
    const pos = (id: string) => first.nodes.find((n) => n.node.id === id)!;
    expect(pos("f:bin/cli.ts").y).toBeLessThan(pos("m:src/commands/").y);
    expect(pos("m:src/commands/").y).toBeLessThan(pos("m:src/budget/").y);
    expect(pos("m:src/budget/").y).toBeLessThan(pos("m:src/core/").y);
    expect(pos("m:src/core/").y).toBeLessThan(pos("m:src/io/").y);
    expect(pos("t:test/").x).toBeGreaterThan(pos("m:src/report/").x + pos("m:src/report/").w);
  });

  it("lays out clustered graphs with opened clusters without overlap", () => {
    const graph = clusteredGraph(true);
    const a = computeFullLayout(graph);
    const b = computeFullLayout(graph);
    expect(a).toEqual(b);

    for (let i = 0; i < a.nodes.length; i++) {
      for (let j = i + 1; j < a.nodes.length; j++) {
        expect(
          overlaps(a.nodes[i]!, a.nodes[j]!),
          `${a.nodes[i]!.node.id} vs ${a.nodes[j]!.node.id}`,
        ).toBe(false);
      }
    }
    const openCluster = a.groups.find((g) => g.node.id === "c:packages/budget/");
    expect(openCluster?.isCluster).toBe(true);
    expect(openCluster?.openedNote?.code).toBe("flow.cluster.opened.agent");
  });

  it("marks cycle edges and separates unreached nodes below the last reached layer", () => {
    const graph = {
      ...expenseModulesGraph(),
      nodes: [
        makeNode({
          id: "f:entry.ts",
          level: "file",
          path: "entry.ts",
          name: "entry.ts",
          entry: "bin",
        }),
        makeNode({ id: "m:a/", level: "module", path: "a", name: "a" }),
        makeNode({ id: "m:b/", level: "module", path: "b", name: "b" }),
        makeNode({ id: "m:orphan/", level: "module", path: "orphan", name: "orphan" }),
      ],
      edges: [
        {
          from: "f:entry.ts",
          to: "m:a/",
          kinds: ["import" as const],
          count: 1,
          typeOnly: false,
          cfg: false,
        },
        {
          from: "m:a/",
          to: "m:b/",
          kinds: ["import" as const],
          count: 1,
          typeOnly: false,
          cfg: false,
        },
        {
          from: "m:b/",
          to: "m:a/",
          kinds: ["import" as const],
          count: 1,
          typeOnly: false,
          cfg: false,
        },
      ],
      entries: ["entry.ts"],
      layers: { "f:entry.ts": 0, "m:a/": 1, "m:b/": 1, "m:orphan/": 2 },
    };
    const lay = computeFullLayout(graph);
    expect(lay.unreachedY).not.toBeNull();
    expect(lay.edges.some((e) => e.cycle)).toBe(true);
    const orphan = lay.nodes.find((n) => n.node.id === "m:orphan/")!;
    expect(orphan.unreached).toBe(true);
    expect(orphan.y).toBeGreaterThan(lay.unreachedY!);
  });
});

describe("compact layout spaced by label width (the mini map)", () => {
  /** A row of the compact layout: its nodes by x. */
  const rows = (nodes: PlacedNode[]) => {
    const byY = new Map<number, PlacedNode[]>();
    for (const n of nodes) byY.set(n.y, [...(byY.get(n.y) ?? []), n]);
    return [...byY.values()].map((row) => row.sort((a, b) => a.x - b.x));
  };

  it("makes each node of a row as wide as its label where the row has room, without overlap", () => {
    const need = (name: string) => 40 + name.length * 7;
    const lay = computeCompactLayout(expenseModulesGraph(), 320, 206, (n) => need(n.name));
    const main = lay.nodes.filter((n) => n.node.level !== "tests");
    for (const n of main) expect(n.w, n.node.id).toBeGreaterThanOrEqual(need(n.node.name));
    for (const row of rows(main)) {
      for (let i = 1; i < row.length; i++) {
        expect(row[i]!.x, row[i]!.node.id).toBeGreaterThanOrEqual(row[i - 1]!.x + row[i - 1]!.w);
      }
    }
    for (const n of lay.nodes) expect(n.x + n.w).toBeLessThanOrEqual(lay.width);
    // Every layer fits the width, so each keeps one row, and the map keeps the height it was given.
    expect(rows(main)).toHaveLength(new Set(main.map((n) => n.layer)).size);
    expect(lay.height).toBe(206);
  });

  it("wraps a crowded layer onto more rows in its order instead of narrowing its nodes", () => {
    const need = (name: string) => 40 + name.length * 7;
    const lay = computeCompactLayout(expenseModulesGraph(), 220, 206, (n) => need(n.name));
    const main = lay.nodes.filter((n) => n.node.level !== "tests");
    for (const n of lay.nodes) {
      expect(n.w, n.node.id).toBeGreaterThanOrEqual(need(n.node.name));
      expect(n.x + n.w, n.node.id).toBeLessThanOrEqual(lay.width);
      expect(n.y + n.h, n.node.id).toBeLessThanOrEqual(lay.height);
    }
    for (let i = 0; i < lay.nodes.length; i++)
      for (let j = i + 1; j < lay.nodes.length; j++)
        expect(overlaps(lay.nodes[i]!, lay.nodes[j]!), `${i} ${j}`).toBe(false);
    // budget and report (layer 2) no longer fit side by side: budget on one row, report on the
    // next, both under commands and over core; the map grows for the extra row.
    const pos = (id: string) => main.find((n) => n.node.id === id)!;
    expect(rows(main)).toHaveLength(new Set(main.map((n) => n.layer)).size + 1);
    expect(pos("m:src/budget/").y).toBeLessThan(pos("m:src/report/").y);
    expect(pos("m:src/commands/").y + pos("m:src/commands/").h).toBeLessThan(
      pos("m:src/budget/").y,
    );
    expect(pos("m:src/report/").y + pos("m:src/report/").h).toBeLessThan(pos("m:src/core/").y);
    expect(lay.height).toBeGreaterThan(206);
    expect(lay.tabOrder.indexOf("m:src/budget/")).toBe(lay.tabOrder.indexOf("m:src/report/") - 1);
  });

  it("gives a name wider than the view a row of its own, as wide as a row can be", () => {
    const graph = expenseModulesGraph();
    const wide = (n: { name: string }) => (n.name === "budget" ? 900 : 40 + n.name.length * 7);
    const lay = computeCompactLayout(graph, 220, 206, wide);
    const main = lay.nodes.filter((n) => n.node.level !== "tests");
    const budget = main.find((n) => n.node.id === "m:src/budget/")!;
    expect(main.filter((n) => n.y === budget.y)).toEqual([budget]);
    const span = (row: PlacedNode[]) => row[row.length - 1]!.x + row[row.length - 1]!.w - row[0]!.x;
    for (const row of rows(main)) expect(budget.w).toBeGreaterThanOrEqual(span(row));
    expect(budget.w).toBeLessThan(900);
    for (const n of lay.nodes) expect(n.x + n.w, n.node.id).toBeLessThanOrEqual(lay.width);
    for (const n of main.filter((n) => n !== budget))
      expect(n.w, n.node.id).toBeGreaterThanOrEqual(wide(n.node));
  });

  it("keeps the equal widths of the mini map without an estimate", () => {
    const lay = computeCompactLayout(expenseModulesGraph(), 320, 206);
    const widths = new Set(lay.nodes.filter((n) => n.node.level !== "tests").map((n) => n.w));
    expect(widths.size).toBe(1);
  });
});
