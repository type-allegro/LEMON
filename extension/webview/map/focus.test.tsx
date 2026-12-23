// @vitest-environment jsdom
// P2-7 of G8-DESIGN-8 (docs/extension.md section 12.8): the focus stays on the map when the box
// that has it opens, closes or is replaced by a refresh of the index.
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FlowGraph, FlowNode } from "../../src/shared/flow";
import { heirOf } from "./focus";
import { MapTabPage } from "./MapTabPage";
import { loadMapCatalog, makeApi, makeBus, makeNode, makeTabState } from "./testFixtures";

beforeEach(() => loadMapCatalog("en"));
afterEach(cleanup);

const bin = (open: boolean) =>
  makeNode({ id: "m:bin/", level: "module", path: "bin", name: "bin", openable: true, open });
const cli = makeNode({
  id: "f:bin/cli.ts",
  level: "file",
  path: "bin/cli.ts",
  name: "cli.ts",
  parent: "m:bin/",
});
const core = makeNode({
  id: "m:src/core/",
  level: "module",
  path: "src/core",
  name: "core",
  files: 2,
  openable: true,
});
const file = (name: string) =>
  makeNode({
    id: `f:src/core/${name}`,
    level: "file",
    path: `src/core/${name}`,
    name,
    parent: "m:src/core/",
  });

const graphOf = (nodes: FlowNode[], layers: Record<string, number>, revision = 1): FlowGraph => ({
  ...makeTabState().graph!,
  revision,
  nodes,
  edges: [],
  layers,
});
const closed = graphOf([bin(false), core], { "m:bin/": 0, "m:src/core/": 1 });
const opened = graphOf([bin(true), cli, core], { "f:bin/cli.ts": 0, "m:src/core/": 1 });

function page(first: FlowGraph) {
  const api = makeApi();
  const { subscribe } = makeBus();
  const at = (graph: FlowGraph) => (
    <MapTabPage
      language="en"
      state={makeTabState({ graph, selected: null, node: null })}
      api={api}
      subscribe={subscribe}
    />
  );
  const { container, rerender } = render(at(first));
  const box = (id: string) =>
    container.querySelector<HTMLButtonElement>(`button[data-node="${id}"]`)!;
  return {
    api,
    box,
    container,
    show: (graph: FlowGraph) => rerender(at(graph)),
    focused: () => document.activeElement?.getAttribute("data-node") ?? null,
  };
}

describe("P2-7: the focus follows the box that opens, closes or is replaced", () => {
  it("goes to the first box in what `→` opened, so that `←` closes it, and back to the box", () => {
    const map = page(closed);
    map.box("m:bin/").focus();
    fireEvent.keyDown(map.box("m:bin/"), { key: "ArrowRight" });
    map.show(opened);
    expect(map.focused()).toBe("f:bin/cli.ts");

    map.api.posted.length = 0;
    fireEvent.keyDown(document.activeElement!, { key: "ArrowLeft" });
    expect(map.api.posted).toContainEqual({
      type: "mapClose",
      host: "local",
      workspace: "ws-expense",
      node: "m:bin/",
    });
    map.show(closed);
    expect(map.focused()).toBe("m:bin/");
  });

  it("goes to the box when its group's label closes it", () => {
    const parts = [file("cents.ts"), file("month.ts")];
    const map = page(
      graphOf([bin(false), { ...core, open: true }, ...parts], {
        "m:bin/": 0,
        "f:src/core/cents.ts": 1,
        "f:src/core/month.ts": 1,
      }),
    );
    const label = map.container.querySelector<HTMLButtonElement>(
      '[data-group="m:src/core/"] .lm-group-label',
    )!;
    label.focus();
    fireEvent.click(label);
    map.show(closed);
    expect(map.focused()).toBe("m:src/core/");
  });

  it("goes to the box that holds the code now when a refresh replaces the one that had it", () => {
    const wide = makeNode({ id: "m:src/", level: "module", path: "src", name: "src", files: 4 });
    const map = page(closed);
    map.box("m:src/core/").focus();
    map.show(graphOf([bin(false), wide], { "m:bin/": 0, "m:src/": 1 }, 2));
    expect(map.focused()).toBe("m:src/");
  });

  it("takes no focus from elsewhere: the search field, or a map nobody is on", () => {
    const map = page(closed);
    map.show(opened);
    expect(map.focused()).toBeNull();
    map.box("f:bin/cli.ts").focus();
    const find = map.container.querySelector<HTMLInputElement>("input")!;
    find.focus();
    map.show(closed);
    expect(document.activeElement).toBe(find);
  });

  it("takes no focus into the map while another part of the editor has it", () => {
    const map = page(closed);
    const box = map.box("m:bin/");
    box.focus();
    // The window loses the focus: the box is told, and stays the document's active element.
    fireEvent.blur(box);
    expect(document.activeElement).toBe(box);
    map.show(opened);
    expect(map.focused()).toBeNull();
  });
});

describe("heirOf", () => {
  const nodes = (graph: FlowGraph) => new Map(graph.nodes.map((n) => [n.id, n]));
  const drawn = (graph: FlowGraph) => ({
    nodes: nodes(graph),
    order: graph.nodes.filter((n) => !n.open).map((n) => n.id),
  });
  const files = (names: string[]) =>
    graphOf([{ ...core, open: true }, ...names.map(file)], { "m:src/core/": 0 });

  it("names the first of several boxes by the order of Tab", () => {
    const now = files(["b.ts", "a.ts"]);
    const order = ["f:src/core/a.ts", "f:src/core/b.ts"];
    expect(heirOf("m:src/core/", nodes(closed), { nodes: nodes(now), order })).toBe(order[0]);
  });

  it("names a box beside a file that is gone, and none on an empty map", () => {
    const was = nodes(files(["a.ts", "b.ts"]));
    expect(heirOf("f:src/core/a.ts", was, drawn(files(["b.ts"])))).toBe("f:src/core/b.ts");
    expect(heirOf("f:src/core/a.ts", was, drawn(graphOf([], {})))).toBeNull();
  });

  it("names the first part of a folder that is drawn as its parts, and no other's by its name", () => {
    const parts = graphOf(
      [
        makeNode({ id: "m:src/corelib/", level: "module", path: "src/corelib", name: "corelib" }),
        makeNode({ id: "m:src/core/io/", level: "module", path: "src/core/io", name: "io" }),
      ],
      {},
    );
    expect(heirOf("m:src/core/", nodes(closed), drawn(parts))).toBe("m:src/core/io/");
  });
});
