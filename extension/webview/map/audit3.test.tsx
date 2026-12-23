// @vitest-environment jsdom
// The map findings of the third B15 audit (G8-DESIGN-3; docs/extension.md sections 6.5, 12.6, 12.7,
// 12.8 and 15.4): each test shows one finding fixed at its cause, in the session window's button
// rule, the layout, the tab, the side panel, the mini map, the sidebar view or the rail.
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { mapFileCount, mapSummary } from "../../src/shared/mapSummary";
import type { FlowEdge, FlowGraph } from "../../src/shared/flow";
import type { MapOverlays, MapViewState } from "../../src/shared/messages";
import { windowFixture } from "../session/fixture";
import { mountSession } from "../session/testHarness";
import {
  computeCompactLayout,
  computeFullLayout,
  firstView,
  GROUP_LABEL_ROOM,
  pathStepLines,
} from "./layout";
import { MapTabPage } from "./MapTabPage";
import { MapViewPage } from "./MapViewPage";
import { MiniMap, miniLabelWidth } from "./MiniMap";
import { nodeName } from "./names";
import { indexOverlays } from "./overlays";
import {
  expenseModulesGraph,
  ledgerSuiteGraph,
  loadMapCatalog,
  madeUpGraph,
  makeApi,
  makeBus,
  makeNode,
  makeTabState,
  NOW,
  pulledGraph,
  richOverlays,
  shopGraph,
} from "./testFixtures";

afterEach(cleanup);

const root = process.cwd();
const css = readFileSync(join(root, "extension/webview/map/map.css"), "utf8");
const rule = (selector: string) => {
  const at = css.indexOf(`\n${selector} {`);
  expect(at, selector).toBeGreaterThanOrEqual(0);
  return css.slice(at, css.indexOf("}", at));
};

const edge = (from: string, to: string, count = 1): FlowEdge => ({
  from,
  to,
  kinds: ["import"],
  count,
  typeOnly: false,
  cfg: false,
});

function renderTab(
  overrides: Parameters<typeof makeTabState>[0] = {},
  language: "en" | "ko" = "en",
) {
  loadMapCatalog(language);
  return render(
    <MapTabPage
      language={language}
      state={makeTabState(overrides)}
      api={makeApi()}
      subscribe={makeBus().subscribe}
    />,
  );
}

/** The points of a path of the map's lines (M, L, H, V, Q and C), its curves sampled. */
function corners(d: string): { x: number; y: number }[] {
  const out: { x: number; y: number }[] = [];
  let x = 0;
  let y = 0;
  for (const [, cmd, args] of d.matchAll(/([MLHVQC])([^MLHVQC]*)/g)) {
    const v = (args!.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
    const curve = (ctrl: number[], tx: number, ty: number) => {
      const xs = [x, ...ctrl.filter((_, i) => i % 2 === 0), tx];
      const ys = [y, ...ctrl.filter((_, i) => i % 2 === 1), ty];
      for (let i = 1; i <= 16; i++) {
        let [px, py] = [[...xs], [...ys]];
        const t = i / 16;
        while (px.length > 1) {
          px = px.slice(1).map((q, k) => px[k]! + (q - px[k]!) * t);
          py = py.slice(1).map((q, k) => py[k]! + (q - py[k]!) * t);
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

describe("N3-P1-3 and N3-P1-4: the session window's button rule leaves the map's buttons alone", () => {
  const webviewCss = readFileSync(join(root, "extension/webview/webview.css"), "utf8");
  // The three rules that give every button of the session window a border, a padding and a
  // background: the map's own buttons are left out of each.
  const lists = [...webviewCss.matchAll(/\.session-window\s+button:not\(([^)]*)\)/g)]
    .map((m) => m[1]!)
    .filter((list) => list.includes('[role="menuitem"]'))
    .map((list) =>
      list
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    );
  /** The buttons of the map whose class is computed: its boxes. */
  const MAP_BOXES = [".lm-mnode", ".lm-node"];

  it("has three lists with the same map entries, each leaving out every map box and button", () => {
    expect(lists).toHaveLength(3);
    // The lists differ in the session's own buttons (the first also leaves out the primary ones);
    // the map's entries are the same in all three.
    const mapEntries = (list: string[]) => list.filter((c) => c.startsWith(".lm-"));
    expect(mapEntries(lists[1]!)).toEqual(mapEntries(lists[0]!));
    expect(mapEntries(lists[2]!)).toEqual(mapEntries(lists[0]!));
    const dir = join(root, "extension/webview/map");
    const buttons: { file: string; classes: string[] }[] = [];
    for (const file of readdirSync(dir).filter(
      (f) => f.endsWith(".tsx") && !f.includes(".test."),
    )) {
      const source = readFileSync(join(dir, file), "utf8");
      for (const m of source.matchAll(
        /<button\b(?:(?!<\/?button\b|=>)[\s\S])*?className=\{?["`]([^"`$]+)/g,
      )) {
        buttons.push({ file, classes: m[1]!.trim().split(/\s+/) });
      }
    }
    expect(buttons.length).toBeGreaterThan(10);
    for (const list of lists) {
      for (const box of MAP_BOXES) expect(list, box).toContain(box);
      for (const b of buttons) {
        expect(
          b.classes.some((c) => list.includes(`.${c}`)),
          `${b.file}: <button className="${b.classes.join(" ")}">`,
        ).toBe(true);
      }
    }
  });
});

describe("N3-P1-4 and N3-P2-32: the level switch shows its choice as section 6.5 draws it", () => {
  it("is a radio group whose chosen level is checked, in the shared look (G8-DESIGN-7 P2-14)", () => {
    renderTab();
    const group = screen.getByRole("radiogroup", { name: "Map level" });
    const levels = within(group).getAllByRole("radio");
    const chosen = levels.filter((r) => r.getAttribute("aria-checked") === "true");
    expect(chosen.map((r) => r.textContent)).toEqual(["Modules"]);
    for (const other of levels.filter((r) => r !== chosen[0])) {
      expect(other.querySelector(".codicon-check")).toBeNull();
      expect(other.getAttribute("tabindex")).toBe("-1");
    }
    expect(chosen[0]!.getAttribute("tabindex")).toBe("0");
  });
});

describe("N3-P2-20 and N-P2-10: the mini map is as tall as it is drawn and says why it is empty", () => {
  const mini = (props: Partial<Parameters<typeof MiniMap>[0]>) => {
    loadMapCatalog("en");
    return render(
      <MiniMap
        workspace="ws"
        graph={expenseModulesGraph()}
        overlays={richOverlays()}
        width={300}
        height={400}
        {...props}
      />,
    );
  };
  const empty = (c: HTMLElement) => c.querySelector<HTMLElement>("[data-empty]");

  it("asks for a folder only when no folder is open", () => {
    const { container } = mini({ workspace: "", graph: null, overlays: null });
    expect(empty(container)?.dataset.empty).toBe("noFolder");
    expect(container.textContent).toContain("Open a folder to see its code flow.");
  });

  it("says the map is not loaded when a folder is open and no graph came", () => {
    const { container } = mini({ graph: null, overlays: null });
    expect(empty(container)?.dataset.empty).toBe("notLoaded");
    expect(container.textContent).toContain("The map of this folder is not loaded yet.");
    expect(container.textContent).not.toContain("Open a folder");
  });

  it("says it reads the project while the host reads it, and that a folder has no source after", () => {
    const reading = {
      ...expenseModulesGraph(),
      nodes: [],
      edges: [],
      indexing: { done: 0, total: 0 },
    };
    const first = mini({ graph: reading, overlays: null });
    expect(empty(first.container)?.dataset.empty).toBe("reading");
    expect(screen.getByRole("status").textContent).toBe("Reading the project…");
    first.unmount();
    const none = mini({ graph: { ...reading, indexing: null }, overlays: null });
    expect(empty(none.container)?.dataset.empty).toBe("noSource");
    expect(none.container.textContent).toContain("No source files to map in this folder.");
  });

  it("keeps the reading line over a map already drawn", () => {
    mini({ graph: { ...expenseModulesGraph(), indexing: { done: 4, total: 31 } } });
    expect(screen.getByRole("status").textContent).toBe("Reading the project…");
  });

  it("is as tall as its layers, not as the room it is given", () => {
    const one: FlowGraph = {
      ...expenseModulesGraph(),
      nodes: [makeNode({ id: "m:checkout/", level: "module", path: "checkout", name: "checkout" })],
      edges: [],
      layers: { "m:checkout/": 0 },
      entries: [],
    };
    expect(computeCompactLayout(one, 300, 260).height).toBeLessThan(80);
    const four = computeCompactLayout(expenseModulesGraph(), 300, 600);
    expect(four.height).toBeLessThan(300);
  });
});

describe("N3-P2-41: the toolbar and the rail count the same files", () => {
  it("counts the files of the boxes drawn, and names the first entry by its path", () => {
    const graph = windowFixture("live").miniMap!.graph;
    const summary = mapSummary(graph);
    expect(summary).toMatchObject({ entry: "bin/cli.ts", modules: 5, files: 31 });
    expect(summary.updated).toBe(graph.read);
    expect(mapFileCount(graph)).toBe(31);
  });

  it("writes the same count in the toolbar as the rail of the session window", () => {
    const graph = windowFixture("live").miniMap!.graph;
    renderTab({ graph, selected: null, node: null });
    expect(screen.getByRole("toolbar").textContent).toContain("31 files");
    cleanup();
    const page = mountSession(windowFixture("live"));
    expect(page.container.querySelector(".session-context")?.textContent).toMatch(
      /5 modules · 31 files · updated /,
    );
    page.unmount();
  });

  it("writes the rail's line without an entry point when the graph has none", () => {
    const state = windowFixture("live");
    state.start!.mapSummary = { ...state.start!.mapSummary!, entry: null };
    const page = mountSession(state);
    const text = page.container.querySelector(".session-context")?.textContent ?? "";
    expect(text).toMatch(/5 modules · 31 files · updated /);
    expect(text).not.toContain("Entry");
    page.unmount();
  });
});

describe("P2-8 (promoted to P1): an entry reads as the top of its own cluster", () => {
  const layout = computeFullLayout(ledgerSuiteGraph(), { width: 1180 });
  const entries = layout.nodes.filter((n) => n.node.entry && n.node.parent);
  // The clusters an entry reaches: the smaller folder no entry reaches stands under the line of
  // the unreached, apart from them.
  const clusters = layout.nodes.filter((n) => n.node.level === "cluster" && !n.unreached);

  it("stands each entry over its own cluster's column and over no other cluster of its band", () => {
    // In the row of entry points of its band (G8-DESIGN-4 N4-P1-2, G8-DESIGN-5 N5-P1-3), over its
    // cluster: no other cluster stands under it before the next band's row of entry points,
    // whatever its layer, so the entry never reads as another's top.
    expect(entries).toHaveLength(6);
    for (const entry of entries) {
      const next = Math.min(Infinity, ...entries.map((e) => e.y).filter((y) => y > entry.y));
      const under = clusters.filter(
        (c) => c.x < entry.x + entry.w && c.x + c.w > entry.x && c.y > entry.y && c.y < next,
      );
      expect(
        under.map((c) => c.node.id),
        entry.node.id,
      ).toEqual([entry.node.parent]);
      expect(under[0]!.y, entry.node.id).toBeGreaterThan(entry.y + entry.h);
    }
  });

  it("brings an arrow into a cluster beside its entry's dotted line, never along it", () => {
    for (const line of layout.edges) {
      const target = layout.nodes.find((n) => n.node.id === line.edge.to)!;
      const tops = entries.filter((e) => e.node.parent === target.node.id);
      // The entry's own dotted line into its cluster is not an arrow from another cluster.
      if (tops.length === 0 || tops.some((t) => t.node.id === line.edge.from)) continue;
      for (const top of tops) {
        const dotted = layout.edges.find(
          (e) => e.edge.from === top.node.id && e.edge.to === target.node.id,
        )!;
        const x = corners(dotted.d)[0]!.x;
        // A run of the arrow down beside the dotted line, under the entry: crossing it is not
        // running along it.
        const pts = corners(line.d);
        for (let i = 1; i < pts.length; i++) {
          const [a, b] = [pts[i - 1]!, pts[i]!];
          if (a.x !== b.x || Math.max(a.y, b.y) <= top.y + top.h || Math.min(a.y, b.y) > target.y)
            continue;
          const near = Math.abs(a.x - x) < 12;
          expect(near, `${line.edge.from}->${line.edge.to} at ${a.x},${a.y}`).toBe(false);
        }
      }
    }
  });

  it("writes no count of 1 beside an entry: each line of one import is its line alone", () => {
    const { container } = renderTab({ graph: ledgerSuiteGraph(), selected: null, node: null });
    // billing imports shared twice; every other line between two clusters is one import.
    expect([...container.querySelectorAll(".lm-elabel")].map((l) => l.textContent)).toEqual(["2"]);
  });
});

describe("N-P2-20: one line per channel, and a count only where it says more than the line", () => {
  it("runs no two rerouted lines down one channel", () => {
    const layout = computeFullLayout(ledgerSuiteGraph(), { width: 1180 });
    const runs: { edge: string; x: number; y1: number; y2: number }[] = [];
    for (const line of layout.edges) {
      const pts = corners(line.d);
      for (let i = 1; i < pts.length; i++) {
        const [a, b] = [pts[i - 1]!, pts[i]!];
        if (a.x === b.x && Math.abs(b.y - a.y) > 40) {
          runs.push({
            edge: `${line.edge.from}->${line.edge.to}`,
            x: a.x,
            y1: Math.min(a.y, b.y),
            y2: Math.max(a.y, b.y),
          });
        }
      }
    }
    for (const [i, r] of runs.entries()) {
      for (const s of runs.slice(i + 1)) {
        if (s.edge === r.edge || s.y1 >= r.y2 || s.y2 <= r.y1) continue;
        expect(Math.abs(s.x - r.x), `${r.edge} and ${s.edge}`).toBeGreaterThanOrEqual(12);
      }
    }
  });

  it("writes the count of an arrow that stands for several imports, and no count of 1", () => {
    const graph = ledgerSuiteGraph();
    graph.edges = graph.edges.map((e) =>
      e.from.includes("packages/app/") && e.to.includes("packages/api/") ? { ...e, count: 3 } : e,
    );
    const { container } = renderTab({ graph, selected: null, node: null });
    const labels = [...container.querySelectorAll(".lm-elabel")].map((l) => l.textContent);
    expect(labels).toContain("3");
    expect(labels).not.toContain("1");
  });
});

describe("N-P2-21 and N3-P2-34: the first view cuts no box and no group name at its top", () => {
  it("shows the entry over the selected cluster whole", () => {
    const layout = computeFullLayout(ledgerSuiteGraph(), { width: 1180 });
    const view = { w: 1180, h: 520, bottom: 48 };
    const v = firstView(layout, view, ["f:packages/app/index.js"], "c:packages/billing/");
    const entry = layout.nodes.find((n) => n.node.id === "f:packages/billing/index.js")!;
    expect(v.y + entry.y * v.zoom).toBeGreaterThanOrEqual(0);
    for (const n of layout.nodes) {
      const top = v.y + n.y * v.zoom;
      expect(top < -1 && top + n.h * v.zoom > 1, n.node.id).toBe(false);
    }
  });

  /** A module level whose first row is inside an open folder, as `cli` in map-modules. */
  function openTopFolder(): FlowGraph {
    const file = (id: string, parent: string) =>
      makeNode({ id, level: "module", path: id.slice(2, -1), name: id.slice(6, -1), parent });
    return {
      ...expenseModulesGraph(),
      nodes: [
        makeNode({
          id: "d:cli/",
          level: "folder",
          path: "cli",
          name: "cli",
          open: true,
          openable: true,
        }),
        file("m:cli/main/", "d:cli/"),
        file("m:cli/args/", "d:cli/"),
        makeNode({ id: "m:core/", level: "module", path: "core", name: "core" }),
      ],
      edges: [edge("m:cli/main/", "m:core/"), edge("m:cli/args/", "m:core/")],
      layers: { "m:cli/main/": 0, "m:cli/args/": 0, "m:core/": 1 },
      entries: [],
    };
  }

  it("keeps the name of the top group inside the canvas", () => {
    const layout = computeFullLayout(openTopFolder(), { width: 900 });
    const group = layout.groups.find((g) => g.node.id === "d:cli/")!;
    expect(group.y - GROUP_LABEL_ROOM).toBeGreaterThanOrEqual(0);
  });

  it("opens with the name of the group around the first boxes in view", () => {
    const layout = computeFullLayout(openTopFolder(), { width: 900, height: 2000 });
    const tall = { ...layout, height: 3000 };
    const group = layout.groups.find((g) => g.node.id === "d:cli/")!;
    const v = firstView(tall, { w: 900, h: 200 }, ["m:core/", "m:cli/main/"]);
    expect(v.y + (group.y - 10) * v.zoom).toBeGreaterThanOrEqual(0);
  });
});

describe("N3-P2-33: a folder open into one box draws no box around it", () => {
  function oneMember(): FlowGraph {
    return {
      ...expenseModulesGraph(),
      nodes: [
        makeNode({ id: "f:cli/main.js", level: "file", path: "cli/main.js", name: "main.js" }),
        makeNode({
          id: "d:report/",
          level: "folder",
          path: "report",
          name: "report",
          modules: 1,
          open: true,
          openable: true,
        }),
        makeNode({
          id: "m:report/",
          level: "module",
          path: "report",
          name: "report",
          parent: "d:report/",
        }),
      ],
      edges: [edge("f:cli/main.js", "d:report/")],
      layers: { "f:cli/main.js": 0, "m:report/": 1 },
      entries: ["cli/main.js"],
    };
  }

  it("draws the one box alone, and the line to the folder ends on it", () => {
    const layout = computeFullLayout(oneMember(), { width: 900 });
    expect(layout.groups.map((g) => g.node.id)).not.toContain("d:report/");
    const report = layout.nodes.find((n) => n.node.id === "m:report/")!;
    const line = layout.edges.find((e) => e.edge.from === "f:cli/main.js")!;
    const end = corners(line.d).at(-1)!;
    expect(end.y).toBe(report.y);
    expect(end.x).toBeGreaterThan(report.x);
    expect(end.x).toBeLessThan(report.x + report.w);
    const { container } = renderTab({ graph: oneMember(), selected: null, node: null });
    expect(container.querySelector('[data-group="d:report/"]')).toBeNull();
  });
});

describe("N3-P2-36: the agent path is a line through its steps, whichever way the imports point", () => {
  const overlays = (nodes: string[]): MapOverlays => ({
    ...richOverlays(),
    path: { tool: "claude-code", session: 14, episode: 14, nodes },
  });

  it("follows an import line walked backwards", () => {
    const indexed = indexOverlays(overlays(["m:src/core/", "m:src/budget/"]));
    expect(indexed.pathEdges.has("m:src/budget/->m:src/core/")).toBe(true);
    const { container } = renderTab({
      overlays: overlays(["m:src/core/", "m:src/budget/"]),
      selected: null,
      node: null,
    });
    const line = container.querySelector('path.lm-edge[class*="lm-edge-path"]');
    expect(line).not.toBeNull();
  });

  it("draws its own line between two steps no import joins, and none to the tests lane", () => {
    const path = ["m:src/budget/", "m:src/report/", "t:test/", "m:src/commands/"];
    const { container } = renderTab({ overlays: overlays(path), selected: null, node: null });
    const steps = [...container.querySelectorAll<SVGPathElement>("path.lm-edge-step")];
    expect(steps.map((p) => p.dataset.step)).toEqual(["m:src/budget/->m:src/report/"]);
    expect(steps[0]!.classList.contains("lm-edge-path")).toBe(true);
    const mini = render(
      <MiniMap
        workspace="ws"
        graph={expenseModulesGraph()}
        overlays={overlays(path)}
        width={300}
        height={300}
      />,
    );
    expect(
      [...mini.container.querySelectorAll<SVGPathElement>("path.lm-edge-step")].map(
        (p) => p.dataset.step,
      ),
    ).toEqual(["m:src/budget/->m:src/report/"]);
  });

  it("joins a step once however often the path walks it", () => {
    const boxes = [
      { node: makeNode({ id: "a", level: "module", name: "a" }), x: 0, y: 0, w: 100, h: 40 },
      { node: makeNode({ id: "b", level: "module", name: "b" }), x: 0, y: 100, w: 100, h: 40 },
    ];
    const lines = pathStepLines(
      boxes,
      new Map([
        ["a", [1, 3]],
        ["b", [2]],
      ]),
      () => false,
      [],
      { left: 2, right: 98 },
    );
    expect(lines).toHaveLength(1);
    expect(lines[0]!.d.startsWith("M50 40")).toBe(true);
    expect(lines[0]!.d.endsWith("50 100")).toBe(true);
  });

  // Round 2, subfolder-map-followed: `total.ts -> format.ts` ran straight behind `bin/cli.ts`, which
  // stands between them, and read as two lines, one into that box and one out of it.
  it.each([
    ["expense", expenseModulesGraph],
    ["ledger", ledgerSuiteGraph],
    ["shop", shopGraph],
    ["pulled", pulledGraph],
    ["made up", () => madeUpGraph(5)],
  ] as const)(
    "passes behind no box between two steps, from any box to any other: %s",
    (_, make) => {
      const graph = make();
      const maps = [
        ...[540, 1200].map((width) => ({ ...computeFullLayout(graph, { width }), margin: 8 })),
        ...[240, 300].map((width) => ({
          ...computeCompactLayout(graph, width, 114, (n) => miniLabelWidth(n.name)),
          margin: 2,
        })),
      ];
      let around = 0;
      for (const map of maps) {
        const drawn = map.edges.filter((line) => !line.isTestEdge);
        const joined = (a: string, b: string) =>
          drawn.some((line) =>
            [line.edge, ...line.members].some(
              (e) => (e.from === a && e.to === b) || (e.from === b && e.to === a),
            ),
          );
        for (const a of map.nodes) {
          for (const b of map.nodes) {
            if (a === b) continue;
            const [line] = pathStepLines(
              map.nodes,
              new Map([
                [a.node.id, [1]],
                [b.node.id, [2]],
              ]),
              joined,
              drawn,
              { left: map.margin, right: map.width - map.margin },
            );
            if (!line) continue;
            const points = corners(line.d);
            const behind = map.nodes.filter(
              (o) =>
                o !== a &&
                o !== b &&
                points.some(
                  (p) =>
                    p.x > o.x + 1 && p.x < o.x + o.w - 1 && p.y > o.y + 1 && p.y < o.y + o.h - 1,
                ),
            );
            expect(
              behind.map((o) => o.node.id),
              `${map.width}: ${a.node.id} -> ${b.node.id} ${line.d}`,
            ).toEqual([]);
            // It leaves one box and ends on the other.
            const on = (p: { x: number; y: number }, box: typeof a) =>
              p.x >= box.x - 1 &&
              p.x <= box.x + box.w + 1 &&
              p.y >= box.y - 1 &&
              p.y <= box.y + box.h + 1;
            expect(on(points[0]!, a) && on(points.at(-1)!, b), line.d).toBe(true);
            if (line.d.includes("Q")) around++;
          }
        }
      }
      expect(around).toBeGreaterThan(0);
    },
  );
});

describe("N3-P2-38 and N-P2-19: line and ring colors", () => {
  it("draws the selected box's lines in the muted color, heavier", () => {
    const hot = rule(".lm-edge-hot");
    expect(hot).toContain("stroke: var(--lm-muted)");
    expect(hot).not.toContain("--vscode-foreground");
    expect(rule(".lm-arrowhead-hot")).toContain("fill: var(--lm-muted)");
    expect(Number(/stroke-width: ([\d.]+)/.exec(hot)![1])).toBeGreaterThan(
      Number(/stroke-width: ([\d.]+)/.exec(rule(".lm-edge"))![1]),
    );
  });

  it("rings the selected box in the contrast border where the theme has one", () => {
    expect(rule(".lm-node-selected")).toContain(
      "outline: 2px solid var(--vscode-contrastBorder, var(--vscode-focusBorder))",
    );
  });
});

describe("N3-P2-35, N3-P2-37 and N-P2-30: the side panel", () => {
  it("lays its actions on one line, each as wide as its text (G8-DESIGN-7 P2-8)", () => {
    const line = rule(".lm-p-actions");
    expect(line).toContain("display: flex");
    expect(line).toContain("flex-wrap: wrap");
    const { container } = renderTab({}, "ko");
    const actions = container.querySelector(".lm-p-actions")!;
    expect(within(actions as HTMLElement).getByText("영향 범위 강조")).toBeTruthy();
  });

  it("names the tests that cover the box in one sentence", () => {
    renderTab();
    const panel = screen.getByRole("complementary");
    expect(within(panel).getByText("Covered by budget.test.ts.")).toBeTruthy();
    expect(within(panel).queryByText(/test covers it/)).toBeNull();
    cleanup();
    renderTab({}, "ko");
    expect(screen.getByText("확인하는 테스트: budget.test.ts")).toBeTruthy();
  });

  it("writes the test command as text with a prompt, not as a box like the button under it", () => {
    const node = makeTabState().node!;
    node.impact = { ...node.impact!, run: ["npm test -- budget cli csv"] };
    const { container } = renderTab({ node });
    const cmd = container.querySelector(".lm-code-cmd")!;
    expect(cmd.textContent).toBe("npm test -- budget cli csv");
    const chip = rule(".lm-code.lm-code-cmd");
    expect(chip).toContain("border-color: transparent");
    expect(chip).toContain("align-self: flex-start");
    expect(rule(".lm-code.lm-code-cmd::before")).toContain('content: "$ "');
  });
});

describe("N3-P2-40: the smaller folders, when only one, are named by that folder", () => {
  it("names one smaller folder by its name and several by their count", () => {
    loadMapCatalog("en");
    const smaller = { id: "c:~smaller/", level: "cluster" as const, modules: 1 };
    expect(nodeName({ ...smaller, name: "1 smaller folder", face: "scripts" })).toBe("scripts");
    expect(nodeName({ ...smaller, name: "9 smaller folders", face: "tools, scripts, docs…" })).toBe(
      "9 smaller folders",
    );
  });

  it("writes the folder once on the map", () => {
    const { container } = renderTab({ graph: ledgerSuiteGraph(), selected: null, node: null });
    const box = container.querySelector<HTMLElement>('button[data-node="c:~smaller/"]')!;
    expect(box.querySelector(".lm-node-title")?.textContent).toBe("scripts");
    expect(box.textContent!.match(/scripts/g)).toHaveLength(1);
  });
});

describe("N3-P2-42: a Run's line takes more lines instead of losing its file", () => {
  it("draws the Run line with a clamp of three lines (two did not hold its file in the lane, N5-P1-3)", () => {
    const { container } = renderTab({}, "ko");
    const run = container.querySelector('button[data-node="m:src/io/"] .lm-node-run')!;
    expect(run.textContent).toContain("격리 실행 #7");
    const text = rule(".lm-node-status.lm-node-run > span:last-child");
    expect(text).toContain("-webkit-line-clamp: 3");
    expect(text).toContain("white-space: normal");
  });

  it("keeps a Korean `수정 중` and `27번 줄` and an English `at <time>` on one line (P2-9)", () => {
    const ko = JSON.parse(readFileSync(join(root, "extension/webview/l10n/map.ko.json"), "utf8"));
    // The legend is on one line by its style.
    const said = Object.entries<string>(ko).filter(([key]) => !key.startsWith("map.legend."));
    expect(said.filter(([, text]) => text.includes("수정 중"))).toEqual([]);
    expect(said.filter(([, text]) => text.includes("번 줄"))).toEqual([]);
    for (const key of [
      "flow.overlay.editing",
      "flow.overlay.editingLines",
      "flow.overlay.runEditing",
      "map.node.editingHere",
      "map.node.editingLinesHere",
    ])
      expect(ko[key], key).toContain("수정\u00a0중");
    // The lines of a file are 번 줄 in every view, never 행.
    for (const key of ["flow.overlay.editingLines", "map.node.editingLinesHere"])
      expect(ko[key], key).toContain("{from}–{to}번\u00a0줄 ");
    for (const key of ["flow.overlay.editingLine", "map.node.editingLineHere"])
      expect(ko[key], key).toContain("{line}번\u00a0줄 ");
    expect(said.filter(([, text]) => /\}행/.test(text))).toEqual([]);
    const en = JSON.parse(readFileSync(join(root, "extension/webview/l10n/map.en.json"), "utf8"));
    expect(en["flow.overlay.reading"]).toContain("at\u00a0{time, time}");
  });
});

describe("N3-P2-20: the sidebar view says it reads the project the first time", () => {
  it("shows the reading line in place of `No source files` while the host reads", () => {
    loadMapCatalog("en");
    const graph = {
      ...expenseModulesGraph(),
      nodes: [],
      edges: [],
      indexing: { done: 0, total: 0 },
    };
    const state = {
      now: NOW,
      workspace: { id: "ws", root: "/tmp/ws", name: "ws", seq: 1 },
      graph,
      overlays: { ...richOverlays(), path: null, editing: [], reading: [] },
      line: null,
      reach: null,
    } as unknown as MapViewState;
    const { container } = render(
      <MapViewPage language="en" state={state} api={makeApi()} subscribe={makeBus().subscribe} />,
    );
    expect(container.querySelector("[data-empty]")?.getAttribute("data-empty")).toBe("reading");
    expect(screen.getByRole("status").textContent).toBe("Reading the project…");
    expect(container.textContent).not.toContain("No source files in this map yet");
    fireEvent.click(screen.getByRole("button", { name: "Open map" }));
  });
});
