// @vitest-environment jsdom
// The info line of the Project Map toolbar writes each count in its own plural form
// (docs/extension.md sections 4.8 and 6.13): one file and one cluster read in the singular.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { MapTabPage } from "./MapTabPage";
import {
  clusteredGraph,
  loadMapCatalog,
  makeApi,
  makeBus,
  makeNode,
  makeTabState,
} from "./testFixtures";

afterEach(cleanup);

const infoLine = (language: "en" | "ko" = "en") =>
  screen.getByRole("button", {
    name: language === "ko" ? "코드 흐름 색인 새로 고침" : "Refresh code-flow index",
  }).textContent ?? "";

function clusters(files: number[]) {
  const graph = clusteredGraph(false);
  const list = files.map((count, index) => ({
    node: `c:dir${index}/`,
    files: count,
    modules: 1,
    opened: null,
  }));
  return {
    ...graph,
    nodes: list.map((c, index) =>
      makeNode({
        id: c.node,
        level: "cluster",
        path: `dir${index}`,
        name: `dir${index}`,
        files: c.files,
        modules: 1,
        openable: true,
        open: false,
      }),
    ),
    edges: [],
    entries: [],
    layers: Object.fromEntries(list.map((c) => [c.node, 0])),
    clusters: list,
    excluded: { patterns: [], files: 0 },
  };
}

function mount(files: number[], language: "en" | "ko") {
  loadMapCatalog(language);
  render(
    <MapTabPage
      language={language}
      state={makeTabState({ graph: clusters(files), selected: null, node: null })}
      api={makeApi()}
      subscribe={makeBus().subscribe}
    />,
  );
}

it("the clustered info line says 1 file and 1 cluster in the singular, and n of each otherwise", () => {
  mount([1], "en");
  expect(infoLine()).toMatch(/^1 file · 1 cluster · updated /);
  expect(infoLine()).not.toMatch(/1 (files|clusters)/);
  cleanup();
  mount([3, 5], "en");
  expect(infoLine()).toMatch(/^8 files · 2 clusters · updated /);
});

it("the clustered info line in Korean counts files and clusters with their own words", () => {
  mount([1], "ko");
  expect(infoLine("ko")).toMatch(/^파일 1개 · 클러스터 1개 · /);
  cleanup();
  mount([3, 5], "ko");
  expect(infoLine("ko")).toMatch(/^파일 8개 · 클러스터 2개 · /);
});
