// @vitest-environment jsdom
// The Project Map findings of the fourth B15 design audit (G8-DESIGN-4), each where the DOM or the
// layout can show it: neighbours of one row joined by a line, the turns of lines into one box,
// the breadcrumb and the group of the smaller folders at the cluster level, the lines of a file
// box, one sign of progress while the host reads the project, and the tests lane drawn solid.
import { cleanup, render, screen, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import type { FlowGraph } from "../../src/shared/flow";
import type { MapOverlays } from "../../src/shared/messages";
import { computeFullLayout } from "./layout";
import { MapTabPage } from "./MapTabPage";
import {
  expenseModulesGraph,
  ledgerSuiteGraph,
  loadMapCatalog,
  makeApi,
  makeBus,
  makeNode,
  makeTabState,
  NOW,
} from "./testFixtures";

afterEach(cleanup);

function emptyOverlays(): MapOverlays {
  return {
    editing: [],
    reading: [],
    path: null,
    checks: [],
    decisions: [],
    changed: [],
    runs: [],
    desktop: [],
    approvals: [],
  };
}

function renderTab(language: "en" | "ko", graph: FlowGraph, overlays = emptyOverlays()) {
  loadMapCatalog(language);
  return render(
    <MapTabPage
      language={language}
      state={makeTabState({ graph, overlays, selected: null, node: null })}
      api={makeApi()}
      subscribe={makeBus().subscribe}
    />,
  );
}

/** cli over core and io in one row; core uses io, and with `back` io uses core too. */
function neighbours(back: boolean): FlowGraph {
  const module = (name: string) =>
    makeNode({ id: `m:${name}/`, level: "module", path: name, name, files: 3, openable: true });
  const edge = (from: string, to: string) => ({
    from: `m:${from}/`,
    to: `m:${to}/`,
    kinds: ["import" as const],
    count: 1,
    typeOnly: false,
    cfg: false,
  });
  return {
    ...expenseModulesGraph(),
    nodes: [module("cli"), module("core"), module("io")],
    edges: [
      edge("cli", "core"),
      edge("cli", "io"),
      edge("core", "io"),
      ...(back ? [edge("io", "core")] : []),
    ],
    entries: ["cli"],
    layers: { "m:cli/": 0, "m:core/": 1, "m:io/": 1 },
    clusters: [],
  };
}

/** The straight pieces of a path drawn with M, L, H, V and Q (its turns). */
function segments(d: string): { a: { x: number; y: number }; b: { x: number; y: number } }[] {
  const out: { a: { x: number; y: number }; b: { x: number; y: number } }[] = [];
  let at = { x: 0, y: 0 };
  for (const [, cmd, args] of d.matchAll(/([MLHVQC])([^MLHVQC]*)/g)) {
    const v = (args!.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
    if (cmd === "M") at = { x: v[0]!, y: v[1]! };
    else if (cmd === "L" || cmd === "H" || cmd === "V") {
      const to =
        cmd === "L"
          ? { x: v[0]!, y: v[1]! }
          : cmd === "H"
            ? { x: v[0]!, y: at.y }
            : { x: at.x, y: v[0]! };
      out.push({ a: at, b: to });
      at = to;
    } else at = { x: v[v.length - 2]!, y: v[v.length - 1]! };
  }
  return out;
}

describe("N4-P2-12: two neighbours of one row are joined by a short solid arrow", () => {
  it("draws core → io as a straight solid line across the gap, not a dotted cycle hook", () => {
    const layout = computeFullLayout(neighbours(false), { width: 900 });
    const core = layout.nodes.find((n) => n.node.id === "m:core/")!;
    const io = layout.nodes.find((n) => n.node.id === "m:io/")!;
    expect(core.y).toBe(io.y);
    const line = layout.edges.find((e) => e.edge.from === "m:core/" && e.edge.to === "m:io/")!;
    expect(line.cycle).toBe(false);
    const m = /^M(-?\d+) (-?\d+) H(-?\d+)$/.exec(line.d)!;
    expect(m, line.d).not.toBeNull();
    const [x1, y, x2] = [Number(m[1]), Number(m[2]), Number(m[3])];
    const [left, right] = core.x < io.x ? [core, io] : [io, core];
    expect(Math.min(x1, x2)).toBe(left.x + left.w);
    expect(Math.max(x1, x2)).toBe(right.x);
    expect(y).toBe(Math.round(core.y + core.h / 2));
  });

  it("keeps the cycle's look for two boxes of one row that import each other", () => {
    const layout = computeFullLayout(neighbours(true), { width: 900 });
    const pair = layout.edges.filter(
      (e) =>
        (e.edge.from === "m:core/" && e.edge.to === "m:io/") ||
        (e.edge.from === "m:io/" && e.edge.to === "m:core/"),
    );
    expect(pair).toHaveLength(2);
    for (const line of pair) expect(line.cycle, line.d).toBe(true);
  });

  it("draws the line on the page as a solid line across, with no cycle among them", () => {
    const { container } = renderTab("en", neighbours(false));
    const paths = [...container.querySelectorAll<SVGPathElement>("path.lm-edge")];
    expect(paths.some((p) => /^M-?\d+ -?\d+ H-?\d+$/.test(p.getAttribute("d")!))).toBe(true);
    expect(container.querySelectorAll("path.lm-edge-cycle")).toHaveLength(0);
  });
});

describe("N-P2-20: lines into one box each come in at a place of their own", () => {
  it("turns each rerouted line over a box at a height of its own, never along another", () => {
    const layout = computeFullLayout(ledgerSuiteGraph(), { width: 1180 });
    const byTarget = new Map<string, { edge: string; y: number; x1: number; x2: number }[]>();
    for (const line of layout.edges) {
      if (line.faint) continue;
      for (const { a, b } of segments(line.d)) {
        if (a.y !== b.y || Math.abs(a.x - b.x) < 20) continue;
        const list = byTarget.get(line.edge.to) ?? [];
        list.push({
          edge: `${line.edge.from}->${line.edge.to}`,
          y: a.y,
          x1: Math.min(a.x, b.x),
          x2: Math.max(a.x, b.x),
        });
        byTarget.set(line.edge.to, list);
      }
    }
    // The ledger's three lines around billing and notify into shared turn over it.
    expect(byTarget.get("c:packages/shared/")?.length).toBeGreaterThanOrEqual(3);
    for (const turns of byTarget.values()) {
      for (const [i, r] of turns.entries()) {
        for (const s of turns.slice(i + 1)) {
          if (s.edge === r.edge || s.x1 >= r.x2 || s.x2 <= r.x1) continue;
          expect(Math.abs(s.y - r.y), `${r.edge} and ${s.edge}`).toBeGreaterThanOrEqual(8);
        }
      }
    }
  });
});

/** The ledger at the cluster level with the smaller folders open, as an agent's work opens them. */
function ledgerSmallerOpen(names: { name: string; face: string; modules: number }): FlowGraph {
  const graph = ledgerSuiteGraph();
  graph.nodes = graph.nodes.map((n) =>
    n.id === "c:~smaller/"
      ? { ...n, open: true, name: names.name, face: names.face, modules: names.modules }
      : n,
  );
  graph.nodes.push(
    makeNode({
      id: "m:scripts/tools/",
      level: "module",
      path: "scripts/tools",
      name: "tools",
      parent: "c:~smaller/",
      files: 1,
    }),
  );
  graph.layers = { ...graph.layers, "m:scripts/tools/": 0 };
  return graph;
}

/** The name a group's label shows (its path, or the name of the smaller folders). */
function groupName(container: HTMLElement): string {
  return container.querySelector(".lm-group-label span:not(.codicon):not(.lm-muted)")!.textContent!;
}

describe("N4-P2-26, K4-4 and N3-P2-40: the cluster level names the project and its folders", () => {
  it("shows the workspace alone in the breadcrumb while a cluster is open in the canvas", () => {
    renderTab("en", ledgerSmallerOpen({ name: "1 smaller folder", face: "scripts", modules: 1 }));
    const nav = screen.getByRole("navigation", { name: "Opened path" });
    expect(nav.querySelector(".lm-crumb-current")?.textContent).toBe("expense-cli");
    expect(nav.textContent).toBe("expense-cli");
    expect(nav.textContent).not.toMatch(/smaller folder/);
  });

  it("names the group of the one smaller folder by its folder, in English and Korean", () => {
    const graph = () =>
      ledgerSmallerOpen({ name: "1 smaller folder", face: "scripts", modules: 1 });
    const { container, unmount } = renderTab("en", graph());
    expect(groupName(container)).toBe("scripts");
    expect(container.querySelector(".lm-group-label .lm-muted")!.textContent).toBe(
      "· 1 module · 1 file",
    );
    unmount();
    const ko = renderTab("ko", graph());
    expect(groupName(ko.container)).toBe("scripts");
    expect(ko.container.querySelector(".lm-group-label")!.textContent).not.toMatch(/smaller/);
  });

  it("names a group of several smaller folders in the person's language (작은 폴더 3개)", () => {
    const graph = ledgerSmallerOpen({
      name: "3 smaller folders",
      face: "scripts, docs, tools",
      modules: 3,
    });
    const { container } = renderTab("ko", graph);
    expect(groupName(container)).toBe("작은 폴더 3개");
    expect(container.querySelector(".lm-group-label")!.textContent).not.toMatch(/smaller/);
  });
});

describe("N4-P2-28: a file box does not name itself again in its live lines", () => {
  const overlays = (): MapOverlays => ({
    ...emptyOverlays(),
    editing: [
      {
        node: "f:bin/cli.ts",
        tool: "claude-code",
        at: NOW - 2_000,
        lines: [28, 30],
        path: "bin/cli.ts",
      },
    ],
    reading: [
      { node: "m:src/budget/", tool: "claude-code", at: NOW - 3_000, path: "src/budget/limits.ts" },
    ],
  });

  it("writes `Claude Code editing lines 28–30` on the file it edits", () => {
    const { container } = renderTab("en", expenseModulesGraph(), overlays());
    const box = container.querySelector<HTMLElement>('button[data-node="f:bin/cli.ts"]')!;
    const live = [...box.querySelectorAll(".lm-node-live")].map((el) => el.textContent);
    expect(live).toEqual(["Claude Code editing lines 28–30"]);
    // A module still says which of its files: the box is not the file.
    const budget = container.querySelector<HTMLElement>('button[data-node="m:src/budget/"]')!;
    expect(within(budget).getByText(/limits\.ts/)).toBeTruthy();
  });

  it("names one line as one, on the file and on its module", () => {
    const state = overlays();
    state.editing = [
      { ...state.editing[0]!, lines: [28, 28] },
      { ...state.editing[0]!, node: "m:src/io/", path: "src/io/csv.ts", lines: [7, 7] },
    ];
    const live = (container: HTMLElement) =>
      ["f:bin/cli.ts", "m:src/io/"].map(
        (id) => container.querySelector(`button[data-node="${id}"] .lm-node-live`)!.textContent,
      );
    const en = renderTab("en", expenseModulesGraph(), state);
    expect(live(en.container)).toEqual([
      "Claude Code editing line 28",
      "Claude Code editing line 7 of csv.ts",
    ]);
    en.unmount();
    const ko = renderTab("ko", expenseModulesGraph(), state);
    expect(live(ko.container)).toEqual([
      "Claude Code · 28번\u00a0줄 수정\u00a0중",
      "Claude Code · csv.ts 7번\u00a0줄 수정\u00a0중",
    ]);
  });

  it("writes when an agent read a file, and the same in Korean, without the file's name", () => {
    const graph = expenseModulesGraph();
    const state = overlays();
    state.editing = [];
    state.reading = [
      { node: "f:bin/cli.ts", tool: "claude-code", at: NOW - 3_000, path: "bin/cli.ts" },
    ];
    const { container, unmount } = renderTab("en", graph, state);
    const text = () =>
      container.querySelector('button[data-node="f:bin/cli.ts"] .lm-node-live')!.textContent!;
    expect(text()).toMatch(/^Read at \d/);
    expect(text()).not.toContain("cli.ts");
    unmount();
    const ko = renderTab("ko", graph, state);
    const koText = ko.container.querySelector(
      'button[data-node="f:bin/cli.ts"] .lm-node-live',
    )!.textContent!;
    expect(koText).toMatch(/에 읽음$/);
    expect(koText).not.toContain("cli.ts");
  });

  it("writes `Claude Code · 28–30번 줄 수정 중` in Korean", () => {
    const { container } = renderTab("ko", expenseModulesGraph(), overlays());
    const live = container.querySelector('button[data-node="f:bin/cli.ts"] .lm-node-live')!;
    expect(live.textContent).toBe("Claude Code · 28–30번\u00a0줄 수정\u00a0중");
  });
});

describe("N4-P2-30: while the host reads the project the page shows one progress", () => {
  const reading = (nodes: boolean): FlowGraph => ({
    ...expenseModulesGraph(),
    ...(nodes ? {} : { nodes: [], edges: [], layers: {} }),
    indexing: { done: 180, total: 443 },
  });

  it("shows the bar in the middle alone: no spinner beside it and nothing in the toolbar", () => {
    const { container } = renderTab("en", reading(false));
    const status = container.querySelector(".lm-indexing")!;
    expect(within(status as HTMLElement).getByRole("progressbar")).toBeTruthy();
    expect(status.querySelector(".codicon-loading")).toBeNull();
    expect(container.querySelector(".lm-info-btn")).toBeNull();
    expect(container.querySelectorAll(".codicon-loading")).toHaveLength(0);
  });

  it("says in the toolbar how far a new reading of a drawn map is, without a trailing ellipsis", () => {
    const { container } = renderTab("en", reading(true));
    const info = container.querySelector(".lm-info-btn")!;
    expect(info.textContent).toBe("Indexing files: 180 of 443");
  });

  it("says it before the host has counted the files too, in both languages, without an ellipsis", () => {
    const graph = { ...expenseModulesGraph(), indexing: { done: 0, total: 0 } };
    const { container, unmount } = renderTab("en", graph);
    expect(container.querySelector(".lm-info-btn")!.textContent).toBe("Indexing workspace files");
    unmount();
    const ko = renderTab("ko", graph);
    expect(ko.container.querySelector(".lm-info-btn")!.textContent).toBe("작업 영역 파일 색인 중");
  });
});

describe("N4-P2-24: the tests lane of the mini map is drawn solid in every theme", () => {
  it("gives the lane's boxes no dashed border, which the legend gives Reading", () => {
    const css = readFileSync("extension/webview/map/map.css", "utf8");
    const rules = [...css.matchAll(/([^{}]*\.lm-mnode-lane[^{}]*)\{([^}]*)\}/g)];
    for (const [, , body] of rules) expect(body).not.toMatch(/dashed/);
  });
});
