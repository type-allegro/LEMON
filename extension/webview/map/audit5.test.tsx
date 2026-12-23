// @vitest-environment jsdom
// The Project Map after the fifth design audit (G8-DESIGN-5, docs/extension.md section 12): the
// first view stays legible (92% at least, the rest scrolls), the agent's repeated path is folded,
// the toolbar keeps its zoom buttons beside the search box, and every count, time and caption on
// the map agrees.
import { readFileSync } from "node:fs";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ChangeEdit, ChangeFile } from "../../src/shared/changes";
import { mapFileCount } from "../../src/shared/mapSummary";
import type { MapTabState } from "../../src/shared/messages";
import { computeFullLayout, FIRST_VIEW_MIN_ZOOM } from "./layout";
import { MapTabPage } from "./MapTabPage";
import { changesInWindow, foldPath, formatReadAge } from "./overlays";
import {
  budgetNodeResult,
  ledgerSuiteGraph,
  loadMapCatalog,
  makeApi,
  makeBus,
  makeTabState,
  NOW,
  richOverlays,
} from "./testFixtures";

afterEach(cleanup);

const css = readFileSync("extension/webview/map/map.css", "utf8");
/** The declarations of the first rule of `selector` in map.css. */
const rule = (selector: string) => {
  const at = css.indexOf(`\n${selector} {`);
  expect(at, selector).toBeGreaterThan(-1);
  return css.slice(at, css.indexOf("}", at));
};
/** The font size of a rule, in px of a 13 px editor font. */
const fontPx = (selector: string) => {
  const m = /font-size: calc\(var\(--vscode-font-size, 13px\) \* (\d+) \/ 13\)/.exec(
    rule(selector),
  );
  expect(m, selector).not.toBeNull();
  return Number(m![1]);
};

function renderTab(overrides: Partial<MapTabState> = {}, language: "en" | "ko" = "en") {
  loadMapCatalog(language);
  return render(
    <MapTabPage
      language={language}
      state={makeTabState(overrides)}
      api={makeApi()}
      subscribe={makeBus().subscribe}
    />,
  );
}

/** Gives the canvas and the main area a size in jsdom, which has no layout, while `body` runs. */
function withCanvas(sizes: Record<string, { w: number; h: number }>, body: () => void) {
  const size = (el: Element) =>
    Object.entries(sizes).find(([cls]) => el.classList.contains(cls))?.[1] ?? { w: 0, h: 0 };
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
    body();
  } finally {
    Object.defineProperty(Element.prototype, "clientWidth", width);
    Object.defineProperty(Element.prototype, "clientHeight", height);
  }
}

/** The pan and zoom of the stage. */
function transform() {
  // jsdom writes translate(x) for translate(x, 0).
  const m = /translate\((-?[\d.]+)px(?:, (-?[\d.]+)px)?\) scale\(([\d.]+)\)/.exec(
    document.querySelector<HTMLElement>(".lm-stage")!.style.transform,
  )!;
  return { x: Number(m[1]), y: Number(m[2] ?? 0), zoom: Number(m[3]) };
}

describe("N5-P1-3: the first view keeps every title and line at 11 px or more", () => {
  it("zooms out no further than 92%, and the canvas draws no text under 12 px", () => {
    // The 12 px lines of a box at the smallest zoom: 11 px or more (13 px titles stay larger).
    expect(12 * FIRST_VIEW_MIN_ZOOM).toBeGreaterThanOrEqual(11);
    expect(FIRST_VIEW_MIN_ZOOM).toBeLessThanOrEqual(0.92);
    for (const selector of [
      ".lm-node",
      ".lm-node-status",
      ".lm-node-right",
      ".lm-elabel",
      ".lm-group-label",
      ".lm-group-note",
      ".lm-unreached-bar",
      ".lm-pstep",
      ".lm-stage .lm-mark",
    ])
      expect(fontPx(selector), selector).toBeGreaterThanOrEqual(12);
    expect(css).toMatch(
      /\.lm-stage \.lm-chip,\n\.lm-stage \.lm-src \{\n\s*font-size: calc\(var\(--vscode-font-size, 13px\) \* 12 \/ 13\)/,
    );
    expect(fontPx(".lm-node-name")).toBe(13);
  });

  it("lays the map of the map-clusters scene to the canvas's width, so it opens at 92% or more", () => {
    // The canvas beside the side panel in a window of 1600 px.
    const layout = computeFullLayout(ledgerSuiteGraph(), { width: 1182, height: 781 });
    expect(layout.width * FIRST_VIEW_MIN_ZOOM).toBeLessThanOrEqual(1182);
    // The clusters use the canvas's width: the map reaches its right side, the lane of Other
    // files at its right edge.
    const right = Math.max(...layout.nodes.map((n) => n.x + n.w));
    expect(right).toBeGreaterThan(1182 - 36 - 10);
  });

  // The canvas over the strip of the agent's path (G8-DESIGN-7 P1-3), beside the side panel.
  const SIZES = { "lm-main": { w: 1540, h: 752 }, "lm-viewport": { w: 1180, h: 752 } };
  /** Where the lowest box or group of the map ends, with the 12 px of room under it. */
  const mapBottom = () =>
    12 +
    Math.max(
      ...[...document.querySelectorAll<HTMLElement>("button[data-node]")].map(
        (el) => parseFloat(el.style.top) + parseFloat(el.style.minHeight),
      ),
      ...[...document.querySelectorAll<HTMLElement>("[data-group]")].map(
        (el) => parseFloat(el.style.top) + parseFloat(el.style.height),
      ),
    );

  it("scrolls the canvas with the wheel where the map is taller than it, and zooms with Ctrl", () => {
    withCanvas(SIZES, () => {
      renderTab({
        graph: ledgerSuiteGraph(),
        selected: null,
        node: null,
        overlays: richOverlays(),
      });
      const opened = transform();
      expect(opened.zoom).toBe(FIRST_VIEW_MIN_ZOOM);
      expect(opened.y).toBe(0);
      const viewport = document.querySelector(".lm-viewport")!;
      fireEvent.wheel(viewport, { deltaY: 120 });
      expect(transform()).toEqual({ ...opened, y: -120 });
      // Never past the bottom of the map: the canvas ends at its lowest box.
      fireEvent.wheel(viewport, { deltaY: 100_000 });
      expect(transform().y).toBe(Math.round(752 - mapBottom() * opened.zoom));
      fireEvent.wheel(viewport, { deltaY: -100_000 });
      expect(transform().y).toBe(0);
      // With Ctrl (and a trackpad's pinch) the wheel zooms.
      fireEvent.wheel(viewport, { deltaY: -100, ctrlKey: true });
      expect(transform().zoom).toBeCloseTo(FIRST_VIEW_MIN_ZOOM + 0.1, 5);
    });
  });

  it("leaves a map that fits the canvas where it is under the wheel", () => {
    withCanvas({ "lm-main": { w: 1540, h: 1400 }, "lm-viewport": { w: 1180, h: 1400 } }, () => {
      renderTab({ selected: null, node: null });
      const opened = transform();
      fireEvent.wheel(document.querySelector(".lm-viewport")!, { deltaY: 300 });
      fireEvent.wheel(document.querySelector(".lm-viewport")!, { deltaY: 300, shiftKey: true });
      expect(transform()).toEqual(opened);
      expect(document.querySelector(".lm-scrollbar")).toBeNull();
    });
  });

  it("shows a scroll bar as long as the share of the map in view", () => {
    withCanvas(SIZES, () => {
      renderTab({
        graph: ledgerSuiteGraph(),
        selected: null,
        node: null,
        overlays: richOverlays(),
      });
      const bar = document.querySelector<HTMLElement>(".lm-scrollbar-y")!;
      expect(bar.getAttribute("aria-hidden")).toBe("true");
      // Down to the canvas's edge: the path's strip is under the canvas, not over it.
      expect(rule(".lm-scrollbar")).toContain("bottom: 2px");
      const thumb = bar.querySelector<HTMLElement>(".lm-scrollbar-thumb")!;
      const mapH = mapBottom() * transform().zoom;
      const room = 752;
      expect(parseFloat(thumb.style.height)).toBe(Math.round(((room - 4) * room) / mapH));
      expect(parseFloat(thumb.style.top)).toBe(0);
      // No bar across: the map is no wider than the canvas.
      expect(document.querySelector(".lm-scrollbar-x")).toBeNull();
      expect(rule(".lm-scrollbar-thumb")).toContain("var(--vscode-scrollbarSlider-background");
    });
  });

  it("scrolls a box reached from the keyboard into the canvas", () => {
    withCanvas(SIZES, () => {
      renderTab({
        graph: ledgerSuiteGraph(),
        selected: null,
        node: null,
        overlays: richOverlays(),
      });
      const box = document.querySelector<HTMLButtonElement>('button[data-node="c:~smaller/"]')!;
      const top = parseFloat(box.style.top);
      const h = parseFloat(box.style.minHeight);
      const before = transform();
      expect(before.y + (top + h) * before.zoom).toBeGreaterThan(752);
      fireEvent.focus(box);
      const after = transform();
      expect(after.y + (top + h) * after.zoom).toBeLessThanOrEqual(752);
      expect(after.y + top * after.zoom).toBeGreaterThanOrEqual(0);
    });
  });
});

describe("N5-P2-10: the index state says how long ago in whole seconds and minutes", () => {
  it("says just now within 10 s, then whole seconds, minutes and hours", () => {
    loadMapCatalog("en");
    expect(formatReadAge(NOW - 100, NOW)).toBe("just now");
    expect(formatReadAge(NOW - 2_700, NOW)).toBe("just now");
    expect(formatReadAge(NOW - 9_999, NOW)).toBe("just now");
    expect(formatReadAge(NOW - 12_600, NOW)).toBe("12 s ago");
    expect(formatReadAge(NOW - 95_000, NOW)).toBe("1 min ago");
    expect(formatReadAge(NOW - 2 * 3_600_000, NOW)).toBe("2 h ago");
    loadMapCatalog("ko");
    expect(formatReadAge(NOW - 1_400, NOW)).toBe("방금");
  });

  it("writes it in the toolbar without tenths, in English and Korean", () => {
    const graph = { ...makeTabState().graph, read: NOW - 2_700 };
    renderTab({ graph });
    const info = document.querySelector(".lm-info-btn")!.textContent!;
    expect(info).toBe("31 files · read just now");
    expect(info).not.toMatch(/\d\.\d/);
    cleanup();
    renderTab({ graph }, "ko");
    expect(document.querySelector(".lm-info-btn")!.textContent).toBe("파일 31개 · 방금 읽음");
  });
});

describe("N5-P2-11: the agent's repeated path is folded", () => {
  it("folds a stretch walked again and again in a row into one run with how many times", () => {
    expect(
      foldPath([
        "core",
        "report",
        "storage",
        "core",
        "report",
        "storage",
        "core",
        "report",
        "storage",
      ]),
    ).toEqual([
      {
        steps: [
          { node: "core", number: 1 },
          { node: "report", number: 2 },
          { node: "storage", number: 3 },
        ],
        times: 3,
      },
    ]);
    // Steps around a repeated stretch keep their own numbers, which run on across it.
    expect(foldPath(["cli", "a", "b", "a", "b", "io"])).toEqual([
      { steps: [{ node: "cli", number: 1 }], times: 1 },
      {
        steps: [
          { node: "a", number: 2 },
          { node: "b", number: 3 },
        ],
        times: 2,
      },
      { steps: [{ node: "io", number: 4 }], times: 1 },
    ]);
    // A box the path comes back to only later keeps both numbers (map-modules-*.png: 2, 5).
    const back = foldPath(["cli", "commands", "budget", "core", "commands"]);
    expect(back.every((r) => r.times === 1)).toBe(true);
    expect(back.flatMap((r) => r.steps.map((s) => s.number))).toEqual([1, 2, 3, 4, 5]);
  });

  const cycle = ["m:src/core/", "m:src/report/", "m:src/budget/"];
  const folded = () => ({
    overlays: {
      ...richOverlays(),
      path: {
        tool: "claude-code",
        session: 14,
        episode: 14,
        nodes: ["f:bin/cli.ts", ...cycle, ...cycle, ...cycle],
      },
    },
  });

  it("writes the run once in the trail with ×3, and one number on each of its boxes", () => {
    const { container } = renderTab(folded());
    const trail = container.querySelector(".lm-path-box")!;
    expect(trail.textContent).toBe("CClaude Code #14 path1cli.ts2core3report4budget×3, now");
    const run = trail.querySelector<HTMLElement>(".lm-path-run")!;
    expect(run.dataset.times).toBe("3");
    expect(run.querySelector(".lm-path-times")!.getAttribute("title")).toBe(
      "Walked 3 times in a row",
    );
    expect(trail.querySelectorAll(".lm-pstep-inline")).toHaveLength(4);
    const marker = (id: string) =>
      container
        .querySelector(`button[data-node="${id}"]`)!
        .parentElement!.querySelector(".lm-pstep")?.textContent;
    expect(marker("m:src/core/")).toBe("2");
    expect(marker("m:src/report/")).toBe("3");
    expect(marker("m:src/budget/")).toBe("4");
    expect(rule(".lm-path-run")).toContain("border: 1px dashed var(--lm-actor)");
  });

  it("writes the run in Korean", () => {
    renderTab(folded(), "ko");
    const trail = document.querySelector(".lm-path-box")!;
    expect(trail.querySelector(".lm-path-times")!.textContent).toBe("×3, 현재");
    expect(trail.querySelector(".lm-path-times")!.getAttribute("title")).toBe("연달아 3번 지나감");
  });
});

describe("N5-P2-14: the zoom buttons stay beside the search box", () => {
  it("keeps the search box and the zoom buttons one unit that narrows the search box first", () => {
    renderTab();
    const end = document.querySelector(".lm-tools-end")!;
    expect(end.querySelector(".lm-find-wrap")).not.toBeNull();
    expect(end.querySelector(".lm-zoom-group")).not.toBeNull();
    expect(end.lastElementChild!.classList.contains("lm-zoom-group")).toBe(true);
    const unit = rule(".lm-tools-end");
    expect(unit).toContain("flex-wrap: nowrap");
    expect(unit).toContain("flex: 1 1 212px");
    expect(rule(".lm-find")).toContain("min-width: 120px");
    expect(rule(".lm-zoom-group")).toContain("flex: none");
  });
});

describe("N5-P2-20: the rail counts the files the toolbar counts", () => {
  it("says as many files in HOW … FILES STAY READABLE as the toolbar, Other files included", () => {
    const graph = ledgerSuiteGraph();
    const node = graph.nodes.find((n) => n.id === "c:packages/billing/")!;
    renderTab({ graph, selected: node.id, node: { ...budgetNodeResult(), node, changes: [] } });
    const count = mapFileCount(graph);
    // The clusters hold 434 files; the toolbar counts the Other files boxes too.
    expect(graph.clusters.reduce((s, c) => s + c.files, 0)).toBeLessThan(count);
    expect(document.querySelector(".lm-info-btn")!.textContent).toContain(`${count} files`);
    expect(screen.getByRole("complementary").textContent).toContain(
      `How ${count} files stay readable`,
    );
  });
});

describe("N5-P2-27: no legend while nothing is drawn", () => {
  it("hides the legend and the path's trail while the project is read the first time", () => {
    const reading = {
      ...makeTabState().graph,
      nodes: [],
      edges: [],
      indexing: { done: 12, total: 40 },
    };
    renderTab({ graph: reading, selected: null, node: null });
    expect(document.querySelector(".lm-legend")).toBeNull();
    expect(document.querySelector(".lm-path-box")).toBeNull();
    cleanup();
    renderTab({ graph: { ...reading, indexing: null }, selected: null, node: null });
    expect(document.querySelector(".lm-legend")).toBeNull();
    cleanup();
    renderTab();
    expect(document.querySelector(".lm-legend")).not.toBeNull();
  });
});

describe("N5-P2-32: the side panel's changes follow the toolbar's activity window", () => {
  const edit = (at: number, added: number, removed: number): ChangeEdit => ({
    event: at,
    at,
    actor: "claude-code",
    tool: "claude-code",
    session: 14,
    episode: 14,
    number: 14,
    step: null,
    instruction: null,
    via: null,
    confidence: null,
    added,
    removed,
    version: 1,
    revertable: true,
  });
  const change = (path: string, edits: ChangeEdit[]): ChangeFile => ({
    ...budgetNodeResult().changes[0]!,
    path,
    status: "modified",
    added: edits.reduce((s, e) => s + e.added, 0),
    removed: edits.reduce((s, e) => s + e.removed, 0),
    edits,
  });
  const HOUR = 3_600_000;
  const changes = [
    change("src/budget/limits.ts", [edit(NOW - 3 * HOUR, 10, 2), edit(NOW - 20 * 60_000, 4, 1)]),
    change("src/budget/alerts.ts", [edit(NOW - 3 * 24 * HOUR, 7, 0)]),
  ];

  it("keeps the edits made in the window, their line counts, and drops a file changed before it", () => {
    const hour = changesInWindow(changes, "hour", NOW);
    expect(hour.map((c) => [c.path, c.added, c.removed])).toEqual([["src/budget/limits.ts", 4, 1]]);
    const week = changesInWindow(changes, "week", NOW);
    expect(week).toEqual(changes);
    // A change without recorded edits has no time to cut by and stays.
    expect(changesInWindow([budgetNodeResult().changes[0]!], "hour", NOW)).toHaveLength(1);
  });

  it("lists in CHANGES what the window holds and says so by the window when it holds nothing", () => {
    const node = { ...budgetNodeResult(), changes: [changes[1]!] };
    const section = () =>
      [...screen.getByRole("complementary").querySelectorAll("section")].find((s) =>
        /^Changes|^변경/.test(s.querySelector(".lm-sec-h")!.textContent!),
      )!;
    renderTab({ node, activity: "hour" });
    expect(within(section()).getByText("No change recorded here in the last hour.")).toBeTruthy();
    cleanup();
    renderTab({ node, activity: "today" });
    expect(within(section()).getByText("No change recorded here today.")).toBeTruthy();
    cleanup();
    renderTab({ node, activity: "week" });
    const rows = [...section().querySelectorAll("li")].map((li) => li.textContent);
    expect(rows[0]).toContain("alerts.ts");
    expect(rows[1]).toBe("limits.tsNo change in 7 days");
    cleanup();
    renderTab({ node, activity: "day" }, "ko");
    expect(
      within(section()).getByText("최근 24시간 동안 여기에 기록된 변경이 없습니다."),
    ).toBeTruthy();
  });
});
