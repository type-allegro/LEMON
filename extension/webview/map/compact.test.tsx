// @vitest-environment jsdom
// P6 (docs/extension.md section 12.10): lemon.map view at 240 px and MiniMap at 180 px -> module
// level, overlays, no visible labels below 200 px width.
import { readFileSync } from "node:fs";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FlowEdge, FlowGraph } from "../../src/shared/flow";
import type { MapOverlays, MapViewState } from "../../src/shared/messages";
import { computeCompactLayout } from "./layout";
import { MapViewPage, viewMapHeight } from "./MapViewPage";
import { MiniMap, miniLabelWidth } from "./MiniMap";
import {
  expenseModulesGraph,
  loadMapCatalog,
  makeApi,
  makeBus,
  makeNode,
  NOW,
  richOverlays,
} from "./testFixtures";

afterEach(cleanup);

describe("P6: Compact sidebar view and MiniMap", () => {
  it("shows labels and overlays at 240 px and opens the Project Map tab when clicked", () => {
    loadMapCatalog("en");
    const onSelect = vi.fn();
    const { container } = render(
      <MiniMap
        workspace="ws-expense"
        folder="/tmp/expense-cli"
        graph={expenseModulesGraph()}
        overlays={richOverlays()}
        focusPaths={["src/budget/limits.ts"]}
        width={240}
        height={206}
        showLegend
        caption="Editing commands · read budget"
        captionActor="claude-code"
        onSelectNode={onSelect}
      />,
    );

    const wrap = container.querySelector(".lm-mini-wrap")!;
    expect(wrap.getAttribute("data-hide-labels")).toBe("false");
    expect(wrap.textContent).toContain("commands");
    expect(wrap.textContent).toContain("budget");
    expect(wrap.textContent).toContain("Editing commands · read budget");
    expect(wrap.textContent).toContain("Editing");
    expect(wrap.textContent).toContain("Reading");
    expect(wrap.textContent).toContain("Agent path");

    const commands = container.querySelector<HTMLButtonElement>(
      'button[data-node="m:src/commands/"]',
    )!;
    expect(commands.className).toContain("lm-mnode-editing");

    const budget = container.querySelector<HTMLButtonElement>('button[data-node="m:src/budget/"]')!;
    expect(budget.className).toContain("lm-mnode-reading");
    expect(budget.className).toContain("lm-mnode-focus");

    fireEvent.click(budget);
    expect(onSelect).toHaveBeenCalledWith("m:src/budget/");
  });

  it("hides visible node labels below 200 px width while keeping accessible names and overlays", () => {
    loadMapCatalog("en");
    const { container } = render(
      <MiniMap
        workspace="ws-expense"
        graph={expenseModulesGraph()}
        overlays={richOverlays()}
        width={180}
        height={180}
      />,
    );

    const wrap = container.querySelector(".lm-mini-wrap")!;
    expect(wrap.getAttribute("data-hide-labels")).toBe("true");
    const nodes = [...container.querySelectorAll<HTMLButtonElement>("button[data-node]")];
    expect(nodes.length).toBeGreaterThanOrEqual(6);
    for (const btn of nodes) {
      expect(btn.querySelector(".lm-node-title")).toBeNull();
      expect(btn.textContent?.trim()).toBe("");
      expect((btn.getAttribute("aria-label") ?? "").length).toBeGreaterThan(3);
    }
    expect(container.querySelector('button[data-node="m:src/commands/"]')?.className).toContain(
      "lm-mnode-editing",
    );
  });

  it("MapViewPage renders the sidebar view and posts openTab when a node is clicked", () => {
    loadMapCatalog("en");
    const api = makeApi();
    const state: MapViewState = {
      now: NOW,
      workspace: { id: "ws-expense", root: "/tmp/expense-cli", name: "expense-cli", seq: 1 },
      graph: expenseModulesGraph(),
      overlays: richOverlays(),
      line: {
        code: "map.view.editingAndReading",
        args: { editing: "commands", reading: "budget" },
        text: "Editing commands · read budget",
      },
    };
    const { container } = render(
      <MapViewPage language="en" state={state} api={api} subscribe={makeBus().subscribe} />,
    );
    expect(container.textContent).toContain("Editing commands · read budget");
    const commands = container.querySelector<HTMLButtonElement>(
      'button[data-node="m:src/commands/"]',
    )!;
    fireEvent.click(commands);
    expect(api.posted).toContainEqual({
      type: "openTab",
      tab: "map",
      host: "local",
      workspace: "ws-expense",
      node: "m:src/commands/",
    });
  });

  it("MapViewPage without a map says so and offers the Project Map tab; without a folder it asks for one", () => {
    loadMapCatalog("en");
    const api = makeApi();
    const workspace = { id: "ws-expense", root: "/tmp/expense-cli", name: "expense-cli", seq: 1 };
    const base: MapViewState = {
      now: NOW,
      workspace,
      graph: null,
      overlays: richOverlays(),
      line: null,
    };
    const { container, rerender } = render(
      <MapViewPage language="en" state={base} api={api} subscribe={makeBus().subscribe} />,
    );
    expect(container.textContent).toContain("No source files in this map yet");
    fireEvent.click(screen.getByRole("button", { name: "Open map" }));
    expect(api.posted).toContainEqual({
      type: "openTab",
      tab: "map",
      host: "local",
      workspace: "ws-expense",
    });
    // A graph without nodes is the same state.
    rerender(
      <MapViewPage
        language="en"
        state={{ ...base, graph: { ...expenseModulesGraph(), nodes: [], edges: [] } }}
        api={api}
        subscribe={makeBus().subscribe}
      />,
    );
    expect(screen.getByRole("button", { name: "Open map" })).toBeTruthy();
    // No folder: the sentence and the one action, which asks the host for the folder picker.
    rerender(
      <MapViewPage
        language="en"
        state={{ ...base, workspace: null }}
        api={api}
        subscribe={makeBus().subscribe}
      />,
    );
    expect(container.textContent).toContain("Open a folder to see its code flow.");
    fireEvent.click(screen.getByRole("button", { name: "Open Folder" }));
    expect(api.posted.at(-1)).toEqual({ type: "openFolder" });
    expect(screen.getAllByRole("button")).toHaveLength(1);
    loadMapCatalog("ko");
    rerender(
      <MapViewPage
        language="ko"
        state={{ ...base, workspace: null }}
        api={api}
        subscribe={makeBus().subscribe}
      />,
    );
    expect(screen.getByRole("button", { name: "폴더 열기" })).toBeTruthy();
  });
});

// The module level of the committed fixture host/tests/flow/fixtures/expense-cli as the host
// draws it: one module per folder, in the layer of its file, the test files in the tests lane.
function expenseCliModules(): FlowGraph {
  const fixture = JSON.parse(
    readFileSync("host/tests/flow/fixtures/expense-cli/expected.json", "utf8"),
  ) as {
    tests: string[];
    modules: string[];
    entries: { path: string; reason: string }[];
    edges: { from: string; to: string }[];
    layers: Record<string, number>;
  };
  const moduleOf = (id: string) =>
    id.startsWith("f:") ? `m:${id.slice(2, id.lastIndexOf("/") + 1)}` : id;
  const entryOf = new Map(fixture.entries.map((e) => [moduleOf(`f:${e.path}`), e.reason]));
  const nodes = fixture.modules.map((id) =>
    makeNode({
      id,
      level: "module",
      path: id.slice(2, -1),
      name: id.slice(2, -1),
      entry: entryOf.get(id) ?? null,
      openable: true,
    }),
  );
  nodes.push(
    makeNode({
      id: "t:test/",
      level: "tests",
      path: "test",
      name: "test",
      files: fixture.tests.length,
      tests: fixture.tests.map((path) => ({ path, result: "passed" as const })),
    }),
  );
  const pairs = new Set<string>();
  for (const e of fixture.edges) {
    const [from, to] = [moduleOf(e.from), moduleOf(e.to)];
    if (from !== to && !to.startsWith("x:")) pairs.add(`${from}>${to}`);
  }
  const layers: Record<string, number> = {};
  for (const [file, layer] of Object.entries(fixture.layers)) layers[moduleOf(file)] = layer;
  return graphOf(
    nodes,
    [...pairs].map((p) => p.split(">") as [string, string]),
    layers,
    [...fixture.entries.map((e) => e.path)],
  );
}

// The module level of the shop-api workspace of the VS Code suites as the master screenshots show
// it (`src`, `che…`, `co…`, `gene…`, `rep… ②`): the entry module on top and four modules under it.
function shopApiModules(): FlowGraph {
  const mod = (id: string, entry: string | null = null) =>
    makeNode({
      id,
      level: "module",
      path: id.slice(2, -1),
      name: id.slice(2, -1).split("/").pop()!,
      entry,
      openable: true,
    });
  const below = ["m:src/checkout/", "m:core/", "m:src/generated/", "m:report/"];
  return graphOf(
    [mod("m:src/", "package.json main"), ...below.map((id) => mod(id))],
    below.map((id) => ["m:src/", id]),
    Object.fromEntries([["m:src/", 0], ...below.map((id) => [id, 1])]),
    ["src/index.ts"],
  );
}

function graphOf(
  nodes: FlowGraph["nodes"],
  pairs: [string, string][],
  layers: Record<string, number>,
  entries: string[],
): FlowGraph {
  const edges: FlowEdge[] = pairs.map(([from, to]) => ({
    from,
    to,
    kinds: ["import"],
    count: 1,
    typeOnly: false,
    cfg: false,
  }));
  return {
    revision: 1,
    level: "module",
    nodes,
    edges,
    entries,
    layers,
    clusters: [],
    excluded: { patterns: [], files: 0 },
    indexing: null,
    read: NOW,
  };
}

/** The live overlays of a session that edits, reads and walks a path (②, editing, reading). */
function liveOverlays(editing: string[], reading: string[], path: string[]): MapOverlays {
  return {
    editing: editing.map((node) => ({ node, tool: "claude-code", at: NOW - 1000 })),
    reading: reading.map((node) => ({ node, tool: "claude-code", at: NOW - 2000 })),
    path: { tool: "claude-code", session: 14, episode: 14, nodes: path },
    checks: [],
    decisions: [],
    changed: [],
    runs: [],
    desktop: [],
    approvals: [],
  };
}

const MAPS = [
  {
    name: "expense-cli",
    graph: expenseCliModules,
    // The live session of the map suite: it reads core, then edits report and storage.
    overlays: () =>
      liveOverlays(
        ["m:report/", "m:storage/"],
        ["m:core/"],
        ["m:core/", "m:report/", "m:storage/"],
      ),
  },
  {
    name: "shop-api",
    graph: shopApiModules,
    overlays: () => liveOverlays(["m:src/checkout/"], ["m:core/"], ["m:src/", "m:report/"]),
  },
];

interface Box {
  id: string;
  name: string | null;
  steps: string | undefined;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The boxes the map draws, in document (Tab) order, from their own geometry. */
function boxesOf(container: HTMLElement): { boxes: Box[]; width: number; height: number } {
  const canvas = container.querySelector<HTMLElement>(".lm-mini")!;
  const boxes = [...container.querySelectorAll<HTMLElement>(".lm-mnode")].map((el) => ({
    id: el.dataset.node!,
    name: el.querySelector(".lm-node-title")?.textContent ?? null,
    steps: el.querySelector(".lm-mstep")?.getAttribute("data-steps") || undefined,
    x: parseFloat(el.style.left),
    y: parseFloat(el.style.top),
    w: parseFloat(el.style.width),
    h: parseFloat(el.style.height),
  }));
  return { boxes, width: parseFloat(canvas.style.width), height: parseFloat(canvas.style.height) };
}

const overlap = (a: Box, b: Box) =>
  !(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y);

/** The rows of boxes, top to bottom, each left to right. */
function rowsOf(boxes: Box[]): Box[][] {
  const byY = new Map<number, Box[]>();
  for (const b of boxes) byY.set(b.y, [...(byY.get(b.y) ?? []), b]);
  return [...byY.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, row]) => row.sort((a, b) => a.x - b.x));
}

/** Points along a path of the map's arrows (absolute M, L, H, V, Q and C). */
function pathPoints(d: string): { x: number; y: number }[] {
  const out: { x: number; y: number }[] = [];
  let x = 0;
  let y = 0;
  const steps = 24;
  for (const [, cmd, args] of d.matchAll(/([MLHVQC])([^MLHVQC]*)/g)) {
    const v = (args!.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
    const curve = (ctrl: number[], tx: number, ty: number) => {
      const xs = [x, ...ctrl.filter((_, i) => i % 2 === 0), tx];
      const ys = [y, ...ctrl.filter((_, i) => i % 2 === 1), ty];
      for (let i = 1; i <= steps; i++) {
        // De Casteljau on the control polygon.
        let [px, py] = [[...xs], [...ys]];
        const t = i / steps;
        while (px.length > 1) {
          px = px.slice(1).map((p, k) => px[k]! + (p - px[k]!) * t);
          py = py.slice(1).map((p, k) => py[k]! + (p - py[k]!) * t);
        }
        out.push({ x: px[0]!, y: py[0]! });
      }
      [x, y] = [tx, ty];
    };
    if (cmd === "M") {
      [x, y] = [v[0]!, v[1]!];
      out.push({ x, y });
    } else if (cmd === "L") curve([], v[0]!, v[1]!);
    else if (cmd === "H") curve([], v[0]!, y);
    else if (cmd === "V") curve([], x, v[0]!);
    else if (cmd === "Q") curve(v.slice(0, 2), v[2]!, v[3]!);
    else curve(v.slice(0, 4), v[4]!, v[5]!);
  }
  return out;
}

function renderMap(graph: FlowGraph, overlays: MapOverlays, width: number) {
  loadMapCatalog("en");
  return render(
    <MiniMap
      workspace="ws"
      graph={graph}
      overlays={overlays}
      width={width}
      height={114}
      caption="Editing report · read core"
      captionActor="claude-code"
    />,
  );
}

describe("Module names in full: a layer that does not fit wraps onto more rows", () => {
  for (const map of MAPS) {
    for (const width of [240, 300]) {
      it(`shows every name of ${map.name} in full at ${width} px, no box over another, inside the map`, () => {
        const graph = map.graph();
        const { container } = renderMap(graph, map.overlays(), width);
        const { boxes, width: w, height: h } = boxesOf(container);
        const shown = graph.nodes.filter((n) => !n.open).map((n) => n.id);
        expect(boxes.map((b) => b.id).sort()).toEqual([...shown].sort());
        for (const b of boxes) {
          const node = graph.nodes.find((n) => n.id === b.id)!;
          // The whole name is the label, and the node is as wide as the label with its icon and
          // marker need: the label is not cut.
          expect(b.name, b.id).toBe(node.name);
          expect(b.w, `${b.id} at ${width} px`).toBeGreaterThanOrEqual(
            miniLabelWidth(node.name, b.steps),
          );
          expect(b.x, b.id).toBeGreaterThanOrEqual(0);
          expect(b.y, b.id).toBeGreaterThanOrEqual(0);
          expect(b.x + b.w, b.id).toBeLessThanOrEqual(w);
          expect(b.y + b.h, b.id).toBeLessThanOrEqual(h);
        }
        for (const a of boxes)
          for (const b of boxes) if (a !== b) expect(overlap(a, b), `${a.id} ${b.id}`).toBe(false);
      });
    }
  }

  for (const width of [240, 300]) {
    it(`keeps the flow order at ${width} px: entry on top, layers top to bottom, a wrapped layer in its order, arrows to every node`, () => {
      const graph = shopApiModules();
      const { container } = renderMap(graph, MAPS[1]!.overlays(), width);
      const { boxes } = boxesOf(container);
      const layerOf = (b: Box) => graph.layers[b.id]!;
      const rows = rowsOf(boxes);
      // The four modules under the entry no longer share one row.
      expect(rows.length).toBeGreaterThan(2);
      // Every row holds one layer, and the layers run top to bottom.
      const rowLayers = rows.map((row) => new Set(row.map(layerOf)));
      for (const layers of rowLayers) expect(layers.size).toBe(1);
      const order = rowLayers.map((layers) => [...layers][0]!);
      expect(order).toEqual([...order].sort((a, b) => a - b));
      expect(rows[0]!.map((b) => b.id)).toEqual(["m:src/"]);
      // Read row by row, left to right, the wrapped layer keeps the layout's order (by path), and
      // so does the Tab order of the nodes.
      const layer1 = graph.nodes
        .filter((n) => graph.layers[n.id] === 1)
        .map((n) => n.id)
        .sort((a, b) => a.localeCompare(b));
      expect(
        rows
          .flat()
          .filter((b) => layerOf(b) === 1)
          .map((b) => b.id),
      ).toEqual(layer1);
      expect(boxes.map((b) => b.id)).toEqual(rows.flat().map((b) => b.id));
      // One arrow per edge, each ending on the top of its node, or on its side where a box
      // stands over the node too close for a bend into its top (N3-P2-43).
      const paths = [...container.querySelectorAll<SVGPathElement>("path.lm-edge")];
      expect(paths).toHaveLength(graph.edges.length);
      for (const e of graph.edges) {
        const to = boxes.find((b) => b.id === e.to)!;
        const path = paths.find((p) => p.dataset.edge === `${e.from}->${e.to}`)!;
        const points = pathPoints(path.getAttribute("d")!);
        const end = points[points.length - 1]!;
        const onTop = end.y === to.y && end.x > to.x && end.x < to.x + to.w;
        const onSide =
          (end.x === to.x || end.x === to.x + to.w) &&
          end.y > to.y &&
          end.y < to.y + to.h &&
          boxes.some((o) => o.id !== to.id && o.y + o.h <= to.y && to.y - (o.y + o.h) < 16);
        expect(onTop || onSide, e.to).toBe(true);
      }
    });
  }

  for (const map of MAPS) {
    for (const width of [240, 300, 320]) {
      it(`draws each arrow of ${map.name} at ${width} px from its node to its node, behind no other node`, () => {
        const graph = map.graph();
        const { container } = renderMap(graph, map.overlays(), width);
        const { boxes, width: w, height: h } = boxesOf(container);
        const paths = [...container.querySelectorAll<SVGPathElement>("path[data-edge]")];
        const flow = graph.edges.filter((e) => !e.from.startsWith("t:"));
        expect(paths.map((p) => p.dataset.edge).sort()).toEqual(
          flow.map((e) => `${e.from}->${e.to}`).sort(),
        );
        for (const path of paths) {
          const [from, to] = path.dataset.edge!.split("->");
          const points = pathPoints(path.getAttribute("d")!);
          const [start, end] = [points[0]!, points[points.length - 1]!];
          const a = boxes.find((b) => b.id === from)!;
          const b = boxes.find((b) => b.id === to)!;
          // From the bottom of its node down to the top of its target. A line that runs down a
          // channel beside the boxes in between bends out of its node's bottom and into its
          // target's top where the gap has room for the bend (the mockup's `commands → io`); where
          // a box stands closer than that under its node, it leaves from the side facing its
          // channel, and where one stands closer than that over its target, it enters the side
          // facing its channel (G8-DESIGN-3 and G8-DESIGN-4 N3-P2-43).
          const BEND_MIN = 16;
          const onBottom = start.y === a.y + a.h && start.x > a.x && start.x < a.x + a.w;
          const fromSide =
            (start.x === a.x || start.x === a.x + a.w) && start.y > a.y && start.y < a.y + a.h;
          expect(onBottom || fromSide, path.dataset.edge).toBe(true);
          if (fromSide) {
            const under = boxes.filter(
              (o) => o.id !== a.id && o.y >= a.y + a.h && o.y - (a.y + a.h) < BEND_MIN,
            );
            expect(under.length, path.dataset.edge).toBeGreaterThan(0);
          }
          const onTop = end.y === b.y && end.x > b.x && end.x < b.x + b.w;
          const onSide = (end.x === b.x || end.x === b.x + b.w) && end.y > b.y && end.y < b.y + b.h;
          expect(onTop || onSide, path.dataset.edge).toBe(true);
          if (onSide) {
            const over = boxes.filter(
              (o) => o.id !== b.id && o.y + o.h <= b.y && b.y - (o.y + o.h) < BEND_MIN,
            );
            expect(over.length, path.dataset.edge).toBeGreaterThan(0);
          }
          for (const p of points) {
            expect(p.x, path.dataset.edge).toBeGreaterThanOrEqual(0);
            expect(p.x, path.dataset.edge).toBeLessThanOrEqual(w);
            expect(p.y, path.dataset.edge).toBeLessThanOrEqual(h);
            for (const other of boxes.filter((o) => o.id !== from && o.id !== to)) {
              const behind =
                p.x > other.x - 1 &&
                p.x < other.x + other.w + 1 &&
                p.y > other.y - 1 &&
                p.y < other.y + other.h + 1;
              expect(behind, `${path.dataset.edge} behind ${other.id}`).toBe(false);
            }
          }
        }
      });
    }
  }

  it("cuts a name with an ellipsis only when that name alone is wider than the view", () => {
    const long = "a-module-whose-name-is-wider-than-the-whole-view";
    const graph = shopApiModules();
    graph.nodes.push(makeNode({ id: `m:${long}/`, level: "module", name: long, openable: true }));
    graph.edges.push({ ...graph.edges[0]!, to: `m:${long}/` });
    graph.layers[`m:${long}/`] = 1;
    const { container } = renderMap(graph, MAPS[1]!.overlays(), 240);
    const { boxes, width } = boxesOf(container);
    const cut = boxes.find((b) => b.id === `m:${long}/`)!;
    expect(cut.w).toBeLessThan(miniLabelWidth(long));
    // Alone on its row, as wide as the widest row of the map, inside the map.
    const rows = rowsOf(boxes);
    const own = rows.find((row) => row.includes(cut))!;
    expect(own).toHaveLength(1);
    for (const row of rows) {
      const span = row[row.length - 1]!.x + row[row.length - 1]!.w - row[0]!.x;
      expect(cut.w).toBeGreaterThanOrEqual(span);
    }
    expect(cut.x + cut.w).toBeLessThanOrEqual(width);
    // Every other name of its layer still shows in full.
    for (const b of boxes.filter((b) => b !== cut)) {
      expect(b.w, b.id).toBeGreaterThanOrEqual(miniLabelWidth(b.name!, b.steps));
    }
    // The full name stays in the node's title and accessible name; the label ends in an ellipsis
    // and the marker keeps its size inside the node.
    const el = container.querySelector<HTMLElement>(`[data-node="m:${long}/"]`)!;
    expect(el.getAttribute("title")).toContain(long);
    expect(el.getAttribute("aria-label")).toContain(long);
    expect(el.querySelector(".lm-node-title")?.textContent).toBe(long);
    const css = readFileSync("extension/webview/map/map.css", "utf8");
    expect(css).toMatch(
      /\.lm-node-title\s*\{[^}]*overflow:\s*hidden;[^}]*text-overflow:\s*ellipsis;[^}]*min-width:\s*0/,
    );
    expect(css).toMatch(/\.lm-mnode\s*\{[^}]*overflow:\s*hidden/);
    expect(readFileSync("extension/webview/map/MiniMap.css", "utf8")).toMatch(
      /\.lm-mstep\s*\{[^}]*flex:\s*none/,
    );
  });

  it("grows the map in height for the extra rows; the caption stays under it", () => {
    const graph = shopApiModules();
    const { container } = renderMap(graph, MAPS[1]!.overlays(), 240);
    const { boxes, height } = boxesOf(container);
    expect(Math.max(...boxes.map((b) => b.y + b.h))).toBeLessThanOrEqual(height);
    const wrap = container.querySelector(".lm-mini-wrap")!;
    const parts = [...wrap.children].map((el) => el.className);
    expect(parts.indexOf("lm-mini")).toBeLessThan(parts.indexOf("lm-mini-cap"));
    // The map is in the flow of its column, so what comes after it moves down with it.
    const css = readFileSync("extension/webview/map/map.css", "utf8");
    expect(css).toMatch(/\.lm-mini-wrap\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column/);
    expect(css).toMatch(/\.lm-mini\s*\{[^}]*position:\s*relative/);
  });

  it("keeps P6: below 200 px no labels, one row per layer, the label estimate unused", () => {
    for (const map of MAPS) {
      const graph = map.graph();
      const estimate = computeCompactLayout(graph, 180, 180, (n) => miniLabelWidth(n.name));
      expect(estimate).toEqual(computeCompactLayout(graph, 180, 180));
      expect(estimate.hideLabels).toBe(true);
      const main = estimate.nodes.filter((n) => n.node.level !== "tests");
      const rows = new Set(main.map((n) => n.y));
      expect(rows.size).toBe(new Set(main.map((n) => n.layer)).size);
      for (const n of estimate.nodes) expect(n.x + n.w).toBeLessThanOrEqual(estimate.width);
    }
  });
});

describe("P6: the sidebar caption in Korean", () => {
  it("names the other files of the caption in Korean by the node's level, not its English name", () => {
    loadMapCatalog("ko");
    const state: MapViewState = {
      now: NOW,
      workspace: { id: "ws-expense", root: "/tmp/expense-cli", name: "expense-cli", seq: 1 },
      graph: expenseModulesGraph(),
      overlays: richOverlays(),
      // As sidebarCaption of extension/src/mapView.ts sends it.
      line: {
        code: "map.view.editingAndReading",
        args: {
          editing: "Other files",
          editingNode: "o:/",
          editingLevel: "other",
          reading: "budget",
          readingNode: "m:src/budget/",
          readingLevel: "module",
        },
        text: "Editing Other files · read budget",
      },
    };
    const page = (s: MapViewState) =>
      render(
        <MapViewPage language="ko" state={s} api={makeApi()} subscribe={makeBus().subscribe} />,
      );
    const { container, unmount } = page(state);
    expect(container.textContent).toContain("기타 파일 수정\u00a0중 · budget 읽음");
    expect(container.textContent).not.toContain("Other files");
    unmount();
    // A node the drawn graph does not hold is still named by the level beside it.
    const { container: other } = page({
      ...state,
      line: {
        code: "map.view.editing",
        args: { editing: "Other files", editingNode: "o:docs/", editingLevel: "other" },
        text: "Editing Other files",
      },
    });
    expect(other.textContent).toContain("기타 파일 수정\u00a0중");
    expect(other.textContent).not.toContain("Other files");
  });
});

/** The straight runs down of a path drawn with M, L, H, V, Q and C. */
function verticalRuns(d: string): { x: number; y1: number; y2: number }[] {
  const out: { x: number; y1: number; y2: number }[] = [];
  let at = { x: 0, y: 0 };
  for (const [, cmd, args] of d.matchAll(/([MLHVQC])([^MLHVQC]*)/g)) {
    const v = (args!.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
    let to = { x: v[v.length - 2]!, y: v[v.length - 1]! };
    if (cmd === "H") to = { x: v[0]!, y: at.y };
    if (cmd === "V") to = { x: at.x, y: v[0]! };
    if ((cmd === "L" || cmd === "V") && to.x === at.x && to.y !== at.y) {
      out.push({ x: at.x, y1: Math.min(at.y, to.y), y2: Math.max(at.y, to.y) });
    }
    at = to;
  }
  return out;
}

describe("N3-P2-43: a line around the boxes in its way does not bracket them", () => {
  for (const map of MAPS) {
    for (const width of [240, 300, 320]) {
      it(`keeps the lines that pass a box of ${map.name} at ${width} px clear of it, those of one box to one side of it`, () => {
        loadMapCatalog("en");
        const graph = map.graph();
        const { container } = render(
          <MiniMap workspace="ws" graph={graph} overlays={map.overlays()} width={width} />,
        );
        const { boxes } = boxesOf(container);
        const lane = boxes.find((b) => b.id.startsWith("t:"));
        const paths = [...container.querySelectorAll<SVGPathElement>("path[data-edge]")];
        for (const box of boxes.filter((b) => !b.id.startsWith("t:"))) {
          // The sides the lines of each box take past this one: lines of different boxes may take
          // both, where they would cross on one (G8-MAPFIX-1, round 2).
          const sides = new Map<string, Set<string>>();
          for (const path of paths) {
            const [from, to] = path.dataset.edge!.split("->");
            if (from === box.id || to === box.id) continue;
            for (const run of verticalRuns(path.getAttribute("d")!)) {
              if (run.y2 <= box.y + 2 || run.y1 >= box.y + box.h - 2) continue;
              const left = run.x <= box.x;
              const gap = left ? box.x - run.x : run.x - (box.x + box.w);
              // Beside the box: no other box of its row stands between the two.
              const [a, b] = left ? [run.x, box.x] : [box.x + box.w, run.x];
              const screened = boxes.some(
                (o) =>
                  o !== box && o.y < box.y + box.h && o.y + o.h > box.y && o.x < b && o.x + o.w > a,
              );
              if (screened) continue;
              expect(gap, `${path.dataset.edge} beside ${box.id}`).toBeGreaterThanOrEqual(4);
              // 12 px clear where the map has the room (5 px drew a bracket around report).
              const room = left ? box.x - 2 : (lane ? lane.x - 4 : width - 2) - (box.x + box.w);
              if (room >= 12)
                expect(gap, `${path.dataset.edge} beside ${box.id}`).toBeGreaterThanOrEqual(12);
              sides.set(from!, (sides.get(from!) ?? new Set()).add(left ? "left" : "right"));
            }
          }
          for (const [from, taken] of sides)
            expect(taken.size, `${box.id}: lines of ${from} on both its sides`).toBe(1);
        }
      });
    }
  }
});

describe("N3-P2-43: a line leaves its box from the bottom and enters its target from the top", () => {
  // In a short sidebar view the layers came 10 px apart, too little for a line to bend out of a
  // box's corner: it left and entered the boxes by their sides, a bracket around them
  // (G8-DESIGN-5 N3-P2-43, sidebar-map-*.png). The layers keep room for the bend, which bends in
  // 10 px where the map fits its view by that (G8-DESIGN-8 P2-35); else the view scrolls.
  for (const map of MAPS) {
    for (const height of [110, 126, 206]) {
      it(`draws no line into a box's side in ${map.name} at ${height} px`, () => {
        loadMapCatalog("en");
        const { container } = render(
          <MiniMap
            workspace="ws"
            graph={map.graph()}
            overlays={map.overlays()}
            width={300}
            height={height}
            fit
          />,
        );
        const { boxes } = boxesOf(container);
        const at = (id: string) => boxes.find((b) => b.id === id)!;
        const paths = [...container.querySelectorAll<SVGPathElement>("path[data-edge]")];
        expect(paths.length).toBeGreaterThan(0);
        for (const path of paths) {
          const [fromId, toId] = path.dataset.edge!.split("->");
          const [from, to] = [at(fromId!), at(toId!)];
          if (!from || !to || to.y < from.y + from.h) continue;
          const points = pathPoints(path.getAttribute("d")!);
          const [first, last] = [points[0]!, points[points.length - 1]!];
          expect(Math.abs(first.y - (from.y + from.h)), `${path.dataset.edge} leaves`).toBeLessThan(
            1,
          );
          expect(Math.abs(last.y - to.y), `${path.dataset.edge} enters`).toBeLessThan(1);
        }
        // The rows keep at least 16 px apart, those of one wrapped layer too, or 10 px where that
        // shows the whole map: room for the bend.
        const least = container.querySelector(".lm-mini-scroll") ? 16 : 10;
        const tops = [...new Set(boxes.filter((b) => !b.id.startsWith("t:")).map((b) => b.y))].sort(
          (a, b) => a - b,
        );
        const h = boxes[0]!.h;
        for (let i = 1; i < tops.length; i++)
          expect(tops[i]! - tops[i - 1]! - h, `gap over row ${i}`).toBeGreaterThanOrEqual(least);
      });
    }
  }
});

describe("P2-35: up to six layers fit the sidebar view by less room between them", () => {
  const NAMES = ["cli", "commands", "budget", "report", "storage", "core", "util"];
  /** `count` modules, each in a layer of its own and used by the one over it and by two others. */
  const column = (count: number): FlowGraph => {
    const names = NAMES.slice(0, count);
    const id = (name: string) => `m:${name}/`;
    const edge = (from: string, to: string): FlowEdge => ({
      from: id(from),
      to: id(to),
      kinds: ["import"],
      count: 1,
      typeOnly: false,
      cfg: false,
    });
    return {
      ...expenseModulesGraph(),
      nodes: names.map((name) =>
        makeNode({ id: id(name), level: "module", path: name, name, openable: true }),
      ),
      edges: [
        ...names.slice(1).map((name, i) => edge(names[i]!, name)),
        edge("commands", names[count - 1]!),
        edge("cli", "report"),
      ],
      layers: Object.fromEntries(names.map((name, i) => [id(name), i])),
    };
  };
  const draw = (count: number, height: number) => {
    loadMapCatalog("en");
    // The agent went from the last box back up to the fourth: a step no line joins.
    const overlays = liveOverlays(["m:report/"], ["m:core/"], ["m:core/", "m:report/"]);
    const { container } = render(
      <MiniMap
        workspace="ws"
        graph={column(count)}
        overlays={overlays}
        width={280}
        height={height}
        fit
      />,
    );
    const { boxes } = boxesOf(container);
    const rows = [...boxes].sort((a, b) => a.y - b.y);
    return {
      container,
      rows,
      scrolls: container.querySelector(".lm-mini-scroll") !== null,
      gap: rows[1]!.y - rows[0]!.y - rows[0]!.h,
      bottom: rows[rows.length - 1]!.y + rows[0]!.h,
    };
  };

  it.each([
    [260, 26],
    [232, 26],
    [214, 26],
    [190, 22],
    [178, 20],
  ])("shows all six in %i px", (height, boxHeight) => {
    const { container, rows, scrolls, gap, bottom } = draw(6, height);
    expect(scrolls).toBe(false);
    expect(bottom).toBeLessThanOrEqual(height);
    expect(gap).toBeGreaterThanOrEqual(10);
    expect(rows[0]!.h).toBe(boxHeight);
    // Every line leaves a box from the bottom and enters one from the top, behind no other.
    for (const path of container.querySelectorAll("path[data-edge], path[data-step]")) {
      const points = pathPoints(path.getAttribute("d")!);
      const [from, to] = (path.getAttribute("data-edge") ?? path.getAttribute("data-step"))!.split(
        "->",
      );
      for (const box of rows.filter((b) => b.id !== from && b.id !== to))
        for (const p of points)
          expect(
            p.x > box.x && p.x < box.x + box.w && p.y > box.y && p.y < box.y + box.h,
            `${from}->${to} behind ${box.id}`,
          ).toBe(false);
    }
  });

  it("scrolls at the usual room where six do not fit even so, and with a seventh", () => {
    for (const at of [draw(6, 177), draw(7, 250)]) {
      expect(at.scrolls).toBe(true);
      expect(at.gap).toBe(16);
      expect(at.rows[0]!.h).toBe(26);
      cleanup();
    }
  });

  describe("in the view of a window of 1600 x 1000, 222 px high", () => {
    /** The view with six layers over a caption that takes `captionHeight`. */
    const view = (captionHeight: number, count = 6) => {
      loadMapCatalog("en");
      vi.spyOn(window, "innerHeight", "get").mockReturnValue(222);
      vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (
        this: HTMLElement,
      ) {
        return this.classList.contains("lm-mini-cap") ? captionHeight : 0;
      });
      const { container } = render(
        <MapViewPage
          language="en"
          state={{
            workspace: { id: "ws", name: "expense-cli", root: "/w/expense-cli", seq: 1 },
            graph: column(count),
            overlays: liveOverlays(["m:report/"], ["m:core/"], []),
            line: {
              code: "map.view.editingAndReading",
              args: { editing: "report", reading: "core" },
              text: "",
            },
            now: NOW,
          }}
          api={makeApi()}
          subscribe={makeBus().subscribe}
        />,
      );
      return {
        scrolls: container.querySelector(".lm-mini-scroll") !== null,
        height: parseFloat(container.querySelector<HTMLElement>(".lm-mini")!.style.height),
      };
    };
    afterEach(() => vi.restoreAllMocks());

    it("shows all six over a caption of one line", () => {
      const { scrolls, height } = view(22);
      expect(scrolls).toBe(false);
      expect(height + 18 + 22).toBeLessThanOrEqual(222);
    });

    it("keeps the caption in the view where it takes two lines: the map scrolls", () => {
      expect(view(40).scrolls).toBe(true);
    });

    it("leaves a map that fits as it is when its caption wraps", () => {
      const one = view(22, 4).height;
      cleanup();
      expect(view(40, 4).height).toBe(one);
    });
  });
});

describe("N-P2-33: the sidebar view keeps its map and caption within its height", () => {
  const viewState = (): MapViewState => ({
    now: NOW,
    workspace: { id: "ws-expense", root: "/tmp/expense-cli", name: "expense-cli", seq: 1 },
    graph: MAPS[0]!.graph(),
    overlays: MAPS[0]!.overlays(),
    line: {
      code: "map.view.editingAndReading",
      args: { editing: "report", reading: "core" },
      text: "Editing report · read core",
    },
  });
  const withHeight = (h: number, body: () => void) => {
    const before = Object.getOwnPropertyDescriptor(window, "innerHeight");
    Object.defineProperty(window, "innerHeight", { configurable: true, value: h });
    try {
      body();
    } finally {
      if (before) Object.defineProperty(window, "innerHeight", before);
    }
  };

  it("keeps the map at its size in a short view and scrolls it there, so the caption under it stays in the view (G8-DESIGN-5 N5-P2-9)", () => {
    withHeight(150, () => {
      loadMapCatalog("en");
      const { container } = render(
        <MapViewPage
          language="en"
          state={viewState()}
          api={makeApi()}
          subscribe={makeBus().subscribe}
        />,
      );
      const canvas = container.querySelector<HTMLElement>(".lm-mini")!;
      // Never drawn smaller: its 11 px names came down to 7 px that way.
      expect(canvas.style.transform).toBe("");
      expect(canvas.dataset.scale).toBeUndefined();
      // The map is taller than what the caption leaves, so a box of that height scrolls it.
      const room = viewMapHeight(150, true);
      expect(parseFloat(canvas.style.height)).toBeGreaterThan(room);
      const scroller = canvas.parentElement!;
      expect(scroller.classList.contains("lm-mini-scroll")).toBe(true);
      expect(scroller.hasAttribute("data-scroll")).toBe(true);
      expect(parseFloat(scroller.style.height)).toBe(room);
      const css = readFileSync("extension/webview/map/MiniMap.css", "utf8");
      expect(css).toMatch(/\.lm-mini-scroll\s*\{[^}]*overflow-y:\s*auto/);
      // The caption stays under the box, in the view.
      expect(scroller.nextElementSibling?.classList.contains("lm-mini-cap")).toBe(true);
      expect(container.querySelector(".lm-mini-cap")?.textContent).toContain(
        "Editing report · read core",
      );
    });
  });

  /** The map of a view `height` px high while an agent edits `name`: how far it is scrolled. */
  const editing = (name: string): MapViewState => {
    const state = viewState();
    const node = state.graph!.nodes.find((n) => n.name === name)!.id;
    return {
      ...state,
      overlays: { ...state.overlays, editing: [{ node, tool: "claude-code", at: NOW }] },
    };
  };
  const page = (state: MapViewState) => (
    <MapViewPage language="en" state={state} api={makeApi()} subscribe={makeBus().subscribe} />
  );
  /** What the scrolled map shows: its boxes, how far it is scrolled, and the height it has. */
  const seen = (container: HTMLElement) => {
    const scroller = container.querySelector<HTMLElement>(".lm-mini-scroll")!;
    return {
      scroller,
      top: scroller.scrollTop,
      room: parseFloat(scroller.style.height),
      content: [...scroller.children].reduce(
        (sum, el) => sum + parseFloat((el as HTMLElement).style.height),
        0,
      ),
      boxes: boxesOf(container).boxes,
    };
  };

  // Round 2, subfolder-lens-total.ts: the first row stood cut through, scrolled by 10 px to bring
  // a box to the middle that was in view already.
  it.each([138, 148, 158, 180, 200])(
    "shows whole rows from its top edge, whichever box the agent edits, in a view of %i px",
    (height) => {
      withHeight(height, () => {
        loadMapCatalog("en");
        const names = boxesOf(render(page(viewState())).container).boxes.map((b) => b.name!);
        cleanup();
        let scrolled = 0;
        for (const name of names) {
          const { container } = render(page(editing(name)));
          if (!container.querySelector(".lm-mini-scroll")) return;
          const { top, room, content, boxes } = seen(container);
          const box = boxes.find((b) => b.name === name)!;
          const cut = boxes.filter((b) => b.y < top && b.y + b.h > top);
          expect(cut, `${name}: scrolled by ${top}`).toEqual([]);
          expect(box.y >= top && box.y + box.h <= top + room, `${name} is whole`).toBe(true);
          // In view from the start: nothing scrolls.
          if (box.y + box.h <= room) expect(top, name).toBe(0);
          else scrolled++;
          // The scroll bar reaches that far.
          expect(top, name).toBeLessThanOrEqual(content - room);
          cleanup();
        }
        if (height < 180) expect(scrolled).toBeGreaterThan(0);
      });
    },
  );

  it("scrolls only when the agent goes on to a box outside the visible part", () => {
    withHeight(148, () => {
      loadMapCatalog("en");
      const { container, rerender } = render(page(viewState()));
      const names = boxesOf(container)
        .boxes.filter((b) => b.id !== "t:test/")
        .sort((a, b) => a.y - b.y)
        .map((b) => b.name!);
      const [first, last] = [names[0]!, names.at(-1)!];
      rerender(page(editing(last)));
      const low = seen(container);
      expect(low.top).toBeGreaterThan(0);
      // Another row stands over the last one, not the last one over an empty room; the agent goes on
      // to a box there, which is in view: the map stays where it is.
      const inView = low.boxes.find(
        (b) => b.name !== last && b.y >= low.top && b.y + b.h <= low.top + low.room,
      )!;
      rerender(page(editing(inView.name!)));
      expect(seen(container).top).toBe(low.top);
      rerender(page(editing(first)));
      expect(seen(container).top).toBe(0);
      // Scrolled by a person: the next edit of the same box leaves it there.
      seen(container).scroller.scrollTop = 30;
      const again = editing(first);
      again.overlays.editing[0]!.at = NOW + 5_000;
      rerender(page(again));
      expect(seen(container).top).toBe(30);
    });
  });

  it("gives the view the share of the side bar it had, so the map loses no height", () => {
    const { contributes } = JSON.parse(readFileSync("extension/package.json", "utf8")) as {
      contributes: { views: Record<string, { id: string; initialSize?: number }[]> };
    };
    const views = Object.values(contributes.views).flat();
    const size = (id: string) => views.find((v) => v.id === id)!.initialSize!;
    const all = views.filter((v) => v.id.startsWith("lemon.")).map((v) => v.initialSize!);
    expect(size("lemon.map") / all.reduce((sum, n) => sum + n, 0)).toBeGreaterThanOrEqual(6 / 19);
  });

  it("draws it at its size where the view has room, and the rail's map always", () => {
    withHeight(800, () => {
      loadMapCatalog("en");
      const { container, unmount } = render(
        <MapViewPage
          language="en"
          state={viewState()}
          api={makeApi()}
          subscribe={makeBus().subscribe}
        />,
      );
      const canvas = container.querySelector<HTMLElement>(".lm-mini")!;
      expect(canvas.dataset.scale).toBeUndefined();
      expect(canvas.style.transform).toBe("");
      unmount();
    });
    const rail = renderMap(MAPS[0]!.graph(), MAPS[0]!.overlays(), 240);
    expect(rail.container.querySelector<HTMLElement>(".lm-mini")!.dataset.scale).toBeUndefined();
  });
});
