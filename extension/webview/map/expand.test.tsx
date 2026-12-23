// @vitest-environment jsdom
// P3 (docs/extension.md section 12.10): expand and collapse via keyboard and click,
// visible nodes and aggregated edges, and the 300-node refusal.
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { MapTabPage, MAX_VISIBLE_NODES } from "./MapTabPage";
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

afterEach(cleanup);

describe("P3: Project Map expand, collapse and 300-node refusal", () => {
  it("opens a module on double-click and ArrowRight, and collapses its parent group on ArrowLeft and label click", () => {
    loadMapCatalog("en");
    const api = makeApi();
    const state = makeTabState();
    const { container } = render(
      <MapTabPage language="en" state={state} api={api} subscribe={makeBus().subscribe} />,
    );

    const commands = container.querySelector<HTMLButtonElement>(
      'button[data-node="m:src/commands/"]',
    )!;
    fireEvent.doubleClick(commands);
    expect(api.posted).toContainEqual({
      type: "mapOpen",
      host: "local",
      workspace: "ws-expense",
      node: "m:src/commands/",
    });

    api.posted.length = 0;
    fireEvent.keyDown(commands, { key: "ArrowRight" });
    expect(api.posted).toContainEqual({
      type: "mapOpen",
      host: "local",
      workspace: "ws-expense",
      node: "m:src/commands/",
    });

    // ArrowLeft on a child of open folder d:src/ closes d:src/.
    api.posted.length = 0;
    fireEvent.keyDown(commands, { key: "ArrowLeft" });
    expect(api.posted).toContainEqual({
      type: "mapClose",
      host: "local",
      workspace: "ws-expense",
      node: "d:src/",
    });

    // Clicking the group label also collapses d:src/.
    api.posted.length = 0;
    const groupLabel = container.querySelector<HTMLButtonElement>(
      '[data-group="d:src/"] .lm-group-label',
    )!;
    fireEvent.click(groupLabel);
    expect(api.posted).toContainEqual({
      type: "mapClose",
      host: "local",
      workspace: "ws-expense",
      node: "d:src/",
    });
  });

  it("refuses opening a container that would push visible boxes above 300", () => {
    loadMapCatalog("en");
    const api = makeApi();
    const huge = makeNode({
      id: "m:huge/",
      level: "module",
      path: "huge",
      name: "huge",
      files: MAX_VISIBLE_NODES + 20,
      openable: true,
    });
    const graph = {
      ...expenseModulesGraph(),
      nodes: [huge],
      edges: [],
      layers: { "m:huge/": 0 },
    };
    const { container } = render(
      <MapTabPage
        language="en"
        state={makeTabState({ graph, selected: null, node: null })}
        api={api}
        subscribe={makeBus().subscribe}
      />,
    );

    const btn = container.querySelector<HTMLButtonElement>('button[data-node="m:huge/"]')!;
    fireEvent.keyDown(btn, { key: "ArrowRight" });
    expect(api.posted.filter((m) => m.type === "mapOpen")).toHaveLength(0);
    // Its files alone are more than a map shows, at every level.
    expect(screen.getByRole("alert").textContent).toBe(
      "The map shows at most 300 boxes, and this folder does not fit. Find a file by its name to see it at the side.",
    );
  });

  it("names the level that has room when no other folder is open, and it works there", () => {
    loadMapCatalog("en");
    const api = makeApi();
    const box = (id: string, over: object) =>
      makeNode({ id, level: "module", path: id.slice(2, -1), name: id, openable: true, ...over });
    const cluster = box("c:apps/", { level: "cluster", files: 400, modules: 250 });
    const lib = box("m:lib/", { files: 120, parent: "c:apps/" });
    const of = (level: "module" | "cluster", nodes: ReturnType<typeof makeNode>[]) =>
      makeTabState({
        graph: {
          ...clusteredGraph(false),
          level,
          nodes,
          edges: [],
          layers: Object.fromEntries(nodes.map((n) => [n.id, 0])),
        },
        selected: null,
        node: null,
      });
    const modules = Array.from({ length: 250 }, (_, i) =>
      box(`m:apps/${i}/`, { files: 1, parent: "c:apps/" }),
    );
    const page = (state: ReturnType<typeof of>) => (
      <MapTabPage language="en" state={state} api={api} subscribe={makeBus().subscribe} />
    );
    const { container, rerender } = render(page(of("module", [lib, ...modules])));
    const open = (id: string) =>
      fireEvent.keyDown(container.querySelector(`button[data-node="${id}"]`)!, {
        key: "ArrowRight",
      });
    open("m:lib/");
    expect(api.posted.filter((m) => m.type === "mapOpen")).toHaveLength(0);
    expect(screen.getByRole("alert").textContent).toBe(
      "The map shows at most 300 boxes, and this folder would make it more. Choose Clusters, then open it there.",
    );
    fireEvent.click(screen.getByRole("radio", { name: "Clusters" }));
    expect(api.posted.at(-1)).toMatchObject({ type: "mapLevel", level: "cluster" });
    rerender(page(of("cluster", [cluster, box("m:lib/", { files: 120 })])));
    expect(screen.queryByRole("alert")).toBeNull();
    open("m:lib/");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(api.posted.at(-1)).toMatchObject({ type: "mapOpen", node: "m:lib/" });
  });

  it("names Find on Clusters, and the file it finds is at the side", () => {
    loadMapCatalog("ko");
    const api = makeApi();
    const huge = makeNode({
      id: "c:huge/",
      level: "cluster",
      path: "huge",
      name: "huge",
      files: 4000,
      modules: 340,
      openable: true,
    });
    const state = makeTabState({
      graph: { ...clusteredGraph(false), nodes: [huge], edges: [], layers: { "c:huge/": 0 } },
      selected: null,
      node: null,
    });
    const page = (shown: typeof state) => (
      <MapTabPage language="ko" state={shown} api={api} subscribe={makeBus().subscribe} />
    );
    const { container, rerender } = render(page(state));
    fireEvent.keyDown(container.querySelector('button[data-node="c:huge/"]')!, {
      key: "ArrowRight",
    });
    expect(screen.getByRole("alert").textContent).toBe(
      "맵에는 최대 300개의 상자만 표시되므로 이 폴더는 열 수 없습니다. 파일을 이름으로 찾으면 옆 패널에서 볼 수 있습니다.",
    );
    const file = makeNode({
      id: "f:huge/x/tax.ts",
      level: "file",
      path: "huge/x/tax.ts",
      name: "tax.ts",
    });
    const search = screen.getByRole("searchbox", { name: "파일 또는 심볼 찾기" });
    fireEvent.focus(search);
    fireEvent.change(search, { target: { value: "tax" } });
    const match = { node: file.id, path: file.path, symbol: null, line: 1 };
    rerender(page({ ...state, find: { query: "tax", matches: [match] } }));
    fireEvent.click(within(screen.getByRole("listbox")).getByRole("option"));
    expect(api.posted.at(-1)).toMatchObject({ type: "mapSelect", node: file.id });
    // The extension's answer: the folder stays closed, the panel shows the file.
    const found = {
      ...state,
      selected: file.id,
      node: { ...budgetNodeResult(), node: file },
      notice: { code: "map.limit.found", args: { limit: 300 }, text: "" },
    };
    rerender(page(found));
    expect(screen.getByRole("alert").textContent).toContain("파일은 옆 패널에서 볼 수 있습니다.");
    expect(container.querySelector(".lm-panel")?.textContent).toContain("huge/x/tax.ts");
  });

  it("renders a host-supplied 300-node refusal notice", () => {
    loadMapCatalog("en");
    render(
      <MapTabPage
        language="en"
        state={makeTabState({
          notice: {
            code: "map.limit.300",
            args: { limit: 300 },
            text: "Close another folder first: the map shows at most 300 boxes.",
          },
        })}
        api={makeApi()}
        subscribe={makeBus().subscribe}
      />,
    );
    expect(screen.getByRole("alert").textContent).toContain("at most 300 boxes");
  });
});
