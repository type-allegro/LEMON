// @vitest-environment jsdom
// The map findings of the B15 re-audit (G8-DESIGN-2; docs/extension.md sections 6.6, 12.2, 12.6,
// 12.7 and 12.8): each test shows one finding fixed at its cause, in the layout, the tab, the side
// panel, the mini map or the sidebar view.
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { FlowEdge, FlowGraph, FlowNodeOverlay, FlowNodeResult } from "../../src/shared/flow";
import type { MapOverlays } from "../../src/shared/messages";
import {
  computeCompactLayout,
  computeFullLayout,
  firstView,
  fitGroups,
  type PlacedGroup,
  type PlacedNode,
} from "./layout";
import { MapTabPage } from "./MapTabPage";
import { viewMapHeight } from "./MapViewPage";
import { MiniMap } from "./MiniMap";
import { edgeTargets } from "./SidePanel";
import {
  budgetNodeResult,
  clusteredGraph,
  expenseModulesGraph,
  ledgerSuiteGraph,
  loadMapCatalog,
  makeApi,
  makeBus,
  makeNode,
  makeTabState,
  NOW,
  richOverlays,
} from "./testFixtures";

afterEach(cleanup);

const css = readFileSync(join(process.cwd(), "extension/webview/map/map.css"), "utf8");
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

/** The points of an SVG path of the map (M, L, H, V, Q and C), its curves sampled. */
function pathPoints(d: string): { x: number; y: number }[] {
  const out: { x: number; y: number }[] = [];
  let x = 0;
  let y = 0;
  for (const [, cmd, args] of d.matchAll(/([MLHVQC])([^MLHVQC]*)/g)) {
    const v = (args!.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
    const curve = (ctrl: number[], tx: number, ty: number) => {
      const xs = [x, ...ctrl.filter((_, i) => i % 2 === 0), tx];
      const ys = [y, ...ctrl.filter((_, i) => i % 2 === 1), ty];
      for (let i = 1; i <= 32; i++) {
        let [px, py] = [[...xs], [...ys]];
        const t = i / 32;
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

type Box = { x: number; y: number; w: number; h: number };
const inside = (p: { x: number; y: number }, b: Box) =>
  p.x > b.x + 1 && p.x < b.x + b.w - 1 && p.y > b.y + 1 && p.y < b.y + b.h - 1;
const endOf = (d: string) => {
  const m = d.match(/(-?\d+) (-?\d+)$/)!;
  return { x: Number(m[1]), y: Number(m[2]) };
};

/**
 * A Files level like the audit's `shop-api`: cli/main.js over an open folder `report` of three
 * files over core/expense.js. A straight line from main.js down to expense.js would cross the
 * report group.
 */
function reportGroupGraph(): FlowGraph {
  const file = (path: string, parent: string | null, extra = {}) =>
    makeNode({
      id: `f:${path}`,
      level: "file",
      path,
      name: path.split("/").pop()!,
      parent,
      ...extra,
    });
  return {
    ...expenseModulesGraph(),
    level: "file",
    nodes: [
      file("cli/main.js", null, { entry: "package.json bin" }),
      makeNode({
        id: "d:report/",
        level: "folder",
        path: "report",
        name: "report",
        files: 3,
        openable: true,
        open: true,
      }),
      file("report/a.js", "d:report/"),
      file("report/b.js", "d:report/"),
      file("report/c.js", "d:report/"),
      file("core/expense.js", null),
    ],
    edges: [
      edge("f:cli/main.js", "f:core/expense.js"),
      edge("f:cli/main.js", "d:report/"),
      edge("f:report/b.js", "f:core/expense.js"),
    ],
    entries: ["cli/main.js"],
    layers: {
      "f:cli/main.js": 0,
      "f:report/a.js": 1,
      "f:report/b.js": 1,
      "f:report/c.js": 1,
      "f:core/expense.js": 2,
    },
    clusters: [],
  };
}

function renderTab(
  overrides: Parameters<typeof makeTabState>[0] = {},
  language: "en" | "ko" = "en",
) {
  loadMapCatalog(language);
  const api = makeApi();
  const view = render(
    <MapTabPage
      language={language}
      state={makeTabState(overrides)}
      api={api}
      subscribe={makeBus().subscribe}
    />,
  );
  return { api, ...view };
}

const nodeButton = (container: HTMLElement, id: string) =>
  container.querySelector<HTMLElement>(`button[data-node="${CSS.escape(id)}"]`)!;

describe("P2-8 (promoted to P1): entry points read as the top of their own cluster", () => {
  it("ends every line from another cluster on the cluster's box, never on the entry over it", () => {
    const layout = computeFullLayout(ledgerSuiteGraph(), { width: 1180 });
    const entries = new Map(
      layout.nodes.filter((n) => n.node.entry && n.node.parent).map((n) => [n.node.id, n]),
    );
    for (const line of layout.edges.filter((e) => e.members.length > 0)) {
      expect(entries.has(line.edge.to), line.edge.to).toBe(false);
      // Nor does the arrow end on the entry box's bottom edge.
      const end = endOf(line.d);
      for (const box of entries.values()) {
        expect(end.y === box.y + box.h && end.x > box.x && end.x < box.x + box.w).toBe(false);
      }
    }
    // billing requires notify/index.js: one line from billing's box to notify's box.
    const billing = layout.edges.filter((e) =>
      e.members.some((m) => m.from === "f:packages/billing/index.js"),
    );
    expect(billing.map((e) => e.edge.to).sort()).toEqual([
      "c:packages/notify/",
      "c:packages/shared/",
    ]);
  });

  it("ends the arrows into a cluster on its top, clear of its entry's dotted line and of each other", () => {
    // The entry stands in the row of entry points, its dotted line coming into the cluster's top
    // (G8-DESIGN-4 N4-P1-2); an arrow beside it, or beside another arrow, by less than 18 px
    // read as one line with it (N-P2-20).
    const layout = computeFullLayout(ledgerSuiteGraph(), { width: 1180 });
    const at = (id: string) => layout.nodes.find((n) => n.node.id === id)!;
    for (const name of ["api", "auth", "billing", "notify", "shared"]) {
      const cluster = at(`c:packages/${name}/`);
      const dotted = layout.edges.find(
        (e) => e.edge.from === `f:packages/${name}/index.js` && e.edge.to === cluster.node.id,
      )!;
      const ends = [Number(/^M(-?\d+) /.exec(dotted.d)![1])];
      const into = layout.edges.filter((e) => e.edge.to === cluster.node.id && !e.faint);
      for (const line of into) {
        const end = endOf(line.d);
        expect(end.y, name).toBe(cluster.y);
        expect(end.x, name).toBeGreaterThan(cluster.x);
        expect(end.x, name).toBeLessThan(cluster.x + cluster.w);
        for (const other of ends)
          expect(Math.abs(end.x - other), `${name}: ${line.d}`).toBeGreaterThanOrEqual(18);
        ends.push(end.x);
      }
    }
  });

  it("spreads the layers down a taller canvas, at most twice the least gap", () => {
    const graph = expenseModulesGraph();
    const tight = computeFullLayout(graph, { width: 1180 });
    const tall = computeFullLayout(graph, { width: 1180, height: 1400 });
    const y = (l: typeof tight, id: string) => l.nodes.find((n) => n.node.id === id)!.y;
    const gap = (l: typeof tight) => y(l, "m:src/io/") - y(l, "m:src/core/");
    expect(gap(tall)).toBeGreaterThan(gap(tight));
    expect(gap(tall) - 92).toBeLessThanOrEqual((gap(tight) - 92) * 2);
    // A canvas shorter than the graph changes nothing.
    expect(computeFullLayout(graph, { width: 1180, height: 200 })).toEqual(tight);
  });

  // In the words of the toolbar's window (G8-FIRSTFIX-1): with the first setting, the last hour, a
  // box whose file changed two hours ago said "No change today".
  it.each([
    ["hour", "No change in the last hour", "최근 1시간 동안 변경 없음"],
    ["today", "No change today", "오늘 변경 없음"],
    ["day", "No change in 24 hours", "24시간 동안 변경 없음"],
    ["week", "No change in 7 days", "7일간 변경 없음"],
  ] as const)(
    "writes what changed on an entry box that is a box of its own (bin/cli.ts): %s",
    (activity, en, ko) => {
      const overlays = { ...richOverlays(), path: null, reading: [] };
      for (const [language, words] of [
        ["en", en],
        ["ko", ko],
      ] as const) {
        const { container, unmount } = renderTab({ overlays, activity }, language);
        const cli = nodeButton(container, "f:bin/cli.ts");
        expect(within(cli).getByText(words)).toBeTruthy();
        unmount();
      }
    },
  );

  it("runs a line around a group it does not belong to (cli → core past report)", () => {
    const layout = computeFullLayout(reportGroupGraph(), { width: 1000 });
    const report = layout.groups.find((g) => g.node.id === "d:report/")!;
    const line = layout.edges.find(
      (e) => e.edge.from === "f:cli/main.js" && e.edge.to === "f:core/expense.js",
    )!;
    const withLabel = { x: report.x, y: report.y - 10, w: report.w, h: report.h + 10 };
    expect(pathPoints(line.d).some((p) => inside(p, withLabel))).toBe(false);
    // Nor behind any box it does not join.
    for (const box of layout.nodes) {
      if (box.node.id === "f:cli/main.js" || box.node.id === "f:core/expense.js") continue;
      expect(
        pathPoints(line.d).some((p) => inside(p, box)),
        box.node.id,
      ).toBe(false);
    }
  });

  it("keeps a node's time on one line, in English and in Korean", () => {
    const at = new Date(2026, 11, 21, 6, 29).getTime();
    const overlays: MapOverlays = {
      ...richOverlays(),
      editing: [],
      reading: [{ node: "m:src/budget/", tool: "claude-code", at }],
    };
    for (const [language, whole] of [
      ["en", "6:29\u00a0AM"],
      ["ko", "오전\u00a06:29"],
    ] as const) {
      const { container, unmount } = renderTab({ overlays }, language);
      const live = nodeButton(container, "m:src/budget/").querySelector(".lm-node-live")!;
      expect(live.textContent, language).toContain(whole);
      expect(live.textContent).not.toMatch(/6:29[ \u202f]AM|오전[ \u202f]6:29/);
      unmount();
    }
  });

  it("shows two episode links on a row and the rest behind `N more`", () => {
    const base = budgetNodeResult();
    const episode = base.why.episodes[0]!;
    const node: FlowNodeResult = {
      ...base,
      why: {
        ...base.why,
        episodes: [20, 19, 18, 17, 16].map((number) => ({
          ...episode,
          id: 100 + number,
          number,
          session: number,
          title: "Add a monthly budget cap warning.",
        })),
      },
    };
    renderTab({ node });
    const why = screen.getByText("Your prompt: “Add a monthly budget cap warning.”").parentElement!;
    // Each link is named for what it does; on screen the links share one label and show their
    // numbers (G8-DESIGN-3 P2-8: `Open episode #19 Open episode #18` read as one phrase).
    const links = () =>
      within(why)
        .getAllByRole("button")
        .map((b) => b.getAttribute("aria-label") ?? b.textContent);
    const shown = () =>
      within(why)
        .getAllByRole("button")
        .map((b) => b.textContent);
    expect(links()).toEqual(["Open episode #20", "Open episode #19", "3 more"]);
    expect(shown()).toEqual(["#20", "#19", "3 more"]);
    expect(within(why).getByText("Episodes")).toBeTruthy();
    fireEvent.click(within(why).getByRole("button", { name: "3 more" }));
    expect(links()).toEqual([20, 19, 18, 17, 16].map((n) => `Open episode #${n}`));
  });
});

describe("N-P1-4: an Other files node keeps its folder", () => {
  it("shortens a long folder in the middle and keeps the folder's own name", () => {
    const graph = ledgerSuiteGraph();
    const other = graph.nodes.find((n) => n.id === "o:.claude/")!;
    other.path = "tools/scripts/generated/claude-hooks/";
    const { container } = renderTab({ graph, selected: null, node: null });
    // Beside the root's box it is titled by its folder (N4-P2-27), shortened in the middle; the
    // tooltip says it whole.
    const box = nodeButton(container, other.id);
    const title = box.querySelector(".lm-node-title")!;
    expect(title.textContent).toMatch(/claude-hooks$/);
    expect(title.textContent).toContain("…");
    expect(box.getAttribute("title")).toBe("Other files in tools/scripts/generated/claude-hooks");
  });
});

describe("N-P1-5: the side panel names packages, not their index.js", () => {
  it("names a cluster's entry file by its cluster at the cluster level", () => {
    const graph = clusteredGraph(false);
    expect(
      edgeTargets(["f:apps/cli/bin/cli.ts", "c:apps/cli/", "f:apps/api/src/server.ts"], graph),
    ).toEqual([
      { id: "c:apps/cli/", name: "apps/cli" },
      { id: "c:apps/api/", name: "apps/api" },
    ]);
  });

  it("adds the folders over two names that would read alike", () => {
    const graph = {
      level: "file" as const,
      nodes: ["packages/app/index.js", "packages/api/index.js", "src/main.js"].map((path) =>
        makeNode({ id: `f:${path}`, level: "file", path, name: path.split("/").pop()! }),
      ),
    };
    expect(
      edgeTargets(
        graph.nodes.map((n) => n.id),
        graph,
      ).map((t) => t.name),
    ).toEqual(["app/index.js", "api/index.js", "main.js"]);
  });

  it("lists the packages in the panel and selects one on click", () => {
    const graph = clusteredGraph(false);
    const ledger = graph.nodes.find((n) => n.id === "c:packages/ledger/")!;
    const node: FlowNodeResult = {
      ...budgetNodeResult(),
      node: ledger,
      importers: ["f:apps/api/src/server.ts", "c:apps/cli/"],
      imports: ["c:packages/shared/"],
    };
    const { api } = renderTab({ graph, selected: ledger.id, node });
    const panel = screen.getByRole("complementary");
    const meta = panel.querySelector(".lm-p-meta")!;
    expect(meta.textContent).toContain("used by apps/api, apps/cli");
    expect(meta.textContent).toContain("uses packages/shared");
    expect(meta.textContent).not.toContain("server.ts");
    fireEvent.click(within(panel).getByRole("button", { name: "apps/api" }));
    expect(api.posted).toContainEqual({
      type: "mapSelect",
      host: "local",
      workspace: "ws-expense",
      node: "c:apps/api/",
    });
  });
});

describe("N-P2-7: two boxes of one mini map row keep room for the arrow between them", () => {
  it("leaves a gap the arrow shows in and draws it straight across", () => {
    const graph = expenseModulesGraph();
    graph.layers["m:src/io/"] = graph.layers["m:src/core/"]!;
    for (const width of [240, 300]) {
      const layout = computeCompactLayout(graph, width, 114);
      const core = layout.nodes.find((n) => n.node.id === "m:src/core/")!;
      const io = layout.nodes.find((n) => n.node.id === "m:src/io/")!;
      expect(core.y).toBe(io.y);
      const [left, right] = core.x < io.x ? [core, io] : [io, core];
      expect(right.x - (left.x + left.w)).toBeGreaterThanOrEqual(20);
      const line = layout.edges.find(
        (e) => e.edge.from === "m:src/core/" && e.edge.to === "m:src/io/",
      )!;
      const y = Math.round(core.y + core.h / 2);
      expect(line.d).toMatch(new RegExp(`^M\\d+ ${y} H\\d+$`));
    }
  });
});

describe("N-P2-16: the activity menu takes the webviews' shared select style", () => {
  it("has no map-local class or rule that would win over it", () => {
    renderTab();
    const select = screen.getByRole("combobox", { name: /activity/i });
    expect(select.className).toBe("");
    expect(css).not.toMatch(/(^|[\s,}])select\b|\.lm-select/);
  });
});

describe("N-P2-17: the tests lane draws no lines", () => {
  it("draws no line from the lane when a node it covers is selected, and says what it covers", () => {
    const { container } = renderTab();
    const tests = nodeButton(container, "t:test/");
    const left = Math.round(parseFloat(tests.style.left));
    const paths = [...container.querySelectorAll("path.lm-edge")];
    expect(paths.length).toBeGreaterThan(0);
    for (const p of paths) expect(p.getAttribute("d")!.startsWith(`M${left} `)).toBe(false);
    expect(within(tests).getByText("Covers budget")).toBeTruthy();
  });

  it("says how many modules it covers when nothing it covers is selected", () => {
    const { container } = renderTab({ selected: null, node: null });
    expect(within(nodeButton(container, "t:test/")).getByText("Covers 4 modules")).toBeTruthy();
  });
});

describe("N-P2-18: the side panel says `used by` once", () => {
  it("names each importer once, in the subtitle", () => {
    const node = {
      ...budgetNodeResult(),
      importers: ["m:src/commands/"],
      imports: ["m:src/core/"],
    };
    renderTab({ node });
    const panel = screen.getByRole("complementary");
    expect(within(panel).getAllByText(/used by/i)).toHaveLength(1);
    expect(within(panel).getAllByRole("button", { name: "commands" })).toHaveLength(1);
    expect(within(panel).getAllByRole("button", { name: "core" })).toHaveLength(1);
  });
});

describe("N-P2-19: the selection ring stands apart from the editing ring", () => {
  it("draws the focus border outside the editing and impact rings, with a gap", () => {
    const reach = (selector: string) =>
      Math.max(...[...rule(selector).matchAll(/0 0 0 (\d+)px/g)].map((m) => Number(m[1])));
    const selected = rule(".lm-node-selected");
    expect(selected).toContain("var(--vscode-focusBorder)");
    const offset = Number(/outline-offset: (\d+)px/.exec(selected)![1]);
    expect(offset).toBeGreaterThanOrEqual(reach(".lm-node-editing") + 2);
    expect(offset).toBeGreaterThanOrEqual(reach(".lm-node-impacted") + 2);
  });
});

describe("N-P2-20: the edges between two boxes are one line with their total", () => {
  it("joins an entry's imports with its cluster's into one line and one count", () => {
    const graph = clusteredGraph(false);
    graph.edges.push(edge("f:apps/api/src/server.ts", "c:packages/ledger/", 3));
    const layout = computeFullLayout(graph, { width: 1180 });
    const lines = layout.edges.filter((e) => e.edge.to === "c:packages/ledger/");
    expect(lines).toHaveLength(1);
    expect(lines[0]!.edge).toMatchObject({ from: "c:apps/api/", count: 217 });
    expect(lines[0]!.members).toHaveLength(2);
    const pairs = layout.edges.map((e) => `${e.edge.from}->${e.edge.to}`);
    expect(new Set(pairs).size).toBe(pairs.length);
    const { container } = renderTab({ graph, selected: null, node: null });
    const labels = [...container.querySelectorAll(".lm-elabel")].map((l) => l.textContent);
    expect(labels).toContain("217");
    expect(labels).not.toContain("214");
  });
});

describe("N-P2-21: the first view shows the selected box", () => {
  it("centers the selected box when the boxes to show do not fit", () => {
    const layout = computeFullLayout(ledgerSuiteGraph(), { width: 1180 });
    const view = { w: 900, h: 320 };
    const selected = layout.nodes.find((n) => n.node.id === "c:packages/shared/")!;
    const v = firstView(layout, view, ["f:packages/app/index.js"], selected.node.id);
    expect(selected.y * v.zoom + v.y).toBeGreaterThanOrEqual(0);
    expect((selected.y + selected.h) * v.zoom + v.y).toBeLessThanOrEqual(view.h);
    expect(selected.x * v.zoom + v.x).toBeGreaterThanOrEqual(0);
    expect((selected.x + selected.w) * v.zoom + v.x).toBeLessThanOrEqual(view.w);
  });
});

describe("N-P2-22: a group holds its boxes as tall as they are drawn", () => {
  it("grows a group and the map for a box drawn taller than its layout height", () => {
    const layout = computeFullLayout(expenseModulesGraph(), { width: 1180 });
    const io = layout.nodes.find((n) => n.node.id === "m:src/io/")!;
    const src = (groups: PlacedGroup[]) => groups.find((g) => g.node.id === "d:src/")!;
    const fitted = fitGroups(layout, new Map([["m:src/io/", io.h + 60]]));
    expect(src(fitted.groups).y + src(fitted.groups).h).toBeGreaterThanOrEqual(
      io.y + io.h + 60 + 16,
    );
    expect(fitted.height).toBeGreaterThanOrEqual(src(fitted.groups).y + src(fitted.groups).h);
    // A group never shrinks, and measured heights below the layout's change nothing.
    expect(fitGroups(layout, new Map([["m:src/io/", 10]])).groups).toEqual(layout.groups);
  });

  it("gives a box with a chip of imports not drawn the room of the chip's row", () => {
    const graph = expenseModulesGraph();
    const plain = computeFullLayout(graph).nodes.find((n) => n.node.id === "m:src/core/")!;
    graph.nodes.find((n) => n.id === "m:src/core/")!.unresolved = 2;
    const layout = computeFullLayout(graph);
    const core = layout.nodes.find((n) => n.node.id === "m:src/core/")!;
    expect(core.h).toBeGreaterThan(plain.h);
    const src = layout.groups.find((g) => g.node.id === "d:src/")!;
    for (const n of layout.nodes.filter((p: PlacedNode) => p.node.parent === "d:src/")) {
      expect(n.y + n.h, n.node.id).toBeLessThanOrEqual(src.y + src.h);
    }
  });
});

describe("N-P2-23: imports a node cannot draw", () => {
  it("says `2 imports not drawn` and why on hover", () => {
    const graph = expenseModulesGraph();
    graph.nodes.find((n) => n.id === "m:src/core/")!.unresolved = 2;
    const { container } = renderTab({ graph });
    const chip = within(nodeButton(container, "m:src/core/")).getByText("2 imports not drawn");
    expect(chip.getAttribute("title")).toMatch(/computed when the code runs/);
    // It may also be a name that leads to no file (section 12.2).
    expect(chip.getAttribute("title")).toMatch(/found no file or package/);
    expect(container.textContent).not.toContain("cannot follow");
  });
});

describe("boxes no arrow leads to while an import is not drawn", () => {
  const orphaned = (maybeReached: boolean): FlowGraph => {
    const graph = expenseModulesGraph();
    graph.nodes.push(
      makeNode({
        id: "m:src/orphan/",
        level: "module",
        path: "src/orphan",
        name: "orphan",
        parent: "d:src/",
        ...(maybeReached ? { maybeReached } : {}),
      }),
    );
    return graph;
  };
  const bar = (graph: FlowGraph, language: "en" | "ko" = "en") => {
    loadMapCatalog(language);
    const { container } = render(
      <MapTabPage
        language={language}
        state={makeTabState({ graph })}
        api={makeApi()}
        subscribe={makeBus().subscribe}
      />,
    );
    const text = container.querySelector(".lm-unreached-bar")?.textContent;
    cleanup();
    return text;
  };

  it("says that an import not drawn may lead there, and only then", () => {
    expect(bar(orphaned(false))).toBe("Not reached from an entry point");
    expect(bar(orphaned(true))).toBe(
      "No arrow from an entry point leads here, but an import LEMON could not draw may",
    );
    expect(bar(orphaned(true), "ko")).toBe(
      "진입점에서 이어지는 화살표는 없지만, LEMON이 그리지 못한 import가 닿을 수 있음",
    );
    // A box the arrows reach says nothing, whatever another import may name.
    const reached = expenseModulesGraph();
    reached.nodes.find((n) => n.id === "m:src/core/")!.maybeReached = true;
    expect(bar(reached)).toBeUndefined();
  });
});

describe("N-P2-24: one now row per file and agent in the side panel", () => {
  it("keeps the newer of an edit and a read of the same file", () => {
    const overlay = (kind: "editing" | "reading", at: number): FlowNodeOverlay => {
      const args: Record<string, string | number> = {
        tool: "Claude Code",
        path: "src/net/retry.ts",
      };
      if (kind === "reading") args.time = at;
      return {
        kind,
        tool: "claude-code",
        session: 14,
        episode: 114,
        text: {
          code: `flow.overlay.${kind === "editing" ? "editing" : "reading"}`,
          args,
          text: "",
        },
        at,
      };
    };
    const rows = (overlays: FlowNodeResult["overlays"]) => {
      renderTab({ node: { ...budgetNodeResult(), overlays } });
      const out = [...screen.getByRole("complementary").querySelectorAll(".lm-p-now")].map(
        (r) => r.textContent ?? "",
      );
      cleanup();
      return out;
    };
    const edited = rows([overlay("editing", NOW - 1000), overlay("reading", NOW - 5000)]);
    expect(edited).toHaveLength(1);
    expect(edited[0]).toContain("Claude Code editing src/net/retry.ts");
    const read = rows([overlay("editing", NOW - 9000), overlay("reading", NOW - 1000)]);
    expect(read).toHaveLength(1);
    expect(read[0]).toContain("Claude Code read src/net/retry.ts");
  });
});

describe("N-P2-26 and K-5: a node's live line names the file", () => {
  it("names the file the extension sent, not the node", () => {
    const overlays: MapOverlays = {
      ...richOverlays(),
      editing: [
        { node: "c:~smaller/", tool: "claude-code", at: NOW - 1000, path: "tools/month.ts" },
      ],
      reading: [
        { node: "m:src/budget/", tool: "codex", at: NOW - 2000, path: "src/budget/limits.ts" },
      ],
    };
    const graph = expenseModulesGraph();
    graph.nodes.push(
      makeNode({ id: "c:~smaller/", level: "cluster", name: "1 smaller folder", path: "" }),
    );
    graph.layers["c:~smaller/"] = 4;
    const { container } = renderTab({ graph, overlays });
    const smaller = nodeButton(container, "c:~smaller/").querySelector(".lm-node-live")!;
    expect(smaller.textContent).toBe("Claude Code editing month.ts");
    expect(smaller.getAttribute("title")).toBe("tools/month.ts");
    const budget = nodeButton(container, "m:src/budget/").querySelector(".lm-node-live")!;
    // `at` and the time stay on one line (G8-DESIGN-3 P2-8: `read budget at / 11:08 PM`).
    expect(budget.textContent).toMatch(/^Codex read limits\.ts at /);
  });

  it("names the node in the person's language when no file came with it", () => {
    const overlays: MapOverlays = {
      ...richOverlays(),
      editing: [{ node: "o:/", tool: "claude-code", at: NOW - 1000 }],
    };
    const { container } = renderTab({ overlays }, "ko");
    const live = nodeButton(container, "o:/").querySelector(".lm-node-live")!;
    expect(live.textContent).toContain("기타 파일");
    expect(live.textContent).not.toContain("Other files");
  });
});

describe("A Run's line names its node as the map names it (G8-SCENES-1 map-narrow)", () => {
  // As computeOverlays of extension/src/mapView.ts sends the line of a Run agent's earlier edits.
  const runLine = (node: string, level: string, name: string): MapOverlays["runs"][number] => ({
    node,
    run: 1,
    tool: "codex",
    text: {
      code: "flow.overlay.runEditing",
      args: { run: 1, tool: "Codex", path: name, pathNode: node, pathLevel: level },
      text: `Run #1: Codex editing ${name}`,
    },
  });
  const runText = (container: HTMLElement, id: string) =>
    [...nodeButton(container, id).querySelectorAll(".lm-node-status")]
      .map((el) => el.textContent ?? "")
      .find((text) => text.includes("Run #1") || text.includes("격리 실행 #1"));

  it("names the other files in Korean, not by their English name", () => {
    const overlays: MapOverlays = {
      ...richOverlays(),
      runs: [runLine("o:/", "other", "Other files")],
    };
    const { container } = renderTab({ overlays }, "ko");
    expect(runText(container, "o:/")).toBe("X격리 실행 #1: Codex가 기타 파일 수정\u00a0중");
  });

  it("names a module by its name, and the other files in English in English", () => {
    const overlays: MapOverlays = {
      ...richOverlays(),
      runs: [runLine("o:/", "other", "Other files"), runLine("m:src/budget/", "module", "budget")],
    };
    const { container, unmount } = renderTab({ overlays }, "ko");
    expect(runText(container, "m:src/budget/")).toBe("X격리 실행 #1: Codex가 budget 수정\u00a0중");
    unmount();
    const en = renderTab({ overlays }, "en").container;
    expect(runText(en, "o:/")).toBe("XRun #1: Codex editing Other files");
  });
});

describe("N-P2-31: a line into an open folder ends on a box inside it, beside its label", () => {
  it("ends on the folder's box, right of the group label, not on the label", () => {
    const layout = computeFullLayout(reportGroupGraph(), { width: 1000 });
    const report = layout.groups.find((g) => g.node.id === "d:report/")!;
    const line = layout.edges.find(
      (e) => e.edge.from === "f:cli/main.js" && e.members.some((m) => m.to === "d:report/"),
    )!;
    const target = layout.nodes.find((n) => n.node.id === line.edge.to)!;
    expect(target.node.parent).toBe("d:report/");
    const end = endOf(line.d);
    expect(end.y).toBe(target.y);
    expect(end.x).toBeGreaterThan(target.x);
    expect(end.x).toBeLessThan(target.x + target.w);
    // The label `report · 3 files` over the group's top left corner, as wide as layout.ts reckons.
    const labelRight = report.x + 16 + 33 + "report · 3 files".length * 7.2;
    if (target.x < labelRight) expect(end.x).toBeGreaterThan(labelRight);
  });
});

describe("N-P2-33: the sidebar view's caption stays whole inside the view, on two lines at most", () => {
  it("gives the map what the view leaves after two caption lines (G8-DESIGN-3 N-P2-33)", () => {
    expect(viewMapHeight(200, true)).toBe(200 - 18 - 40);
    expect(viewMapHeight(200, false)).toBe(200 - 18);
    expect(viewMapHeight(40, true)).toBe(72);
    expect(viewMapHeight(2000, true)).toBe(260);
  });

  it("wraps a long caption onto a second line and keeps it whole in its tooltip", () => {
    loadMapCatalog("en");
    const caption = "Editing Other files in lemon-e2e · read packages/notify";
    const { container } = render(
      <MiniMap
        workspace="ws"
        graph={expenseModulesGraph()}
        overlays={richOverlays()}
        width={260}
        height={114}
        caption={caption}
        captionActor="claude-code"
      />,
    );
    expect(container.querySelector(".lm-mini-cap")!.getAttribute("title")).toBe(caption);
    const text = rule(".lm-mini-cap > span:last-child");
    // G8-DESIGN-3 N-P2-33: on one line it ended in `read c···`.
    expect(text).not.toContain("white-space: nowrap");
    expect(text).toContain("-webkit-line-clamp: 2");
    expect(rule(".lm-mini-cap")).toContain("line-height: 18px");
  });
});
