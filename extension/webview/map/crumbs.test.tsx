// @vitest-environment jsdom
// The breadcrumb of the Project Map shows the opened path with each place once (docs/extension.md
// section 12.8, `expense-cli › src`): at the Files level of a workspace whose folders are one
// module each, the folder list is not repeated as a module list.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { FlowGraph } from "../../src/shared/flow";
import { MapTabPage } from "./MapTabPage";
import {
  expenseModulesGraph,
  loadMapCatalog,
  makeApi,
  makeBus,
  makeNode,
  makeTabState,
} from "./testFixtures";

afterEach(cleanup);

/** Folders cli and core, each one module at the folder's own path, all open (the Files level). */
function oneModuleFolders(): FlowGraph {
  const folder = (name: string) =>
    makeNode({ id: `d:${name}/`, level: "folder", name, openable: true, open: true });
  const module = (name: string) =>
    makeNode({
      id: `m:${name}/`,
      level: "module",
      name,
      parent: `d:${name}/`,
      openable: true,
      open: true,
    });
  const file = (name: string, path: string) =>
    makeNode({ id: `f:${path}`, level: "file", name, path, parent: `m:${path.split("/")[0]}/` });
  return {
    ...expenseModulesGraph(),
    level: "file",
    nodes: [
      folder("cli"),
      module("cli"),
      file("main.js", "cli/main.js"),
      folder("core"),
      module("core"),
      file("expense.js", "core/expense.js"),
    ],
    edges: [],
    clusters: [],
  };
}

function crumbs(graph: FlowGraph): string[] {
  loadMapCatalog("en");
  render(
    <MapTabPage
      language="en"
      state={makeTabState({ graph, selected: null, node: null })}
      api={makeApi()}
      subscribe={makeBus().subscribe}
    />,
  );
  const nav = screen.getByRole("navigation", { name: "Opened path" });
  return [...nav.querySelectorAll(".lm-crumb-btn, span.lm-crumb-current")].map(
    (el) => el.textContent ?? "",
  );
}

describe("Project Map breadcrumb (section 12.8)", () => {
  it("ends at the place both open folders share, never listing them (G8-DESIGN-2 N-P2-15)", () => {
    // `shop-api › cli, core, report, storage` was a list of siblings, not a path.
    const shown = crumbs(oneModuleFolders());
    expect(shown).toEqual(["expense-cli"]);
    const nav = screen.getByRole("navigation", { name: "Opened path" });
    expect(nav.querySelector(".lm-crumb-current")?.textContent).toBe("expense-cli");
    expect(nav.textContent).not.toContain(",");
  });

  it("names one open folder once when its module is the folder itself", () => {
    const graph = oneModuleFolders();
    graph.nodes = graph.nodes.filter((n) => !n.path.startsWith("cli") && n.name !== "cli");
    expect(crumbs(graph)).toEqual(["expense-cli", "core"]);
  });

  it("keeps a module crumb for a module inside the open folder", () => {
    const graph = oneModuleFolders();
    graph.nodes = graph.nodes.filter((n) => !n.path.startsWith("cli") && n.name !== "cli");
    graph.nodes.push(
      makeNode({
        id: "m:core/report/",
        level: "module",
        name: "report",
        path: "core/report",
        parent: "d:core/",
        openable: true,
        open: true,
      }),
    );
    expect(crumbs(graph)).toEqual(["expense-cli", "core", "report"]);
  });
});
