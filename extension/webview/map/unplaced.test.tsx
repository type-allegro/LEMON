// @vitest-environment jsdom
// F40 (docs/extension.md section 12.4): the files a `package.json` names whose source LEMON did not
// find. The map drew another file in their place, by its name, as if the package had named it.
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { FlowGraph, FlowNode, UnplacedEntry } from "../../src/shared/flow";
import type { MapTabState } from "../../src/shared/messages";
import { MapTabPage } from "./MapTabPage";
import {
  budgetNodeResult,
  clusteredGraph,
  expenseModulesGraph,
  loadMapCatalog,
  makeApi,
  makeBus,
  makeNode,
  makeTabState,
} from "./testFixtures";

afterEach(() => {
  cleanup();
  loadMapCatalog("en");
});

const show = (state: Partial<MapTabState>, language: "en" | "ko" = "en") => {
  loadMapCatalog(language);
  return render(
    <MapTabPage
      language={language}
      state={makeTabState({ selected: null, node: null, ...state })}
      api={makeApi()}
      subscribe={makeBus().subscribe}
    />,
  );
};
const lines = () => [...document.querySelectorAll(".lm-notices > *")].map((n) => n.textContent);
const line = () => document.querySelector<HTMLElement>(".lm-unplaced");

const lost: UnplacedEntry = { manifest: "package.json", file: "dist/x.js" };
const others: UnplacedEntry[] = [
  { manifest: "packages/api/package.json", file: "dist/server.js" },
  { manifest: "package.json", file: "bin/tool", exists: true },
];
const withLost = (graph: FlowGraph, unplacedEntries: UnplacedEntry[]): FlowGraph => ({
  ...graph,
  unplacedEntries,
});

describe("F40: a name without a source", () => {
  it("is said above `Not drawn:`, in both languages", () => {
    show({ graph: withLost(clusteredGraph(false), [lost]) });
    expect(lines()[0]).toBe("package.json names dist/x.js; its source was not found.");
    expect(lines()[1]).toContain("Not drawn:");
    expect(line()!.title).toContain("rather than guess one");
    cleanup();
    show({ graph: withLost(clusteredGraph(false), [lost]) }, "ko");
    expect(lines()[0]).toBe("package.json에 적힌 dist/x.js의 소스를 찾지 못했습니다.");
    expect(lines()[1]).toContain("표시 제외:");
  });

  it("stands between the number of source files and `Not drawn:`", () => {
    show({ graph: { ...withLost(clusteredGraph(false), [lost]), totalSources: 61_204 } });
    expect(lines()).toHaveLength(3);
    expect(lines()[0]).toContain("61,204 source files");
    expect(lines()[1]).toContain("dist/x.js");
  });

  it("gives the number of the others, and all of them in the tooltip", () => {
    show({ graph: withLost(expenseModulesGraph(), [lost, ...others]) });
    expect(line()!.textContent).toBe(
      "package.json names dist/x.js; its source was not found. And 2 more.",
    );
    expect(line()!.title.split("\n").slice(0, 3)).toEqual([
      "package.json names dist/x.js; its source was not found.",
      "packages/api/package.json names dist/server.js; its source was not found.",
      "package.json names bin/tool, which is in no language the map draws.",
    ]);
    cleanup();
    show({ graph: withLost(expenseModulesGraph(), [others[1]!, lost]) }, "ko");
    expect(line()!.textContent).toBe(
      "package.json에 적힌 bin/tool: 맵이 그리는 언어의 파일이 아닙니다. 그 밖에 1개 더 있습니다.",
    );
  });

  it("is absent when every name has its source, and from an older host", () => {
    for (const graph of [clusteredGraph(false), withLost(clusteredGraph(false), [])]) {
      show({ graph });
      expect(line()).toBeNull();
      expect(lines()).toHaveLength(1);
      cleanup();
    }
  });

  it("is in the side panel of the box that holds the package.json, and of no other", () => {
    const panel = (node: FlowNode, files: string[]) => {
      show({
        graph: withLost(expenseModulesGraph(), [lost, ...others]),
        selected: node.id,
        node: { ...budgetNodeResult(), node, files },
      });
      const said = [...document.querySelectorAll(".lm-panel .lm-warn")].map((p) => p.textContent);
      cleanup();
      return said;
    };
    const root = makeNode({ id: "o:/", level: "other", name: "Other files", path: "" });
    expect(panel(root, ["README.md", "package.json"])).toEqual([
      "package.json names dist/x.js; its source was not found.",
      "package.json names bin/tool, which is in no language the map draws.",
    ]);
    const api = makeNode({
      id: "d:packages/api/",
      level: "folder",
      name: "api",
      path: "packages/api",
    });
    expect(panel(api, ["packages/api/src/a.ts"])).toEqual([
      "packages/api/package.json names dist/server.js; its source was not found.",
    ]);
    const budget = makeNode({
      id: "m:src/budget/",
      level: "module",
      name: "budget",
      path: "src/budget",
    });
    expect(panel(budget, ["src/budget/index.ts"])).toEqual([]);
  });

  it("lists three in the panel and gives the number of the rest", () => {
    const five = ["a", "b", "c", "d", "e"].map((name) => ({
      manifest: "package.json",
      file: `dist/${name}.js`,
    }));
    const node = makeNode({ id: "o:/", level: "other", name: "Other files", path: "" });
    show({
      graph: withLost(expenseModulesGraph(), five),
      selected: node.id,
      node: { ...budgetNodeResult(), node, files: ["package.json"] },
    });
    const said = [...document.querySelectorAll(".lm-panel .lm-warn")].map((p) => p.textContent);
    expect(said).toHaveLength(3);
    expect(said[2]).toBe("package.json names dist/c.js; its source was not found. And 2 more.");
  });

  it("the line over what no entry point reaches speaks of those LEMON found", () => {
    const graph = expenseModulesGraph();
    const apart: FlowGraph = {
      ...graph,
      nodes: [
        ...graph.nodes,
        makeNode({ id: "m:apart/", level: "module", name: "apart", path: "apart", files: 2 }),
      ],
      layers: { ...graph.layers, "m:apart/": 9 },
    };
    const bar = () => document.querySelector(".lm-unreached-bar")?.textContent;
    show({ graph: apart });
    expect(bar()).toBe("Not reached from an entry point");
    cleanup();
    show({ graph: withLost(apart, [lost]) });
    expect(bar()).toBe("Not reached from an entry point LEMON found");
    cleanup();
    show({ graph: withLost(apart, [lost]) }, "ko");
    expect(bar()).toBe("LEMON이 찾은 진입점에서 도달하지 않음");
  });
});
