// @vitest-environment jsdom
// The Project Map tab in a narrow editor (docs/extension.md sections 12.6 and 12.8; the scene
// map-narrow of G8-SCENES-1 at 691 px): the first view shows the map's whole width, so the label of
// a group at its left is not cut by the canvas, without zooming out below 86%: a layer wider than
// that wraps onto more rows (G8-DESIGN-5 N5-P1-3, G8-DESIGN-7 P1-2), and a group label too long for
// its box is shortened in the middle with the whole label in its tooltip.
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { FlowGraph } from "../../src/shared/flow";
import {
  computeFullLayout,
  FIRST_VIEW_MIN_ZOOM,
  firstView,
  groupLabelPath,
  ROW_MIN_ZOOM,
} from "./layout";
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

/** The canvas of the map-narrow scene: the Project Map tab in an editor 691 px wide. */
const NARROW = { w: 691, h: 690 };

describe("the first view of a map wider than a narrow canvas", () => {
  const layout = computeFullLayout(expenseModulesGraph(), { width: NARROW.w, height: NARROW.h });
  const onScreenX = (x: number, v: { x: number; zoom: number }) => {
    const at = v.x + x * v.zoom;
    return at >= 0 && at <= NARROW.w;
  };

  it("keeps two modules side by side where 86% shows them, with the whole width in view", () => {
    // Side by side, budget and report (one layer) make the map wider than the canvas: at 100%,
    // centered, both of its sides were cut, and zoomed out to 60% its text was 7 px. One under the
    // other the map was a column twice as tall as the canvas (G8-DESIGN-7 P1-2).
    const at = (id: string) => layout.nodes.find((n) => n.node.id === id)!;
    expect(at("m:src/budget/").y).toBe(at("m:src/report/").y);
    expect(layout.width * ROW_MIN_ZOOM).toBeLessThanOrEqual(NARROW.w);
    const v = firstView(layout, NARROW, []);
    expect(v.zoom).toBeGreaterThanOrEqual(ROW_MIN_ZOOM);
    expect(layout.width * v.zoom).toBeLessThanOrEqual(NARROW.w);
    const src = layout.groups.find((g) => g.node.id === "d:src/")!;
    // The label starts 10 px into the group's box.
    expect(onScreenX(src.x + 10, v)).toBe(true);
    for (const n of layout.nodes) {
      expect(onScreenX(n.x, v), n.node.id).toBe(true);
      expect(onScreenX(n.x + n.w, v), n.node.id).toBe(true);
    }
  });

  it("wraps a layer wider than the canvas at 86% onto more rows, and opens at 92% or more", () => {
    const small = { w: 640, h: 690 };
    const narrower = computeFullLayout(expenseModulesGraph(), { width: small.w, height: small.h });
    const at = (id: string) => narrower.nodes.find((n) => n.node.id === id)!;
    expect(at("m:src/budget/").y).not.toBe(at("m:src/report/").y);
    const v = firstView(narrower, small, []);
    expect(v.zoom).toBeGreaterThanOrEqual(FIRST_VIEW_MIN_ZOOM);
    expect(narrower.width * v.zoom).toBeLessThanOrEqual(small.w);
  });

  it("fits the width with the agent's boxes to show too", () => {
    const v = firstView(layout, NARROW, ["m:src/commands/", "m:src/budget/"]);
    expect(layout.width * v.zoom).toBeLessThanOrEqual(NARROW.w);
    expect(v.x).toBeGreaterThanOrEqual(0);
  });

  it("goes no further out than 92% where no scale shows the whole width, and keeps 100% where the map fits", () => {
    expect(firstView(layout, { w: 300, h: 600 }, []).zoom).toBe(FIRST_VIEW_MIN_ZOOM);
    const wide = computeFullLayout(expenseModulesGraph(), { width: 1400 });
    // A folder open in it, whose dashed box reaches past its modules, takes no more than the canvas.
    expect(wide.width).toBeLessThanOrEqual(1400);
    expect(firstView(wide, { w: 1400, h: 800 }, []).zoom).toBe(1);
  });
});

describe("a group label too long for its box", () => {
  it("keeps a path that fits whole", () => {
    expect(groupLabelPath("src", "3 modules · 3 files", 528)).toBe("src");
  });

  it("shortens the path in the middle and keeps its last folder", () => {
    const path = "packages/storefront/src/components/forms/inputs";
    const shown = groupLabelPath(path, "1 file", 240);
    expect(shown).not.toBe(path);
    expect(shown).toContain("…");
    expect(shown.endsWith("/inputs")).toBe(true);
    // It fits: 10 px from the box's left edge, 10 px from its right, 38 px of codicon and gaps.
    expect(20 + 38 + (shown.length + " · 1 file".length) * 7.2).toBeLessThanOrEqual(240);
  });

  it("reckons Korean counts as wide letters", () => {
    const path = "src/components/forms";
    const korean = "모듈 12개 · 파일 340개";
    // As many narrow letters fit beside the path; the Korean counts, as wide as they are, do not.
    expect(groupLabelPath(path, "x".repeat(korean.length), 340)).toBe(path);
    expect(groupLabelPath(path, korean, 340)).not.toBe(path);
  });

  it("shows the shortened path on the map and the whole label in its tooltip", () => {
    loadMapCatalog("en");
    const folder = "packages/storefront/src/components/forms/inputs";
    const graph: FlowGraph = {
      ...expenseModulesGraph(),
      level: "file",
      nodes: [
        makeNode({
          id: `d:${folder}/`,
          level: "folder",
          path: folder,
          name: "inputs",
          files: 2,
          openable: true,
          open: true,
        }),
        // Two files: a folder open into one box draws no box of its own (G8-DESIGN-3 N3-P2-33).
        makeNode({
          id: `f:${folder}/text.ts`,
          level: "file",
          path: `${folder}/text.ts`,
          name: "text.ts",
          parent: `d:${folder}/`,
        }),
        makeNode({
          id: `f:${folder}/select.ts`,
          level: "file",
          path: `${folder}/select.ts`,
          name: "select.ts",
          parent: `d:${folder}/`,
        }),
      ],
      edges: [],
      // One above the other, so the box is as narrow as one file and its label must be shortened.
      layers: { [`f:${folder}/text.ts`]: 0, [`f:${folder}/select.ts`]: 1 },
      clusters: [],
    };
    const { container } = render(
      <MapTabPage
        language="en"
        state={makeTabState({ graph, selected: null, node: null })}
        api={makeApi()}
        subscribe={makeBus().subscribe}
      />,
    );
    const label = container.querySelector<HTMLElement>(".lm-group-label")!;
    const shown = label.querySelector("span:not(.codicon):not(.lm-muted)")!.textContent!;
    expect(shown).toContain("…");
    expect(shown.endsWith("/inputs")).toBe(true);
    expect(label.title).toBe(`${folder} · 2 files\nCollapse`);
  });
});
