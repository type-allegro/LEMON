// @vitest-environment jsdom
// The Project Map tab fills its width and its boxes read apart (docs/extension.md sections 12.2,
// 12.6 and 12.7; G8-DESIGN-1 P2-8): the layers spread over the canvas, two `Other files` nodes
// name their folders, an agent's line on a node is not cut, and episode links stay whole.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { computeFullLayout, type PlacedNode } from "./layout";
import { layoutWidth, MapTabPage } from "./MapTabPage";
import { nodeName } from "./names";
import {
  expenseModulesGraph,
  ledgerSuiteGraph,
  loadMapCatalog,
  makeApi,
  makeBus,
  makeNode,
  makeTabState,
} from "./testFixtures";

afterEach(cleanup);

function overlaps(a: PlacedNode, b: PlacedNode): boolean {
  return !(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y);
}

describe("P2-8: the layers spread over the width of the canvas", () => {
  it("spans the canvas, with the tests lane at its right edge, instead of leaving its right third empty", () => {
    const graph = expenseModulesGraph();
    const natural = computeFullLayout(graph);
    const width = 1240;
    expect(natural.width).toBeLessThan(width * 0.7);
    const lay = computeFullLayout(graph, { width });
    expect(lay.width).toBe(width);
    const lane = lay.nodes.filter((n) => n.node.level === "tests" || n.node.level === "other");
    const main = lay.nodes.filter((n) => !lane.includes(n));
    for (const n of lane) expect(n.x + n.w, n.node.id).toBe(width - 36);
    const left = Math.min(...main.map((n) => n.x));
    const right = Math.max(...main.map((n) => n.x + n.w));
    expect(right - left).toBeGreaterThan((width - 36 * 2 - 44 - 184) * 0.6);
    // Every box stays clear of the others and of the lane, and the flow order holds.
    for (let i = 0; i < lay.nodes.length; i++)
      for (let j = i + 1; j < lay.nodes.length; j++)
        expect(overlaps(lay.nodes[i]!, lay.nodes[j]!), `${i} ${j}`).toBe(false);
    for (const n of main) expect(n.x + n.w).toBeLessThan(Math.min(...lane.map((l) => l.x)));
    const at = (id: string) => lay.nodes.find((n) => n.node.id === id)!;
    expect(at("f:bin/cli.ts").y).toBeLessThan(at("m:src/commands/").y);
    expect(at("m:src/budget/").x + at("m:src/budget/").w).toBeLessThan(at("m:src/report/").x);
    expect(computeFullLayout(graph, { width })).toEqual(lay);
  });

  it("spaces a layer's boxes evenly and keeps a single box centered under the one above", () => {
    const lay = computeFullLayout(expenseModulesGraph(), { width: 1240 });
    const at = (id: string) => lay.nodes.find((n) => n.node.id === id)!;
    const center = (n: PlacedNode) => n.x + n.w / 2;
    const budget = at("m:src/budget/");
    const report = at("m:src/report/");
    const mainLeft = 36;
    const mainRight = 1240 - 36 - 44 - 184;
    const leftGap = budget.x - mainLeft;
    const midGap = report.x - (budget.x + budget.w);
    const rightGap = mainRight - (report.x + report.w);
    expect(Math.abs(leftGap - midGap)).toBeLessThanOrEqual(1);
    expect(Math.abs(rightGap - midGap)).toBeLessThanOrEqual(1);
    expect(Math.abs(center(at("m:src/core/")) - center(at("m:src/commands/")))).toBeLessThan(1);
  });

  it("wraps a graph wider than the canvas onto more rows, each within the canvas at 92% (G8-DESIGN-5 N5-P1-3)", () => {
    const graph = expenseModulesGraph();
    // Without a canvas, the widest layer sets the width: budget and report side by side.
    const free = computeFullLayout(graph);
    const at = (l: typeof free, id: string) => l.nodes.find((n) => n.node.id === id)!;
    expect(at(free, "m:src/budget/").y).toBe(at(free, "m:src/report/").y);
    // On a canvas of 500 px, two boxes of a layer do not fit side by side at 92%: one a row.
    const narrow = computeFullLayout(graph, { width: 500 });
    expect(at(narrow, "m:src/budget/").y).not.toBe(at(narrow, "m:src/report/").y);
    const main = narrow.nodes.filter((n) => n.node.level !== "tests" && n.node.level !== "other");
    for (const a of main)
      for (const b of main)
        if (a !== b) expect(a.y === b.y, `${a.node.id} beside ${b.node.id}`).toBe(false);
    // The rows keep the layers' order down the map.
    expect(at(narrow, "m:src/commands/").y).toBeLessThan(at(narrow, "m:src/budget/").y);
    expect(at(narrow, "m:src/report/").y).toBeLessThan(at(narrow, "m:src/core/").y);
  });

  it("orders a layer by where the boxes that use it stand (section 12.6 barycenter)", () => {
    const edge = (from: string, to: string) => ({
      from,
      to,
      kinds: ["import" as const],
      count: 1,
      typeOnly: false,
      cfg: false,
    });
    const graph = {
      ...expenseModulesGraph(),
      nodes: ["a", "b", "y", "z"].map((n) =>
        makeNode({ id: `m:${n}/`, level: "module", path: n, name: n }),
      ),
      // a stands left of b; z (used by a) goes left of y (used by b), although y sorts first.
      edges: [edge("m:a/", "m:z/"), edge("m:b/", "m:y/")],
      entries: [],
      layers: { "m:a/": 0, "m:b/": 0, "m:y/": 1, "m:z/": 1 },
    };
    const lay = computeFullLayout(graph, { width: 900 });
    const at = (id: string) => lay.nodes.find((n) => n.node.id === id)!;
    expect(at("m:a/").x).toBeLessThan(at("m:b/").x);
    expect(at("m:z/").x).toBeLessThan(at("m:y/").x);
  });

  it("spreads over the canvas as wide as it is, and keeps the width while the person holds the view", () => {
    const start = { key: "", main: 0, width: 0 };
    const at = { key: "local|ws|module", main: 1540 };
    // No panel: the whole main area. A panel open while the view follows the agent: beside it.
    const whole = layoutWidth(start, { ...at, canvas: 1540, manual: false });
    expect(whole.width).toBe(1540);
    expect(layoutWidth(whole, { ...at, canvas: 1180, manual: false }).width).toBe(1180);
    // The person chose a box: the panel takes its width from the canvas, not from the layout.
    expect(layoutWidth(whole, { ...at, canvas: 1180, manual: true }).width).toBe(1540);
  });
});

describe("P2-8: two Other files nodes do not read alike", () => {
  it("names the workspace root's Other files plainly and any other by its folder", () => {
    loadMapCatalog("en");
    const graph = ledgerSuiteGraph();
    const others = graph.nodes.filter((n) => n.level === "other");
    expect(others.map(nodeName)).toEqual(["Other files", "Other files in .claude"]);
    render(
      <MapTabPage
        language="en"
        state={makeTabState({ graph, selected: null, node: null })}
        api={makeApi()}
        subscribe={makeBus().subscribe}
      />,
    );
    // Two boxes of other files: each is titled by what tells it apart, its folder and the
    // workspace root's `Top level`, not `Other files` twice (G8-DESIGN-4 N4-P2-27), so the folder
    // needs no line of its own. Its accessible name and tooltip say it whole.
    const titles = [...document.querySelectorAll('button[data-node^="o:"] .lm-node-title')].map(
      (el) => el.textContent,
    );
    expect(titles).toEqual([".claude", "Top level"]);
    expect(document.querySelectorAll('button[data-node^="o:"] .lm-node-folder')).toHaveLength(0);
    const claude = screen.getByRole("button", { name: /^Other files in \.claude, Other files/ });
    expect(claude.getAttribute("title")).toBe("Other files in .claude");
    expect(screen.getByRole("button", { name: /^Other files, Other files/ })).toBeTruthy();
  });

  it("titles the one box of other files `Other files`, its folder on a line of its own", () => {
    // As the mockup draws it; the title cannot cut the folder (G8-DESIGN-2 N-P1-4:
    // `Other files in .c···`).
    loadMapCatalog("en");
    const graph = ledgerSuiteGraph();
    graph.nodes = graph.nodes.filter((n) => n.id !== "o:/");
    render(
      <MapTabPage
        language="en"
        state={makeTabState({ graph, selected: null, node: null })}
        api={makeApi()}
        subscribe={makeBus().subscribe}
      />,
    );
    const box = document.querySelector<HTMLElement>('button[data-node="o:.claude/"]')!;
    expect(box.querySelector(".lm-node-title")!.textContent).toBe("Other files");
    expect(box.querySelector(".lm-node-folder")!.textContent).toBe(".claude");
  });

  it("titles several boxes of other files by their folders in Korean, the root's 최상위", () => {
    loadMapCatalog("ko");
    render(
      <MapTabPage
        language="ko"
        state={makeTabState({ graph: ledgerSuiteGraph(), selected: null, node: null })}
        api={makeApi()}
        subscribe={makeBus().subscribe}
      />,
    );
    const titles = [...document.querySelectorAll('button[data-node^="o:"] .lm-node-title')].map(
      (el) => el.textContent,
    );
    expect(titles).toEqual([".claude", "최상위"]);
  });

  it("names them in Korean too, and the side panel titles the node by that name", () => {
    loadMapCatalog("ko");
    const graph = ledgerSuiteGraph();
    const node = graph.nodes.find((n) => n.id === "o:.claude/")!;
    expect(nodeName(node)).toBe(".claude 폴더의 기타 파일");
    render(
      <MapTabPage
        language="ko"
        state={makeTabState({
          graph,
          selected: node.id,
          node: {
            node,
            imports: [],
            importers: [],
            files: [],
            overlays: [],
            changes: [],
            impact: null,
            why: { episodes: [], steps: [], decisions: [] },
          },
        })}
        api={makeApi()}
        subscribe={makeBus().subscribe}
      />,
    );
    expect(screen.getByRole("complementary").querySelector("h1")?.textContent).toBe(
      ".claude 폴더의 기타 파일",
    );
  });
});

describe("P2-8: text that must not be cut (map.css)", () => {
  const css = readFileSync(join(process.cwd(), "extension/webview/map/map.css"), "utf8");
  const rule = (selector: string) => {
    const at = css.indexOf(`\n${selector} {`);
    expect(at, selector).toBeGreaterThanOrEqual(0);
    return css.slice(at, css.indexOf("}", at));
  };

  it("lets what an agent does at a node take two lines instead of cutting its time", () => {
    const live = rule(".lm-node-live > span:last-child");
    expect(live).toContain("-webkit-line-clamp: 2");
    expect(live).not.toContain("nowrap");
    expect(live).not.toContain("ellipsis");
  });

  it("keeps each Open episode link on one line and wraps the links as a group", () => {
    expect(rule(".lm-p-right")).toContain("flex-wrap: wrap");
    expect(rule(".lm-p-right > .lm-link")).toContain("white-space: nowrap");
  });
});
