// @vitest-environment jsdom
// Entry points of the Project Map tab (docs/extension.md sections 12.6 and 12.8; G8-DESIGN-1 P1-16
// and P2-8): an entry file shows its path with the part that tells it apart, sits above its own
// cluster with a dotted line into it, and the tab opens where the agent works.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { computeFullLayout, FIRST_VIEW_MIN_ZOOM, firstView, type PlacedNode } from "./layout";
import { MapTabPage } from "./MapTabPage";
import { shortPath } from "./names";
import {
  clusteredGraph,
  ledgerSuiteGraph,
  loadMapCatalog,
  makeApi,
  makeBus,
  makeNode,
  makeTabState,
  richOverlays,
} from "./testFixtures";

afterEach(cleanup);

const LEDGER = ["app", "api", "auth", "billing", "notify", "shared"];
const entryId = (name: string) => `f:packages/${name}/index.js`;
const clusterId = (name: string) => `c:packages/${name}/`;

function overlaps(a: PlacedNode, b: PlacedNode): boolean {
  return !(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y);
}

describe("shortPath: a path shortened in the middle keeps the part that differs", () => {
  const ledger = LEDGER.map((name) => `packages/${name}/index.js`);

  it("keeps a path that fits whole", () => {
    for (const path of ledger) expect(shortPath(path, 34, ledger)).toBe(path);
  });

  it("keeps the folder where two paths differ and the file name, and drops the common middle", () => {
    const paths = [
      "packages/billing/src/server/main/index.ts",
      "packages/api/src/server/main/index.ts",
    ];
    expect(shortPath(paths[0]!, 30, paths)).toBe("packages/billing/…/index.ts");
    expect(shortPath(paths[1]!, 30, paths)).toBe("packages/api/…/main/index.ts");
  });

  it("drops the differing folder only when even it does not fit, as packages/…/index.js", () => {
    const paths = ["packages/an-extremely-long-package-name/index.js", "packages/api/index.js"];
    expect(shortPath(paths[0]!, 22, paths)).toBe("packages/…/index.js");
  });

  it("returns the file name alone when nothing else fits, and a path without a middle whole", () => {
    expect(shortPath("apps/web/a-file-name-longer-than-the-box.tsx", 20)).toBe(
      "a-file-name-longer-than-the-box.tsx",
    );
    expect(shortPath("a-folder-name-that-is-long/main.ts", 10)).toBe(
      "a-folder-name-that-is-long/main.ts",
    );
  });
});

describe("P1-16 and P2-8: entry points above their clusters (section 12.6)", () => {
  const layout = computeFullLayout(ledgerSuiteGraph(), { width: 1180 });
  const box = (id: string) => layout.nodes.find((n) => n.node.id === id)!;

  it("shows each entry's whole path, in a one-line box as wide as its path", () => {
    for (const name of LEDGER) {
      const entry = box(entryId(name));
      expect(entry.label).toBe(`packages/${name}/index.js`);
      // 7.5 px a character of the title, plus the icon and the padding (layout.ts).
      expect(entry.w, name).toBeGreaterThanOrEqual(44 + entry.label!.length * 7.5);
      expect(entry.h, name).toBe(40);
    }
  });

  it("puts the entry points in rows at the top of each band, each over its own cluster (G8-DESIGN-4 N4-P1-2, G8-DESIGN-5 N5-P1-3)", () => {
    const entries = LEDGER.map((name) => box(entryId(name)));
    // The bands: the rows of entry points, top to bottom. On a canvas of 1180 px the six columns
    // do not fit one row at 92% (the first view's smallest zoom), so they stand in two bands of
    // three, each no wider than the canvas at 92%, less the lane of Other files.
    const rowsY = [...new Set(entries.map((e) => e.y))].sort((a, b) => a - b);
    expect(rowsY).toHaveLength(2);
    expect(rowsY[0]).toBe(Math.min(...layout.nodes.map((n) => n.y)));
    const room = Math.floor(1180 / FIRST_VIEW_MIN_ZOOM) - 36 * 2 - (44 + 184);
    const bandOf = (y: number) => rowsY.filter((r) => r <= y).length - 1;
    for (const y of rowsY) {
      const row = entries.filter((e) => e.y === y);
      expect(row).toHaveLength(3);
      const span = Math.max(...row.map((e) => e.x + e.w)) - Math.min(...row.map((e) => e.x));
      expect(span).toBeLessThanOrEqual(room);
    }
    for (const [i, name] of LEDGER.entries()) {
      const entry = entries[i]!;
      const cluster = box(clusterId(name));
      // Over its cluster's column: its middle over the cluster's box, and above it, in its band.
      const center = entry.x + entry.w / 2;
      expect(center, name).toBeGreaterThan(cluster.x);
      expect(center, name).toBeLessThan(cluster.x + cluster.w);
      expect(entry.y + entry.h, name).toBeLessThan(cluster.y);
      expect(bandOf(cluster.y), name).toBe(bandOf(entry.y));
    }
    // No other box shares a row of entry points.
    for (const other of layout.nodes) {
      if (entries.includes(other) || other.node.level === "other") continue;
      for (const y of rowsY)
        expect(other.y < y + entries[0]!.h && other.y + other.h > y, other.node.id).toBe(false);
    }
    // In flow order across each band and down the bands: the entry of a cluster of a higher layer
    // stands further left in its band, or in a band above.
    const read = [...entries].sort((a, b) => a.y - b.y || a.x - b.x).map((e) => e.node.id);
    expect(read).toEqual(LEDGER.map(entryId));
    // The chain of clusters of a band runs across the width, not down one column.
    for (const y of rowsY) {
      const band = LEDGER.filter((name) => box(entryId(name)).y === y).map((n) =>
        box(clusterId(n)),
      );
      expect(new Set(band.map((c) => c.x)).size).toBe(band.length);
    }
    // No two boxes overlap, and the clusters of one layer share a line.
    for (const a of layout.nodes)
      for (const b of layout.nodes)
        if (a !== b) expect(overlaps(a, b), `${a.node.id} vs ${b.node.id}`).toBe(false);
    expect(box(clusterId("api")).y).toBe(box(clusterId("auth")).y);
    // The map uses the canvas's width, no wider than it at 92%.
    expect(layout.width).toBeGreaterThanOrEqual(1180);
    expect(layout.width * FIRST_VIEW_MIN_ZOOM).toBeLessThanOrEqual(1180);
  });

  it("keeps one row of entry points where the canvas has room for all of them", () => {
    const wide = computeFullLayout(ledgerSuiteGraph(), { width: 2000 });
    const ys = new Set(
      LEDGER.map((name) => wide.nodes.find((n) => n.node.id === entryId(name))!.y),
    );
    expect(ys.size).toBe(1);
  });

  it("brings each entry's dotted line down into its cluster behind no other box", () => {
    for (const name of LEDGER) {
      const line = layout.edges.find(
        (e) => e.edge.from === entryId(name) && e.edge.to === clusterId(name),
      )!;
      const v = /^M(-?\d+) (-?\d+) V(-?\d+)$/.exec(line.d)!;
      expect(v, `${name}: ${line.d}`).not.toBeNull();
      const [x, y1, y2] = [Number(v[1]), Number(v[2]), Number(v[3])];
      for (const other of layout.nodes) {
        if (other.node.id === entryId(name) || other.node.id === clusterId(name)) continue;
        const behind =
          x > other.x && x < other.x + other.w && y2 > other.y && y1 < other.y + other.h;
        expect(behind, `${name} behind ${other.node.id}`).toBe(false);
      }
    }
  });

  it("joins an entry to its cluster by one dotted line without a count, and no solid arrow", () => {
    for (const name of LEDGER) {
      const lines = layout.edges.filter(
        (e) =>
          (e.edge.from === entryId(name) && e.edge.to === clusterId(name)) ||
          (e.edge.from === clusterId(name) && e.edge.to === entryId(name)),
      );
      expect(lines, name).toHaveLength(1);
      expect(lines[0]!.faint, name).toBe(true);
      expect(lines[0]!.cycle, name).toBe(false);
      const entry = box(entryId(name));
      expect(lines[0]!.d, name).toBe(
        `M${Math.round(entry.x + entry.w / 2)} ${entry.y + entry.h} V${box(clusterId(name)).y}`,
      );
    }
  });

  it("draws an import of an entry from the one cluster's box down to the other's (G8-DESIGN-2 P2-8)", () => {
    // app/index.js imports api/index.js: the line runs from app's box to api's box, beside the
    // entry over api, so it never reads as a chain app → api/index.js → api.
    const fromApp = layout.edges.find((e) =>
      e.members.some((m) => m.from === entryId("app") && m.to === entryId("api")),
    )!;
    expect([fromApp.edge.from, fromApp.edge.to]).toEqual([clusterId("app"), clusterId("api")]);
    const app = box(clusterId("app"));
    const api = box(clusterId("api"));
    const apiEntry = box(entryId("api"));
    const start = fromApp.d.match(/^M(-?\d+) (-?\d+)/)!;
    expect(Number(start[1])).toBeGreaterThan(app.x);
    expect(Number(start[1])).toBeLessThan(app.x + app.w);
    expect(Number(start[2])).toBe(app.y + app.h);
    const end = fromApp.d.match(/(-?\d+) (-?\d+)$/)!;
    expect(Number(end[2])).toBe(api.y);
    expect(Number(end[1])).toBeGreaterThan(api.x);
    expect(Number(end[1])).toBeLessThan(api.x + api.w);
    // Clear of where the dotted line of api's entry comes into api's top: two lines into one
    // point read as one (G8-DESIGN-4 N-P2-20).
    const dotted = layout.edges.find(
      (e) => e.edge.from === entryId("api") && e.edge.to === clusterId("api"),
    )!;
    const dottedX = Number(/^M(-?\d+) /.exec(dotted.d)![1]);
    expect(dottedX).toBeGreaterThan(apiEntry.x);
    expect(dottedX).toBeLessThan(apiEntry.x + apiEntry.w);
    expect(Math.abs(Number(end[1]) - dottedX)).toBeGreaterThanOrEqual(18);
    expect(fromApp.cycle).toBe(false);
    expect(fromApp.faint).toBe(false);
  });

  it("ends no solid line on an entry box drawn above its cluster", () => {
    const entries = new Set(LEDGER.map(entryId));
    for (const line of layout.edges) {
      if (line.faint && line.members.length === 0) continue;
      expect(entries.has(line.edge.to), `${line.edge.from} -> ${line.edge.to}`).toBe(false);
      expect(entries.has(line.edge.from), `${line.edge.from} -> ${line.edge.to}`).toBe(false);
    }
  });

  it("places no two boxes over each other and gives the same coordinates twice", () => {
    for (let i = 0; i < layout.nodes.length; i++)
      for (let j = i + 1; j < layout.nodes.length; j++)
        expect(
          overlaps(layout.nodes[i]!, layout.nodes[j]!),
          `${layout.nodes[i]!.node.id} vs ${layout.nodes[j]!.node.id}`,
        ).toBe(false);
    expect(computeFullLayout(ledgerSuiteGraph(), { width: 1180 })).toEqual(layout);
  });

  it("keeps the entries of the mockup above their clusters with a dotted line (map-clusters-*.png)", () => {
    const lay = computeFullLayout(clusteredGraph(true), { width: 1180 });
    const at = (id: string) => lay.nodes.find((n) => n.node.id === id)!;
    for (const [entry, cluster] of [
      ["f:apps/cli/bin/cli.ts", "c:apps/cli/"],
      ["f:apps/api/src/server.ts", "c:apps/api/"],
    ] as const) {
      expect(at(entry).y + at(entry).h).toBeLessThan(at(cluster).y);
      const line = lay.edges.find((e) => e.edge.from === entry && e.edge.to === cluster)!;
      expect(line.faint).toBe(true);
      expect(at(entry).label).toBe(at(entry).node.path);
    }
  });

  it("names an entry file by its path at module level too, beside its Entry chip", () => {
    const graph = {
      ...ledgerSuiteGraph(),
      level: "module" as const,
      nodes: [
        makeNode({
          id: "f:services/payments/gateway/src/cli/main.ts",
          level: "file",
          path: "services/payments/gateway/src/cli/main.ts",
          name: "main.ts",
          entry: "package.json bin",
        }),
      ],
      edges: [],
      layers: {},
      clusters: [],
    };
    const lay = computeFullLayout(graph);
    // No other entry to tell it apart from: its first folder and the folders nearest the file.
    expect(lay.nodes[0]!.label).toBe("services/…/src/cli/main.ts");
    expect(lay.nodes[0]!.h).toBe(68);
  });
});

describe("P1-16: the entry boxes of the tab", () => {
  it("show the whole path, give it as tooltip and accessible name, and drop the Entry chip above a cluster", () => {
    loadMapCatalog("en");
    const graph = ledgerSuiteGraph();
    render(
      <MapTabPage
        language="en"
        state={makeTabState({ graph, overlays: emptyOverlays(), selected: null, node: null })}
        api={makeApi()}
        subscribe={makeBus().subscribe}
      />,
    );
    const entry = document.querySelector<HTMLButtonElement>(
      'button[data-node="f:packages/billing/index.js"]',
    )!;
    expect(entry.querySelector(".lm-node-title")?.textContent).toBe("packages/billing/index.js");
    expect(entry.title).toBe("packages/billing/index.js");
    expect(entry.getAttribute("aria-label")).toBe("packages/billing/index.js, File, 1 file, Entry");
    expect(entry.querySelector(".lm-chip")).toBeNull();
  });

  it("shortens a long entry path in its box and keeps the whole path in its tooltip", () => {
    loadMapCatalog("en");
    const graph = clusteredGraph(false);
    graph.nodes[0] = {
      ...graph.nodes[0]!,
      id: "f:apps/cli/src/commands/expense/budget/bin/cli.ts",
      path: "apps/cli/src/commands/expense/budget/bin/cli.ts",
    };
    render(
      <MapTabPage
        language="en"
        state={makeTabState({ graph, overlays: emptyOverlays(), selected: null, node: null })}
        api={makeApi()}
        subscribe={makeBus().subscribe}
      />,
    );
    const entry = document.querySelector<HTMLButtonElement>(
      'button[data-node="f:apps/cli/src/commands/expense/budget/bin/cli.ts"]',
    )!;
    const shown = entry.querySelector(".lm-node-title")!.textContent!;
    expect(shown).toContain("…");
    expect(shown.startsWith("apps/cli/")).toBe(true);
    expect(shown.endsWith("/cli.ts")).toBe(true);
    expect(shown.length).toBeLessThanOrEqual(36);
    expect(entry.title).toBe("apps/cli/src/commands/expense/budget/bin/cli.ts");
  });
});

function emptyOverlays() {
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

describe("P1-16: the first view shows where the agent works", () => {
  const graph = ledgerSuiteGraph();
  const layout = computeFullLayout(graph, { width: 1180 });
  // The path's view of the module and file levels (the cluster level opens on the whole map,
  // below): on a canvas as wide as the map, which its row of six entry points makes wider than
  // 1180 px.
  const view = { w: layout.width, h: 760, bottom: 48 };
  const onScreen = (id: string, v: { x: number; y: number; zoom: number }) => {
    const b = layout.nodes.find((n) => n.node.id === id)!;
    return (
      v.x + b.x * v.zoom >= 0 &&
      v.y + b.y * v.zoom >= 0 &&
      v.x + (b.x + b.w) * v.zoom <= view.w &&
      v.y + (b.y + b.h) * v.zoom <= view.h - view.bottom
    );
  };

  it("brings a path node below the first screen into view (the smaller folder no entry reaches)", () => {
    expect(layout.height).toBeGreaterThan(view.h);
    // At the top of the map, as the tab opened before, the agent's node is off screen.
    expect(onScreen("c:~smaller/", { x: 0, y: 0, zoom: 1 })).toBe(false);
    const v = firstView(layout, view, ["c:~smaller/"]);
    expect(v.zoom).toBe(1);
    expect(onScreen("c:~smaller/", v)).toBe(true);
    // The view never scrolls past the bottom of the map.
    expect(v.y).toBeGreaterThanOrEqual(view.h - view.bottom - layout.height);
  });

  it("zooms out to show a whole path, as far as 92%, and otherwise centers the newest node", () => {
    const path = [entryId("app"), clusterId("app"), clusterId("auth")];
    const boxes = path.map((id) => layout.nodes.find((n) => n.node.id === id)!);
    // A canvas where the path fits at 95%: the 8 px of the step markers and 24 px of margin around.
    const top = Math.min(...boxes.map((b) => b.y)) - 8 - 24;
    const bottom = Math.max(...boxes.map((b) => b.y + b.h)) + 24;
    const tight = { w: layout.width, h: Math.round((bottom - top) * 0.95) + 48, bottom: 48 };
    const whole = firstView(layout, tight, path);
    expect(whole.zoom).toBeLessThan(1);
    expect(whole.zoom).toBeGreaterThanOrEqual(FIRST_VIEW_MIN_ZOOM);
    for (const b of boxes) {
      expect(whole.y + b.y * whole.zoom, b.node.id).toBeGreaterThanOrEqual(0);
      expect(whole.y + (b.y + b.h) * whole.zoom, b.node.id).toBeLessThanOrEqual(tight.h - 48);
    }
    // A canvas too short for the path from the top band to billing in the band below.
    const short = 340;
    const long = firstView(layout, { w: layout.width, h: short, bottom: 48 }, [
      entryId("app"),
      clusterId("billing"),
    ]);
    expect(long.zoom).toBe(FIRST_VIEW_MIN_ZOOM);
    const billing = layout.nodes.find((n) => n.node.id === clusterId("billing"))!;
    const centerY = long.y + (billing.y + billing.h / 2) * long.zoom;
    // Centered as nearly as the canvas's top edge allows: it moves a little so as to cut no box
    // in two (G8-DESIGN-3 N-P2-21), and the newest node stays whole on screen.
    expect(Math.abs(centerY - (short - 48) / 2)).toBeLessThan(16);
    expect(long.y + billing.y * long.zoom).toBeGreaterThanOrEqual(0);
    expect(long.y + (billing.y + billing.h) * long.zoom).toBeLessThanOrEqual(short - 48);
    for (const b of layout.nodes) {
      const at = long.y + b.y * long.zoom;
      expect(at < -1 && at + b.h * long.zoom > 1, b.node.id).toBe(false);
    }
  });

  it("opens at the top of the map, centered across, without an agent", () => {
    const v = firstView(layout, { w: layout.width + 220, h: 760 }, []);
    expect(v).toEqual({ x: 110, y: 0, zoom: 1 });
  });

  it("opens the cluster level on the whole map, else at 92% on its top, the first band of entry points whole (G8-DESIGN-4 N4-P1-2, G8-DESIGN-5 N5-P1-3)", () => {
    const entries = LEDGER.map(entryId);
    const overview = { entries, open: ["c:~smaller/"] };
    // Room for the whole map at 92% or more: all of it, from its top, centered across.
    const wide = { w: 1400, h: Math.ceil(layout.height * 0.95) + 48, bottom: 48 };
    const whole = firstView(layout, wide, ["c:~smaller/"], null, overview);
    const fits = Math.min(1, wide.w / layout.width, (wide.h - wide.bottom) / layout.height);
    expect(fits).toBeGreaterThanOrEqual(FIRST_VIEW_MIN_ZOOM);
    expect(whole.zoom).toBe(Math.floor(fits * 100) / 100);
    expect(whole.y).toBe(0);
    for (const n of layout.nodes) {
      expect(whole.x + n.x * whole.zoom, n.node.id).toBeGreaterThanOrEqual(0);
      expect(whole.x + (n.x + n.w) * whole.zoom, n.node.id).toBeLessThanOrEqual(wide.w);
      expect(whole.y + (n.y + n.h) * whole.zoom, n.node.id).toBeLessThanOrEqual(
        wide.h - wide.bottom,
      );
    }
    // The canvas of the map-clusters scene, too small for that: 92% at the top, never zoomed out
    // further to fit (its text came down to 6 to 8 px), the first band whole and the rest scrolled
    // to; the agent's open cluster at the bottom does not pull the view down from the entries.
    const scene = { w: 1182, h: 829, bottom: 48 };
    const top = firstView(layout, scene, ["c:~smaller/"], null, overview);
    expect(top.zoom).toBe(FIRST_VIEW_MIN_ZOOM);
    expect(top.y).toBe(0);
    const firstBand = LEDGER.slice(0, 3);
    for (const name of firstBand) {
      for (const id of [entryId(name), clusterId(name)]) {
        const b = layout.nodes.find((n) => n.node.id === id)!;
        expect(top.y + (b.y + b.h) * top.zoom, id).toBeLessThanOrEqual(scene.h - scene.bottom);
        expect(top.x + b.x * top.zoom, id).toBeGreaterThanOrEqual(0);
        expect(top.x + (b.x + b.w) * top.zoom, id).toBeLessThanOrEqual(scene.w);
      }
    }
    expect(layout.height * top.zoom).toBeGreaterThan(scene.h - scene.bottom);
  });

  it("opens the tab on the agent path, and stops following it once the person clicks the canvas", () => {
    loadMapCatalog("en");
    const sizes: Record<string, { w: number; h: number }> = {
      "lm-main": { w: 1540, h: 800 },
      "lm-viewport": { w: 1180, h: 800 },
    };
    const size = (el: Element) =>
      Object.entries(sizes).find(([cls]) => el.classList.contains(cls))?.[1] ?? { w: 0, h: 0 };
    // jsdom has no layout: its clientWidth and clientHeight (on Element) are 0.
    const width = Object.getOwnPropertyDescriptor(Element.prototype, "clientWidth")!;
    const height = Object.getOwnPropertyDescriptor(Element.prototype, "clientHeight")!;
    Object.defineProperty(Element.prototype, "clientWidth", {
      configurable: true,
      get(this: Element) {
        return size(this).w;
      },
    });
    Object.defineProperty(Element.prototype, "clientHeight", {
      configurable: true,
      get(this: Element) {
        return size(this).h;
      },
    });
    try {
      const overlays = {
        ...emptyOverlays(),
        path: { tool: "claude-code", session: 3, episode: 3, nodes: ["c:~smaller/"] },
      };
      const state = makeTabState({ graph, overlays, selected: null, node: null });
      const view = render(
        <MapTabPage language="en" state={state} api={makeApi()} subscribe={makeBus().subscribe} />,
      );
      const stage = () => document.querySelector<HTMLElement>(".lm-stage")!;
      const transform = () => {
        // jsdom writes translate(x) for translate(x, 0).
        const m = /translate\((-?[\d.]+)px(?:, (-?[\d.]+)px)?\) scale\(([\d.]+)\)/.exec(
          stage().style.transform,
        )!;
        return { x: Number(m[1]), y: Number(m[2] ?? 0), zoom: Number(m[3]) };
      };
      // The cluster level opens on the project at 92%, its top in view: every box across the
      // canvas beside the side panel (1540 px less the 360 px panel; jsdom's page is 1024 px
      // wide, so 45% of it is more than 360 px), the first band of entry points and their
      // clusters whole above the path's trail; the rest scrolls (G8-DESIGN-5 N5-P1-3).
      const opened = transform();
      expect(opened.y).toBe(0);
      expect(opened.zoom).toBe(FIRST_VIEW_MIN_ZOOM);
      const firstBand = new Set(
        LEDGER.slice(0, 3).flatMap((name) => [entryId(name), clusterId(name)]),
      );
      for (const el of document.querySelectorAll<HTMLElement>("button[data-node]")) {
        const [x, y] = [parseFloat(el.style.left), parseFloat(el.style.top)];
        if (Number.isNaN(x) || Number.isNaN(y)) continue;
        const w = parseFloat(el.style.width) || 0;
        const h = parseFloat(el.style.minHeight) || 0;
        expect(opened.x + x * opened.zoom, el.dataset.node).toBeGreaterThanOrEqual(0);
        expect(opened.x + (x + w) * opened.zoom, el.dataset.node).toBeLessThanOrEqual(1180);
        if (firstBand.has(el.dataset.node!))
          expect(opened.y + (y + h) * opened.zoom, el.dataset.node).toBeLessThanOrEqual(800 - 48);
      }
      // The map below scrolls: a scroll bar along the canvas's right edge.
      expect(document.querySelector(".lm-scrollbar-y .lm-scrollbar-thumb")).not.toBeNull();

      // After a click in the canvas, a new path does not move the view.
      fireEvent.pointerDown(document.querySelector(".lm-viewport")!, { button: 0 });
      fireEvent.pointerUp(document.querySelector(".lm-viewport")!);
      view.rerender(
        <MapTabPage
          language="en"
          state={{
            ...state,
            overlays: { ...overlays, path: { ...overlays.path, nodes: [entryId("app")] } },
          }}
          api={makeApi()}
          subscribe={makeBus().subscribe}
        />,
      );
      expect(transform()).toEqual(opened);
      // The one smaller folder is named by its folder (G8-DESIGN-3 N3-P2-40).
      expect(screen.getAllByText("scripts").length).toBeGreaterThan(0);
      expect(screen.queryByText(/smaller folder/)).toBeNull();
    } finally {
      Object.defineProperty(HTMLElement.prototype, "clientWidth", width);
      Object.defineProperty(HTMLElement.prototype, "clientHeight", height);
    }
  });

  it("keeps the map at its top left when no size is known (before layout)", () => {
    loadMapCatalog("en");
    render(
      <MapTabPage
        language="en"
        state={makeTabState({ overlays: richOverlays() })}
        api={makeApi()}
        subscribe={makeBus().subscribe}
      />,
    );
    // jsdom writes translate(0px) for translate(0px, 0px).
    expect(document.querySelector<HTMLElement>(".lm-stage")!.style.transform).toMatch(
      /^translate\(0px(, 0px)?\) scale\(1\)$/,
    );
  });
});
