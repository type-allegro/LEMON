// @vitest-environment jsdom
// One number of files for one index (docs/extension.md sections 12.6 and 12.8): the head of the map
// names the files of the whole index, whatever is drawn. The head added up the boxes on the screen
// and said 1,560, 1,337 and 1,218 files of one folder, by its level and its open clusters.
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { FlowGraph } from "../../src/shared/flow";
import type { MapTabState } from "../../src/shared/messages";
import { mapFileCount, mapSummary } from "../../src/shared/mapSummary";
import { windowFixture } from "../session/fixture";
import { mountSession } from "../session/testHarness";
import { MapTabPage } from "./MapTabPage";
import {
  budgetNodeResult,
  clusteredGraph,
  expenseModulesGraph,
  loadMapCatalog,
  makeApi,
  makeBus,
  makeTabState,
} from "./testFixtures";

afterEach(cleanup);

const show = (state: Partial<MapTabState>, language: "en" | "ko" = "en") => {
  loadMapCatalog(language);
  return render(
    <MapTabPage
      language={language}
      state={makeTabState(state)}
      api={makeApi()}
      subscribe={makeBus().subscribe}
    />,
  );
};
const head = () => document.querySelector(".lm-info-btn")!.textContent;

/** The same folder as the host answers for its levels: other boxes, the same index. */
const answers = (): [string, FlowGraph][] => {
  const total = { totalFiles: 1_560, totalModules: 128 };
  const closed = clusteredGraph(false);
  return [
    ["clusters closed", { ...closed, ...total }],
    ["a cluster open", { ...clusteredGraph(true), ...total }],
    ["modules", { ...expenseModulesGraph(), clusters: closed.clusters, ...total }],
    ["nothing drawn", { ...closed, nodes: [], edges: [], ...total }],
  ];
};

describe("the head of the map names the files of the index", () => {
  it.each(answers())("%s: 1,560 files", (_, graph) => {
    show({ graph, selected: null, node: null });
    expect(head()).toContain("1,560 files");
    cleanup();
    show({ graph, selected: null, node: null }, "ko");
    expect(head()).toContain("1,560");
  });

  it.each(answers())("%s: the panel and the session window name the same number", (_, graph) => {
    expect(mapSummary(graph).files).toBe(1_560);
    const node = graph.nodes.find((n) => n.level === "cluster");
    if (!node) return;
    show({ graph, selected: node.id, node: { ...budgetNodeResult(), node, changes: [] } });
    expect(document.querySelector(".lm-panel")!.textContent).toContain(
      "How 1,560 files stay readable",
    );
  });

  it.each(answers())("%s: the rail and the start page say 128 modules", (_, graph) => {
    for (const [view, where] of [
      ["live", ".session-context"],
      ["first", ".session-context"],
      ["first", ".session-start"],
    ] as const) {
      const state = windowFixture(view);
      state.start!.mapSummary = mapSummary(graph);
      state.miniMap = { ...windowFixture("live").miniMap!, graph };
      const page = mountSession(state);
      const said = page.container.querySelector(where)?.textContent ?? "";
      expect(said, `${view} ${where}`).toContain("128 modules");
      expect(said, `${view} ${where}`).toContain("1,560 files");
      page.unmount();
    }
  });

  it("adds up the boxes of a host that does not send the number", () => {
    const { totalFiles: _, totalModules: __, ...graph } = expenseModulesGraph();
    const sum = graph.nodes.filter((n) => !n.open).reduce((all, n) => all + n.files, 0);
    expect(mapFileCount(graph)).toBe(sum);
    expect(mapSummary(graph).modules).toBe(
      graph.nodes.filter((n) => n.level === "module" && !n.open).length,
    );
    show({ graph, selected: null, node: null });
    expect(head()).toContain(`${sum} files`);
  });
});
