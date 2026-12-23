// What the map says when a folder does not fit (docs/extension.md section 12.6): the thing it tells
// the person to do has to work in the state it is said in.
import { describe, expect, it } from "vitest";
import { foundNotice, limitNotice, MAX_BOXES } from "./mapLimit";
import type { FlowGraph, FlowNode } from "./shared/flow";

const node = (id: string, parent: string | null, open = false) =>
  ({ id, parent, open }) as unknown as FlowNode;
const files = (count: number, parent: string) =>
  Array.from({ length: count }, (_, i) => node(`f:${parent}${i}`, parent));
const graph = (level: FlowGraph["level"], nodes: FlowNode[], clustered = true) =>
  ({ level, nodes, clusters: clustered ? [{}] : [] }) as unknown as FlowGraph;

/** The notice for `parts` more boxes in the folder `m:new/` of that graph. */
const notice = (of: FlowGraph, parts: number, id = "m:new/") => {
  const boxes = of.nodes.filter((n) => !n.open).length - 1 + parts;
  expect(boxes).toBeGreaterThan(MAX_BOXES);
  return limitNotice(of, id, boxes, parts);
};

describe("a folder that does not fit in the map", () => {
  it("names another open folder where closing it makes room", () => {
    const open = [node("m:a/", null, true), ...files(200, "m:a/"), node("m:new/", null)];
    expect(notice(graph("module", open), 120).code).toBe("map.limit.300");
    // Closing it is not enough.
    const few = [node("m:a/", null, true), ...files(5, "m:a/"), node("m:new/", null)];
    const rest = Array.from({ length: 250 }, (_, i) => node(`m:${i}/`, null));
    expect(notice(graph("module", [...few, ...rest]), 120).code).toBe("map.limit.level");
  });

  it("does not name the open folder that holds it: closing that hides it", () => {
    const inside = [node("c:a/", null, true), node("m:new/", "c:a/"), ...files(200, "c:a/")];
    expect(notice(graph("cluster", inside), 120).code).toBe("map.limit.parts");
  });

  it("names the toolbar's first level, as the toolbar does, where another level is shown", () => {
    const modules = Array.from({ length: 250 }, (_, i) => node(`m:${i}/`, null));
    const shown = [node("m:new/", null), ...modules];
    const level = (clustered: boolean) => notice(graph("module", shown, clustered), 120);
    expect(level(true)).toEqual({
      code: "map.limit.level",
      args: { limit: 300, level: { code: "map.level.cluster", args: {}, text: "Clusters" } },
      text: "The map shows at most 300 boxes, and this folder would make it more. Choose Clusters, then open it there.",
    });
    expect(level(false).text).toContain("Choose Folders");
  });

  it("names Find where no level has room for it", () => {
    const shown = [node("m:new/", null)];
    for (const level of ["module", "folder", "cluster"] as const)
      expect(notice(graph(level, shown), 320).code).toBe("map.limit.parts");
  });

  it("says where a found file is shown while its folder stays closed", () => {
    const found = [node("c:a/", null, true), node("m:new/", "c:a/", true), ...files(301, "m:new/")];
    const of = graph("cluster", found);
    expect(foundNotice(of, "f:m:new/0", 301).code).toBe("map.limit.found");
    const other = [...found, node("c:b/", null, true), ...files(100, "c:b/")];
    expect(foundNotice(graph("cluster", other), "f:m:new/0", 390).code).toBe("map.limit.300");
  });
});
