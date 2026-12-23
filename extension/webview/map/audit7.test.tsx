// @vitest-environment jsdom
// The Project Map after the seventh design audit (G8-DESIGN-7, G8-DESIGN-6 N6-P1-1, docs/extension.md
// section 12): modules side by side in the session window, nothing drawn over the map, one mark for
// one thing.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { FlowGraph, FlowNodeResult } from "../../src/shared/flow";
import type { MapTabState } from "../../src/shared/messages";
import { setCatalog, tc } from "../l10n";
import { computeFullLayout, FIRST_VIEW_MIN_ZOOM, firstView, fitDown, ROW_MIN_ZOOM } from "./layout";
import { layoutWidth, MapTabPage } from "./MapTabPage";
import { MapViewPage } from "./MapViewPage";
import { MiniMap } from "./MiniMap";
import { stepIsAbout } from "./SidePanel";
import {
  budgetNodeResult,
  expenseModulesGraph,
  ledgerSuiteGraph,
  loadMapCatalog,
  makeApi,
  makeBus,
  makeNode,
  makeTabState,
  richOverlays,
} from "./testFixtures";

afterEach(cleanup);

const css = readFileSync("extension/webview/map/map.css", "utf8");
const catalog = (language: "en" | "ko") =>
  JSON.parse(readFileSync(`extension/webview/l10n/map.${language}.json`, "utf8")) as Record<
    string,
    string
  >;
/** The declarations of the first rule of `selector` in map.css. */
const rule = (selector: string) => {
  const at = css.indexOf(`\n${selector} {`);
  expect(at, selector).toBeGreaterThan(-1);
  return css.slice(at, css.indexOf("}", at));
};

const sizes: Record<string, { w: number; h: number }> = {};
/** Gives the main area and the canvas a size in jsdom, which has no layout; undone after the test. */
function setCanvas(next: Record<string, { w: number; h: number }>) {
  for (const key of Object.keys(sizes)) delete sizes[key];
  Object.assign(sizes, next);
}
const widthOf = Object.getOwnPropertyDescriptor(Element.prototype, "clientWidth")!;
const heightOf = Object.getOwnPropertyDescriptor(Element.prototype, "clientHeight")!;
const observers = new Set<() => void>();
function withCanvas(next: Record<string, { w: number; h: number }>, body: () => void) {
  setCanvas(next);
  const size = (el: Element) =>
    Object.entries(sizes).find(([cls]) => el.classList.contains(cls))?.[1] ?? { w: 0, h: 0 };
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
  const before = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class {
    constructor(private readonly run: () => void) {
      observers.add(run);
    }
    observe() {}
    unobserve() {}
    disconnect() {
      observers.delete(this.run);
    }
  } as unknown as typeof ResizeObserver;
  try {
    body();
  } finally {
    cleanup();
    globalThis.ResizeObserver = before;
    Object.defineProperty(Element.prototype, "clientWidth", widthOf);
    Object.defineProperty(Element.prototype, "clientHeight", heightOf);
  }
}
/** The canvas gets another size, as when the side panel opens or closes. */
function resize(next: Record<string, { w: number; h: number }>) {
  setCanvas(next);
  act(() => observers.forEach((run) => run()));
}

function tab(state: Partial<MapTabState>, language: "en" | "ko" = "en") {
  loadMapCatalog(language);
  const api = makeApi();
  const bus = makeBus();
  const page = (next: Partial<MapTabState>) => (
    <MapTabPage
      language={language}
      state={makeTabState(next)}
      api={api}
      subscribe={bus.subscribe}
    />
  );
  const view = render(page(state));
  return { ...view, api, show: (next: Partial<MapTabState>) => view.rerender(page(next)) };
}

/** The pan and zoom of the stage; jsdom writes translate(x) for translate(x, 0). */
function transform() {
  const m = /translate\((-?[\d.]+)px(?:, (-?[\d.]+)px)?\) scale\(([\d.]+)\)/.exec(
    document.querySelector<HTMLElement>(".lm-stage")!.style.transform,
  )!;
  return { x: Number(m[1]), y: Number(m[2] ?? 0), zoom: Number(m[3]) };
}
const boxes = () =>
  Object.fromEntries(
    [...document.querySelectorAll<HTMLElement>("button[data-node]")].map((el) => [
      el.dataset.node!,
      { x: parseFloat(el.style.left), y: parseFloat(el.style.top) },
    ]),
  );
const QUIET = { selected: null, node: null };

/** Three modules in one layer over two in the next, as many as the mockups draw side by side. */
function threeAcross(): FlowGraph {
  const node = (name: string) =>
    makeNode({ id: `m:${name}/`, level: "module", path: name, name, files: 3, openable: true });
  const edge = (from: string, to: string) => ({
    from,
    to,
    kinds: ["import" as const],
    count: 1,
    typeOnly: false,
    cfg: false,
  });
  const base = expenseModulesGraph();
  return {
    ...base,
    nodes: [
      node("app"),
      node("budget"),
      node("report"),
      node("import"),
      base.nodes.find((n) => n.id === "t:test/")!,
    ],
    edges: [edge("m:app/", "m:budget/"), edge("m:app/", "m:report/"), edge("m:app/", "m:import/")],
    entries: [],
    layers: { "m:app/": 0, "m:budget/": 1, "m:report/": 1, "m:import/": 1 },
  };
}

describe("P1-2: the map uses the width it has, and boxes stay where they are", () => {
  it("draws modules of one layer side by side in the canvas of the session window (912 px)", () => {
    withCanvas({ "lm-main": { w: 912, h: 710 }, "lm-viewport": { w: 912, h: 710 } }, () => {
      tab({ graph: threeAcross(), ...QUIET });
      const at = boxes();
      expect(at["m:budget/"]!.y).toBe(at["m:report/"]!.y);
      expect(at["m:report/"]!.y).toBe(at["m:import/"]!.y);
      // The whole width is in view.
      const stage = document.querySelector<HTMLElement>(".lm-stage")!;
      const view = transform();
      expect(view.zoom).toBeGreaterThanOrEqual(ROW_MIN_ZOOM);
      expect(parseFloat(stage.style.width) * view.zoom).toBeLessThanOrEqual(912);
      expect(document.querySelector(".lm-scrollbar-x")).toBeNull();
    });
  });

  it("breaks a layer onto more rows only when a scale a little under 92% does not fit it either", () => {
    expect(ROW_MIN_ZOOM).toBeLessThan(FIRST_VIEW_MIN_ZOOM);
    expect(ROW_MIN_ZOOM).toBeGreaterThanOrEqual(0.85);
    const rows = (graph: FlowGraph, width: number) => {
      const layout = computeFullLayout(graph, { width, height: 700 });
      const layer = layout.nodes.filter((n) => n.layer === 1);
      const view = firstView(layout, { w: width, h: 700 }, []);
      // Whatever the rows, the first view shows the map's whole width.
      expect(layout.width * view.zoom, `${width} px`).toBeLessThanOrEqual(width);
      return { rows: new Set(layer.map((n) => n.y)).size, zoom: view.zoom };
    };
    // Three modules across: whole from 912 px on.
    expect(rows(threeAcross(), 1600)).toEqual({ rows: 1, zoom: 1 });
    expect(rows(threeAcross(), 1200)).toEqual({ rows: 1, zoom: 1 });
    const tight = rows(threeAcross(), 912);
    expect(tight.rows).toBe(1);
    expect(tight.zoom).toBeGreaterThanOrEqual(ROW_MIN_ZOOM);
    expect(tight.zoom).toBeLessThan(FIRST_VIEW_MIN_ZOOM);
    // At 690 px three do not fit at that scale either: two rows, the text no smaller than it was.
    const narrow = rows(threeAcross(), 690);
    expect(narrow.rows).toBe(2);
    expect(narrow.zoom).toBeGreaterThanOrEqual(ROW_MIN_ZOOM);
  });

  it("keeps every box in its place when a click opens the side panel, and when it closes", () => {
    withCanvas({ "lm-main": { w: 1540, h: 800 }, "lm-viewport": { w: 1540, h: 752 } }, () => {
      const { show } = tab(QUIET);
      const before = { at: boxes(), view: transform() };
      // The lane of tests stands at the right edge of the whole width.
      expect(before.at["t:test/"]!.x).toBeGreaterThan(1300);
      fireEvent.pointerDown(document.querySelector('[data-node="m:src/budget/"]')!, { button: 0 });
      show({ selected: "m:src/budget/", node: budgetNodeResult() });
      resize({ "lm-main": { w: 1540, h: 800 }, "lm-viewport": { w: 1180, h: 752 } });
      expect({ at: boxes(), view: transform() }).toEqual(before);
      // What the panel covers is a scroll away.
      expect(document.querySelector(".lm-scrollbar-x")).not.toBeNull();
      fireEvent.wheel(document.querySelector(".lm-viewport")!, { deltaX: 10_000 });
      expect(transform().x).toBe(
        1180 - parseFloat(document.querySelector<HTMLElement>(".lm-stage")!.style.width),
      );
      show(QUIET);
      resize({ "lm-main": { w: 1540, h: 800 }, "lm-viewport": { w: 1540, h: 752 } });
      expect({ at: boxes(), view: transform() }).toEqual(before);
    });
  });

  it("keeps every box in its place when the keyboard selects one", () => {
    withCanvas({ "lm-main": { w: 1540, h: 800 }, "lm-viewport": { w: 1540, h: 752 } }, () => {
      const { show } = tab(QUIET);
      const before = boxes();
      fireEvent.click(document.querySelector('[data-node="m:src/budget/"]')!);
      show({ selected: "m:src/budget/", node: budgetNodeResult() });
      resize({ "lm-main": { w: 1540, h: 800 }, "lm-viewport": { w: 1180, h: 752 } });
      expect(boxes()).toEqual(before);
    });
  });

  it("scrolls the chosen box out from under the panel that opens over it", () => {
    withCanvas({ "lm-main": { w: 1540, h: 800 }, "lm-viewport": { w: 1540, h: 752 } }, () => {
      const { show } = tab(QUIET);
      const box = document.querySelector<HTMLElement>('[data-node="t:test/"]')!;
      fireEvent.pointerDown(box, { button: 0 });
      show({ selected: "t:test/", node: budgetNodeResult() });
      resize({ "lm-main": { w: 1540, h: 800 }, "lm-viewport": { w: 1180, h: 752 } });
      const right = transform().x + parseFloat(box.style.left) + parseFloat(box.style.width);
      expect(right).toBeLessThanOrEqual(1180);
    });
  });

  it("lays a tab that opens on a box out beside its panel, and takes the width once it closes", () => {
    const beside = { key: "k", main: 1540, width: 1180 };
    const none = { key: "", main: 0, width: 0 };
    expect(layoutWidth(none, { key: "k", main: 1540, canvas: 1180, manual: false })).toEqual(
      beside,
    );
    // The person holds the view: a closing panel gives the map its width, an opening one takes none.
    const whole = layoutWidth(beside, { key: "k", main: 1540, canvas: 1540, manual: true });
    expect(whole.width).toBe(1540);
    expect(layoutWidth(whole, { key: "k", main: 1540, canvas: 1180, manual: true })).toBe(whole);
    // Another window size, map or level starts again.
    expect(layoutWidth(whole, { key: "k", main: 1000, canvas: 640, manual: true }).width).toBe(640);
    expect(layoutWidth(whole, { key: "l", main: 1540, canvas: 1180, manual: true }).width).toBe(
      1180,
    );
  });
});

describe("P1-3 and P2-1: the agent's path has a strip of its own", () => {
  it("stands between the map and the legend, not over the map", () => {
    const { container } = tab({});
    const root = container.querySelector(".lm-root")!;
    const strip = root.querySelector(".lm-path-strip")!;
    expect(root.querySelector(".lm-viewport .lm-path-box")).toBeNull();
    expect(strip.querySelector(".lm-path-box")!.textContent).toContain("Claude Code #14 path");
    expect(strip.previousElementSibling).toBe(root.querySelector(".lm-main"));
    expect(strip.nextElementSibling).toBe(root.querySelector(".lm-legend"));
    expect(rule(".lm-path-box")).not.toContain("position: absolute");
  });

  it("gives its strip back when the path is hidden", () => {
    const { container } = tab({ toggles: { path: false, checks: true, decisions: true } });
    expect(container.querySelector(".lm-path-strip")).toBeNull();
  });

  it("never moves a box as the path appears or goes", () => {
    const toggles = { checks: true, decisions: true };
    withCanvas({ "lm-main": { w: 1540, h: 752 }, "lm-viewport": { w: 1540, h: 752 } }, () => {
      const { show } = tab({ ...QUIET, toggles: { path: true, ...toggles } });
      const before = boxes();
      show({ ...QUIET, toggles: { path: false, ...toggles } });
      resize({ "lm-main": { w: 1540, h: 800 }, "lm-viewport": { w: 1540, h: 800 } });
      expect(boxes()).toEqual(before);
    });
  });

  it("shows no scroll bar beside a map whose boxes are all in view", () => {
    withCanvas({ "lm-main": { w: 1540, h: 780 }, "lm-viewport": { w: 1540, h: 780 } }, () => {
      tab(QUIET);
      const lowest = Math.max(
        ...[...document.querySelectorAll<HTMLElement>("button[data-node]")].map(
          (el) => parseFloat(el.style.top) + parseFloat(el.style.minHeight),
        ),
      );
      const { y, zoom } = transform();
      expect(y + lowest * zoom).toBeLessThanOrEqual(780);
      expect(document.querySelector(".lm-scrollbar-y")).toBeNull();
    });
  });

  it("shows none for a few px either: every box is in view, or the map scrolls (G8-DESIGN-8 P2-11)", () => {
    const at = (h: number) => {
      let seen = { top: 0, bottom: 0, moved: 0, bar: false };
      withCanvas({ "lm-main": { w: 1240, h }, "lm-viewport": { w: 1240, h } }, () => {
        const { container } = tab(QUIET);
        // The boxes, and the frames of the folders open around them.
        const drawn = [
          ...container.querySelectorAll<HTMLElement>("button[data-node], [data-group]"),
        ];
        const { y, zoom } = transform();
        const edge = ({ style }: HTMLElement) =>
          parseFloat(style.top) + parseFloat(style.minHeight || style.height);
        seen = {
          top: y + Math.min(...drawn.map((el) => parseFloat(el.style.top))) * zoom,
          bottom: y + Math.max(...drawn.map(edge)) * zoom,
          moved: y,
          bar: container.querySelector(".lm-scrollbar-y") !== null,
        };
      });
      return seen;
    };
    // How far down the map goes where no room is left over to spread its layers.
    const small = at(600);
    const low = Math.ceil(small.bottom - small.moved);
    // With room for its boxes, and for a few px less than that, there is none and no box is cut.
    for (const h of [low + 14, low + 8, low + 1, low - 6, low - 12]) {
      const { top, bottom, bar } = at(h);
      expect({ h, bar, cut: top < 0 || bottom > h }).toEqual({ h, bar: false, cut: false });
    }
    // A map that cannot show its boxes whole scrolls.
    for (const h of [low - 40, low - 80]) expect({ h, bar: at(h).bar }).toEqual({ h, bar: true });
  });

  it("counts a map as whole up to the empty room over its highest box, never past it", () => {
    const layout = { nodes: [{ y: 28 }], groups: [] } as unknown as Parameters<typeof fitDown>[0];
    expect(fitDown(layout, 500, 1, 504)).toEqual({ fits: true, up: 0 });
    expect(fitDown(layout, 500, 1, 494)).toEqual({ fits: true, up: 10 });
    expect(fitDown(layout, 500, 1, 484)).toEqual({ fits: true, up: 20 });
    expect(fitDown(layout, 500, 1, 483).fits).toBe(false);
    // Half as large, half the room over it.
    expect(fitDown(layout, 500, 0.5, 244)).toEqual({ fits: true, up: 10 });
    expect(fitDown(layout, 500, 0.5, 243).fits).toBe(false);
  });

  it("shows one where a box is below the canvas, down to the canvas's edge", () => {
    withCanvas({ "lm-main": { w: 1540, h: 500 }, "lm-viewport": { w: 1540, h: 500 } }, () => {
      tab({ graph: ledgerSuiteGraph(), ...QUIET, overlays: richOverlays() });
      expect(document.querySelector(".lm-scrollbar-y")).not.toBeNull();
      expect(rule(".lm-scrollbar")).toContain("bottom: 2px");
    });
  });
});

/** The strict crossings of the drawn lines of the mini map, by pair. */
function crossedLines(container: HTMLElement): string[] {
  const points = (d: string) => {
    const out: [number, number][] = [];
    let at: [number, number] = [0, 0];
    for (const [, cmd, args] of d.matchAll(/([MLHVQC])([^MLHVQC]*)/g)) {
      const v = (args!.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
      const from = at;
      at = cmd === "H" ? [v[0]!, at[1]] : cmd === "V" ? [at[0], v[0]!] : [v.at(-2)!, v.at(-1)!];
      if (cmd === "C")
        for (let i = 1; i < 24; i++) {
          const t = i / 24;
          const u = 1 - t;
          const mix = (k: 0 | 1) =>
            u ** 3 * from[k] + 3 * u * u * t * v[k]! + 3 * u * t * t * v[k + 2]! + t ** 3 * at[k];
          out.push([mix(0), mix(1)]);
        }
      out.push(at);
    }
    return out;
  };
  const lines = [...container.querySelectorAll<SVGPathElement>("path[data-edge]")].map((p) => ({
    edge: p.dataset.edge!,
    at: points(p.getAttribute("d")!),
  }));
  const side = (p: number[], q: number[], r: number[]) =>
    (q[0]! - p[0]!) * (r[1]! - p[1]!) - (q[1]! - p[1]!) * (r[0]! - p[0]!);
  const out: string[] = [];
  lines.forEach((a, i) =>
    lines.slice(i + 1).forEach((b) => {
      for (let m = 1; m < a.at.length; m++)
        for (let n = 1; n < b.at.length; n++) {
          const [p, q, r, s] = [a.at[m - 1]!, a.at[m]!, b.at[n - 1]!, b.at[n]!];
          if (side(p, q, r) * side(p, q, s) < 0 && side(r, s, p) * side(r, s, q) < 0) {
            out.push(`${a.edge} x ${b.edge}`);
            return;
          }
        }
    }),
  );
  return out;
}

/** The repository of the hover, confidence and Run scenes: three modules over two. */
function shopGraph(): FlowGraph {
  const node = (name: string) =>
    makeNode({ id: `m:src/${name}/`, level: "module", path: `src/${name}`, name, files: 1 });
  const edge = (from: string, to: string) => ({
    from: `m:src/${from}/`,
    to: `m:src/${to}/`,
    kinds: ["import" as const],
    count: 1,
    typeOnly: false,
    cfg: false,
  });
  return {
    ...expenseModulesGraph(),
    nodes: [
      ...["checkout", "commands", "generated", "util", "budget"].map(node),
      makeNode({ id: "t:test/", level: "tests", path: "test", name: "test", files: 1 }),
    ],
    edges: [edge("checkout", "util"), edge("commands", "budget")],
    entries: [],
    layers: {
      "m:src/checkout/": 0,
      "m:src/commands/": 0,
      "m:src/generated/": 0,
      "m:src/util/": 1,
      "m:src/budget/": 1,
    },
  };
}

describe("P2-2: no two lines of the sidebar's map cross where another side avoids it", () => {
  for (const width of [220, 240, 260, 280, 300]) {
    for (const height of [126, 206, 260]) {
      it(`draws checkout → util and commands → budget apart at ${width} by ${height} px`, () => {
        loadMapCatalog("en");
        const { container } = render(
          <MiniMap
            workspace="ws"
            graph={shopGraph()}
            overlays={null}
            width={width}
            height={height}
            fit
          />,
        );
        expect(container.querySelectorAll("path[data-edge]")).toHaveLength(2);
        expect(crossedLines(container)).toEqual([]);
      });
    }
  }

  // Round 2, impact-*: with every line on the right, `commands → report` and `commands → core` ran
  // across `budget → core` and `budget → io`.
  it.each([220, 240, 260, 280, 300, 320])(
    "draws the lines of commands and of budget apart at %i px",
    (width) => {
      loadMapCatalog("en");
      const names = ["bin", "commands", "budget", "report", "core", "io"];
      const edges = [
        ["bin", "commands"],
        ...["budget", "report", "core", "io"].map((to) => ["commands", to]),
        ...["core", "io"].map((to) => ["budget", to]),
        ["report", "core"],
        ["core", "io"],
      ];
      const graph: FlowGraph = {
        ...shopGraph(),
        nodes: [
          ...names.map((name) => makeNode({ id: name, level: "module", path: name, name })),
          makeNode({ id: "t:test/", level: "tests", path: "test", name: "test", files: 1 }),
        ],
        edges: edges.map(([from, to]) => ({
          from: from!,
          to: to!,
          kinds: ["import"],
          count: 1,
          typeOnly: false,
          cfg: false,
        })),
        layers: Object.fromEntries(names.map((name, layer) => [name, layer])),
      };
      const { container } = render(
        <MiniMap workspace="ws" graph={graph} overlays={null} width={width} height={206} fit />,
      );
      expect(container.querySelectorAll("path[data-edge]")).toHaveLength(edges.length);
      expect(crossedLines(container)).toEqual([]);
    },
  );

  it("runs each line down the side its target is on", () => {
    loadMapCatalog("en");
    const { container } = render(
      <MiniMap workspace="ws" graph={shopGraph()} overlays={null} width={240} height={206} fit />,
    );
    const line = (edge: string) =>
      container.querySelector<SVGPathElement>(`path[data-edge="${edge}"]`)!.getAttribute("d")!;
    const box = container.querySelector<HTMLElement>('[data-node="m:src/generated/"]')!;
    const left = parseFloat(box.style.left);
    const right = left + parseFloat(box.style.width);
    const xs = (d: string) => [...d.matchAll(/[L] ?(-?[\d.]+) -?[\d.]+/g)].map((m) => Number(m[1]));
    expect(Math.min(...xs(line("m:src/checkout/->m:src/util/")))).toBeLessThan(left);
    expect(Math.max(...xs(line("m:src/commands/->m:src/budget/")))).toBeGreaterThan(right);
  });
});

describe("P2-4 and P2-5: the sidebar's caption and the arrowheads of the agent's path", () => {
  it("marks the caption with the agent of the newest edit", () => {
    loadMapCatalog("en");
    const { container } = render(
      <MapViewPage
        language="en"
        state={{
          now: 0,
          workspace: { id: "ws", root: "/tmp/shop", name: "shop", seq: 1 },
          graph: shopGraph(),
          overlays: {
            ...richOverlays(),
            editing: [
              { node: "m:src/checkout/", tool: "claude-code", at: 1_000 },
              { node: "m:src/util/", tool: "codex", at: 5_000 },
            ],
          },
          line: { code: "map.view.editing", args: { editing: "util" }, text: "Editing util" },
        }}
        api={makeApi()}
        subscribe={makeBus().subscribe}
      />,
    );
    expect(container.querySelector(".lm-mini-cap .lm-mark")!.className).toContain("lm-a-codex");
  });

  it("draws arrowheads of one size, however wide the line", () => {
    loadMapCatalog("en");
    const { container } = render(
      <MiniMap workspace="ws" graph={shopGraph()} overlays={richOverlays()} width={240} />,
    );
    const markers = [...container.querySelectorAll("marker")];
    expect(markers).toHaveLength(2);
    for (const marker of markers) {
      expect(marker.getAttribute("markerUnits")).toBe("userSpaceOnUse");
      // Half of the least gap between two rows (16 px) at most.
      expect(Number(marker.getAttribute("markerHeight"))).toBeLessThanOrEqual(8);
    }
  });
});

describe("K6-1 and the word for an agent's edit in Korean", () => {
  const ko = catalog("ko");

  it("writes the line of a Run as a sentence, with no dot to break at", () => {
    loadMapCatalog("ko");
    const line = tc({
      code: "flow.overlay.runEditing",
      args: { run: 1, tool: "Claude Code", path: "rollover.mjs" },
      text: "Run #1: Claude Code editing rollover.mjs",
    });
    expect(line.replace(/\u00a0/g, " ")).toBe("격리 실행 #1: Claude Code가 rollover.mjs 수정 중");
  });

  it("says 수정 for it everywhere, and never 나 or 사용자 for the person", () => {
    for (const [key, text] of Object.entries(ko)) {
      expect(text, key).not.toContain("편집");
      expect(text, key).not.toMatch(/사용자|(^|\s)(나|내|내가)(\s|$)/);
    }
    expect(ko["map.tool.person"]).toBe("직접");
  });
});

describe("P2-6: one column of boxes keeps its gaps under the height of a box", () => {
  /** `count` modules, each using the next: no two fit one row of a narrow map. */
  const chain = (count: number): FlowGraph => {
    const base = expenseModulesGraph();
    const names = ["cli", "commands", "budget", "io"].slice(0, count);
    return {
      ...base,
      nodes: names.map((name) =>
        makeNode({ id: `m:${name}/`, level: "module", name, path: name, parent: null }),
      ),
      edges: names.slice(1).map((name, i) => ({
        from: `m:${names[i]!}/`,
        to: `m:${name}/`,
        kinds: ["import" as const],
        count: 1,
        typeOnly: false,
        cfg: false,
      })),
      layers: Object.fromEntries(names.map((name, i) => [`m:${name}/`, i])),
    };
  };
  const gaps = (graph: FlowGraph, height: number) => {
    const nodes = [...computeFullLayout(graph, { width: 640, height }).nodes].sort(
      (a, b) => a.y - b.y,
    );
    return nodes.slice(1).map((n, i) => n.y - (nodes[i]!.y + nodes[i]!.h));
  };

  it("spreads a column less than the rows of a wider map, whatever the canvas is tall", () => {
    for (const height of [0, 500, 900, 1600]) {
      for (const gap of gaps(chain(4), height)) {
        expect(gap, `${height} px`).toBeGreaterThanOrEqual(40);
        expect(gap, `${height} px`).toBeLessThanOrEqual(58);
      }
    }
  });
});

describe("P2-7: a step of the trail leads to its box", () => {
  it("is a button that brings the box into view, holds the view there and focuses the box", () => {
    withCanvas({ "lm-main": { w: 700, h: 300 }, "lm-viewport": { w: 700, h: 300 } }, () => {
      const { container } = tab(QUIET);
      const steps = [...container.querySelectorAll<HTMLButtonElement>(".lm-path-step")];
      expect(steps.length).toBeGreaterThan(1);
      const seen = new Set<string>();
      for (const step of steps) {
        act(() => step.click());
        const box = document.activeElement as HTMLElement;
        const name = step.textContent!;
        expect(box.dataset.node, name).toBeDefined();
        seen.add(box.dataset.node!);
        const { x, y, zoom } = transform();
        const top = y + parseFloat(box.style.top) * zoom;
        const left = x + parseFloat(box.style.left) * zoom;
        expect(top, name).toBeGreaterThanOrEqual(0);
        expect(top + parseFloat(box.style.minHeight) * zoom, name).toBeLessThanOrEqual(300);
        expect(left, name).toBeGreaterThanOrEqual(0);
        expect(left + parseFloat(box.style.width) * zoom, name).toBeLessThanOrEqual(700);
      }
      expect([...seen]).toEqual([...new Set(richOverlays().path!.nodes)]);
    });
  });

  it("leaves a step whose box is not drawn as text", () => {
    const overlays = richOverlays();
    const { container } = tab({
      overlays: { ...overlays, path: { ...overlays.path!, nodes: ["m:gone/", "m:src/budget/"] } },
    });
    expect(container.querySelectorAll(".lm-path-box .lm-pstep-inline")).toHaveLength(2);
    expect(container.querySelectorAll(".lm-path-step")).toHaveLength(1);
  });
});

describe("P2-8 to P2-11: the side panel and the tests box", () => {
  const panel = (language: "en" | "ko" = "en", result = budgetNodeResult()) => {
    loadMapCatalog(language);
    return render(
      <MapTabPage
        language={language}
        state={makeTabState({ selected: "m:src/budget/", node: result })}
        api={makeApi()}
        subscribe={makeBus().subscribe}
      />,
    ).container;
  };

  it("P2-8: names the highlight apart from the Impact page, on one wrapping line of buttons", () => {
    const actions = panel().querySelector(".lm-p-actions")!;
    expect([...actions.querySelectorAll("button")].map((b) => b.textContent)).toContain(
      "Highlight impact",
    );
    expect(rule(".lm-p-actions")).toContain("flex-wrap: wrap");
    // As wide as their text, and close enough for the Korean ones to stay on one line.
    expect(rule(".lm-p-actions > .lm-btn")).toBe(
      "\n.lm-p-actions > .lm-btn {\n  padding-inline: 6px;\n",
    );
  });

  it("P2-9: stands the ring of a check on the middle of its line", () => {
    const row = panel().querySelector(".lm-p-check")!;
    expect(row.querySelector(".codicon")).not.toBeNull();
    expect(row.querySelector("span:not(.codicon)")!.textContent!.length).toBeGreaterThan(3);
    expect(rule(".lm-p-check")).toContain("align-items: center");
  });

  const step = (id: number, code: string | null, args: Record<string, unknown>, text: string) =>
    ({
      ...budgetNodeResult().why.steps[0]!,
      id,
      kind: "progress",
      text,
      textCode: code ? { code, args, text } : null,
    }) as FlowNodeResult["why"]["steps"][number];

  it("P2-10: leaves out what the agent changed in another module", () => {
    const result = budgetNodeResult();
    result.why.steps = [
      step(
        1,
        "steps.editing",
        { module: "src/storage", count: 1 },
        "Changing src/storage (1 file)",
      ),
      step(2, "steps.editing.root", { count: 2 }, "Changing the project root (2 files)"),
      step(3, null, {}, "Keep the month key in local time"),
      step(4, "steps.editing", { module: "src/budget", count: 1 }, "Changing src/budget (1 file)"),
    ];
    const text = panel("en", result).textContent!;
    expect(text).not.toContain("src/storage");
    expect(text).not.toContain("project root");
    expect(text).toContain("Keep the month key in local time");
    expect(text).toContain("Changing src/budget (1 file)");
    // In Korean, as one says it: the module, then what happens to it.
    const steps = JSON.parse(
      readFileSync("extension/webview/l10n/steps.ko.json", "utf8"),
    ) as Record<string, string>;
    setCatalog("ko", steps, {});
    expect(tc(result.why.steps[3]!.textCode!)).toBe("src/budget 수정 중 (파일 1개)");
    expect(tc(result.why.steps[1]!.textCode!)).toBe("프로젝트 루트 수정 중 (파일 2개)");
  });

  it("P2-10: says that nothing explains the box when only other modules' steps are there", () => {
    const result = budgetNodeResult();
    result.why = {
      episodes: [],
      decisions: [],
      steps: [step(1, "steps.editing", { module: "src/io", count: 1 }, "Changing src/io (1 file)")],
    } as FlowNodeResult["why"];
    expect(panel("en", result).textContent).toContain(catalog("en")["map.panel.noWhy"]);
  });

  it("P2-10: knows a module by its files, a file by its folder, a folder by what it holds", () => {
    const about = (level: string, path: string, files: string[], module: string) =>
      stepIsAbout(step(1, "steps.editing", { module, count: 1 }, ""), {
        node: makeNode({ id: "x", name: "x", level: level as "file", path }),
        files,
      });
    expect(about("file", "src/budget/limits.ts", [], "src/budget")).toBe(true);
    expect(about("file", "src/budget/limits.ts", [], "src")).toBe(false);
    expect(about("module", "src/a", ["src/a/x.ts", "src/a/deep/y.ts"], "src/a/deep")).toBe(true);
    expect(about("module", "src/a", ["src/a/x.ts"], "src/a/deep")).toBe(false);
    expect(about("folder", "src", [], "src/a")).toBe(true);
    expect(about("cluster", "src", [], "source/a")).toBe(false);
  });

  it("P2-11: says what the tests cover in one weight, for a box and for a count", () => {
    const { container } = tab({});
    const covers = () =>
      [...container.querySelectorAll(".lm-node-status")].find((s) =>
        s.textContent!.startsWith("Covers"),
      )!;
    expect(covers().className).toBe("lm-node-status lm-muted");
    expect(css).not.toContain("lm-node-covers");
  });
});

describe("P2-12: the index state, search and zoom stand at the end of the toolbar in every state", () => {
  it("is one unit pushed to the end of its line", () => {
    const { container } = tab({});
    const unit = container.querySelector(".lm-tools > .lm-tools-right")!;
    for (const part of [".lm-info-btn", ".lm-find-wrap", ".lm-zoom-group"])
      expect(unit.querySelector(part), part).not.toBeNull();
    expect(rule(".lm-tools-right")).toContain("margin-inline-start: auto");
    expect(rule(".lm-tools-right")).toContain("justify-content: flex-end");
    // Its least width is that of its parts with the narrowest search box, so it stays on the first
    // line as long as that fits.
    expect(rule(".lm-tools-right")).toContain("flex: 1 1 min-content");
    expect(rule(".lm-tools-end")).toContain("width: 212px");
  });

  it("has the search box there while the project is read for the first time", () => {
    const graph = { ...expenseModulesGraph(), nodes: [], edges: [], layers: {} };
    const { container } = tab({ graph: { ...graph, indexing: { done: 0, total: 0 } } });
    expect(container.querySelector(".lm-tools-right .lm-find-wrap")).not.toBeNull();
    expect(container.querySelector(".lm-info-btn")).toBeNull();
  });
});

describe("S11: `Show external` and the mark `new`", () => {
  const menu = (container: HTMLElement) =>
    container.querySelector<HTMLButtonElement>('.lm-tools button[aria-haspopup="menu"]')!;
  const item = (container: HTMLElement) =>
    container.querySelector<HTMLButtonElement>('[role="menuitemcheckbox"]');

  it("offers Show external in the toolbar's menu and sends it", () => {
    const api = makeApi();
    loadMapCatalog("en");
    const { container } = render(
      <MapTabPage
        language="en"
        state={makeTabState({})}
        api={api}
        subscribe={makeBus().subscribe}
      />,
    );
    expect(item(container)).toBeNull();
    act(() => menu(container).click());
    expect(item(container)!.textContent).toBe("Show external");
    expect(item(container)!.getAttribute("aria-checked")).toBe("false");
    expect(document.activeElement).toBe(item(container));
    act(() => item(container)!.click());
    expect(api.posted).toContainEqual({ type: "mapOptions", external: true });
    // Closed again, the focus back on its button, and the choice kept.
    expect(item(container)).toBeNull();
    expect(document.activeElement).toBe(menu(container));
    act(() => menu(container).click());
    expect(item(container)!.getAttribute("aria-checked")).toBe("true");
    fireEvent.keyDown(item(container)!, { key: "Escape" });
    expect(item(container)).toBeNull();
    act(() => menu(container).click());
    act(() => item(container)!.click());
    expect(api.posted.at(-1)).toEqual({ type: "mapOptions", external: false });
  });

  it("knows a map that shows external nodes already", () => {
    const graph = expenseModulesGraph();
    const { container } = tab({
      graph: {
        ...graph,
        nodes: [
          ...graph.nodes,
          makeNode({ id: "x:npm:yargs", level: "external", name: "npm:yargs", files: 0 }),
        ],
      },
    });
    act(() => menu(container).click());
    expect(item(container)!.getAttribute("aria-checked")).toBe("true");
  });

  it("draws a package as one line, counts no package as covered, and says who uses it", () => {
    const graph = expenseModulesGraph();
    const pack = makeNode({ id: "x:npm:yargs", level: "external", name: "npm:yargs", files: 0 });
    const line = { ...graph.edges[0]!, to: pack.id };
    const tests = graph.nodes.find((n) => n.level === "tests")!;
    const withPack: FlowGraph = {
      ...graph,
      nodes: [...graph.nodes, pack],
      edges: [...graph.edges, { ...line, from: "m:src/commands/" }, { ...line, from: tests.id }],
      layers: { ...graph.layers, [pack.id]: 2 },
    };
    const covers = (g: FlowGraph) => {
      const { container, unmount } = tab({ graph: g, selected: null, node: null });
      const text = container.querySelector(`[data-node="${tests.id}"]`)!.textContent;
      unmount();
      return text;
    };
    expect(covers(withPack)).toBe(covers(graph));
    const placed = computeFullLayout(withPack, { width: 1180 }).nodes;
    expect(placed.find((n) => n.node.id === pack.id)!.h).toBe(40);

    const { container } = tab({
      graph: withPack,
      selected: pack.id,
      node: {
        ...budgetNodeResult(),
        node: pack,
        importers: ["m:src/commands/"],
        imports: [],
        overlays: [],
      },
    });
    const panel = container.querySelector("aside")!;
    expect(panel.textContent).toBe("npm:yargsExternal · used by commands");
    expect(panel.querySelector("section")).toBeNull();
  });

  const changedNew = (more: Partial<MapTabState["overlays"]> = {}) => ({
    ...richOverlays(),
    editing: [],
    reading: [],
    checks: [],
    runs: [],
    changed: [
      {
        node: "m:src/budget/",
        text: {
          code: "map.changed.new",
          args: { added: 52, removed: 0 },
          text: "new · +52 −0",
        },
      },
    ],
    ...more,
  });
  const budget = (container: HTMLElement) =>
    container.querySelector<HTMLElement>('[data-node="m:src/budget/"]')!;

  it("says `new` on the status line of a box with a new file", () => {
    const { container } = tab({ overlays: changedNew() });
    expect(budget(container).querySelector(".lm-node-status")!.textContent).toBe("new · +52 −0");
    expect(budget(container).querySelector(".lm-node-right")!.textContent).toBe("2 files");
    expect(budget(container).getAttribute("aria-label")).toContain("new");
  });

  // The words a person reads: a separator the CSS adds is not among them, and one that depends on
  // an element before it was missing beside the count, which is a text (round 2, "2 filesnew").
  it.each([
    ["en", "2 files · new"],
    ["ko", "파일 2개 · 신규"],
  ] as const)(
    "says it beside the file count while the box says what an agent does there (%s)",
    (language, said) => {
      const { container } = tab(
        {
          overlays: changedNew({
            reading: [
              { node: "m:src/budget/", tool: "claude-code", at: 0, path: "src/budget/a.ts" },
            ],
          }),
        },
        language,
      );
      expect(budget(container).querySelector(".lm-node-right")!.textContent).toBe(said);
    },
  );
});

describe("N4: every text of the map is used", () => {
  it("has no key that no code names", () => {
    // The files that can name one: the map's pages, those that show parts of it, and its host side.
    const code = [
      ...["extension/webview/map", "extension/webview/session", "extension/webview/impact"].flatMap(
        (dir) => readdirSync(dir).map((file) => join(dir, file)),
      ),
      "extension/webview/App.tsx",
      "host/src/flow/codes.rs",
      ...["mapLimit", "mapView", "mapPanel", "tools", "window/journal"].map(
        (f) => `extension/src/${f}.ts`,
      ),
    ]
      .filter(
        (file) =>
          /\.(tsx?|rs)$/.test(file) && !/\.test\.|[fF]ixture/.test(file) && existsSync(file),
      )
      .map((file) => readFileSync(file, "utf8"))
      .join("\n");
    const unused = Object.keys(catalog("en"))
      .map((key) => key.replace(/#.*/, ""))
      .filter((key) => !code.includes(key));
    // Keys a page builds from a value: `map.kind.<level>` and the like.
    const built = [...code.matchAll(/`((?:map|flow)\.[\w.]*)\$\{/g)].map((m) => m[1]!);
    expect(unused.filter((key) => !built.some((prefix) => key.startsWith(prefix)))).toEqual([]);
  });
});
