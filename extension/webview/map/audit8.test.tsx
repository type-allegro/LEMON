// @vitest-environment jsdom
// The Project Map after the eighth design audit (G8-DESIGN-8) and VERDICT-6 A7 (docs/extension.md
// sections 12.7 and 12.8).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { MapOverlays, MapTabState } from "../../src/shared/messages";
import { MapTabPage } from "./MapTabPage";
import { MiniMap } from "./MiniMap";
import {
  expenseModulesGraph,
  loadMapCatalog,
  makeApi,
  makeBus,
  makeTabState,
  richOverlays,
} from "./testFixtures";

afterEach(cleanup);

const quiet = (): MapOverlays => ({
  ...richOverlays(),
  editing: [],
  reading: [],
  path: null,
  checks: [],
  decisions: [],
  changed: [],
  runs: [],
  desktop: [],
  approvals: [],
});

function tab(state: Partial<MapTabState>, language: "en" | "ko" = "en") {
  loadMapCatalog(language);
  return render(
    <MapTabPage
      language={language}
      state={makeTabState({ selected: null, node: null, ...state })}
      api={makeApi()}
      subscribe={makeBus().subscribe}
    />,
  ).container;
}

const iconOf = (el: Element | null | undefined) =>
  [...(el?.querySelector(".codicon")?.classList ?? [])].find((c) => c.startsWith("codicon-"));

describe("P2-31: a swatch of the legend carries the icon its box carries", () => {
  const BOX = "m:src/core/";
  const at = { node: BOX, tool: "claude-code", at: 1 };
  const failed = {
    node: BOX,
    state: "failed" as const,
    text: { code: "flow.overlay.checksFailed", args: { count: 2 }, text: "2 checks failed" },
  };
  const looks: [name: string, overlays: MapOverlays, line: string][] = [
    ["Editing now", { ...quiet(), editing: [at] }, ".lm-node-live"],
    ["Reading", { ...quiet(), reading: [at] }, ".lm-node-live"],
    ["Check failed", { ...quiet(), checks: [failed] }, ".lm-node-status.lm-err"],
  ];

  it.each(looks)("%s, in the tab", (name, overlays, line) => {
    const page = tab({ overlays });
    const box = page.querySelector(`button[data-node="${BOX}"]`)!;
    const item = [...page.querySelectorAll(".lm-legend-item")].find((i) => i.textContent === name)!;
    expect(iconOf(item.querySelector(".lm-lg-box"))).toBeDefined();
    expect(iconOf(item.querySelector(".lm-lg-box"))).toBe(iconOf(box.querySelector(line)));
  });

  it("in the key of the mini map too", () => {
    loadMapCatalog("en");
    const overlays = { ...quiet(), editing: [at], reading: [{ ...at, node: "m:src/io/" }] };
    const { container } = render(
      <MiniMap workspace="w" graph={expenseModulesGraph()} overlays={overlays} showLegend />,
    );
    const swatches = [...container.querySelectorAll(".lm-mini-key .lm-lg-box")];
    expect(swatches.map(iconOf)).toEqual(
      [BOX, "m:src/io/"].map((id) => iconOf(container.querySelector(`[data-node="${id}"]`))),
    );
  });
});

describe("the side panel stands beside the canvas (section 12.8)", () => {
  it("takes its width from the canvas and lies over none of it", () => {
    const { selected, node } = makeTabState();
    const page = tab({ selected, node });
    const canvas = page.querySelector(".lm-viewport")!;
    const panel = page.querySelector(".lm-panel")!;
    expect(canvas.contains(panel)).toBe(false);
    expect(canvas.nextElementSibling).toBe(panel);
    const css = readFileSync(join(process.cwd(), "extension/webview/map/map.css"), "utf8");
    const rule = (selector: string) => css.split(`\n${selector} {`)[1]!.split("}")[0]!;
    // Two items of one row: the panel keeps its width, the canvas has the rest and cuts at its edge.
    expect(rule(".lm-main")).toMatch(/display: flex/);
    expect(rule(".lm-viewport")).toMatch(/flex: 1 1 auto[^]*min-width: 0[^]*overflow: hidden/);
    expect(rule(".lm-panel")).toMatch(/flex: 0 0 360px/);
    expect(rule(".lm-panel")).not.toMatch(/position|margin-left|z-index/);
  });
});

describe("VERDICT-6 A7: a changed box with a check says both", () => {
  const states = ["passed", "failed", "stale"] as const;
  const text = {
    passed: { code: "flow.overlay.checksPassed", args: {}, text: "Tests pass" },
    failed: { code: "flow.overlay.checksFailed", args: { count: 2 }, text: "2 checks failed" },
    stale: { code: "flow.overlay.checksStale", args: { time: 0 }, text: "Checks stale" },
  };
  const NODES = ["m:src/core/", "f:bin/cli.ts"];
  const state = (check: (typeof states)[number], more: Partial<MapOverlays> = {}) => ({
    overlays: {
      ...quiet(),
      checks: NODES.map((node) => ({ node, state: check, text: text[check] })),
      changed: NODES.map((node) => ({
        node,
        text: { code: "map.changed.new", args: { added: 30, removed: 12 }, text: "new" },
      })),
      ...more,
    },
  });
  const lines = (page: HTMLElement, id: string) =>
    [
      ...page.querySelectorAll(
        `button[data-node="${id}"] :is(.lm-node-live, .lm-node-status, .lm-chip-ok)`,
      ),
    ].map((el) => el.textContent);

  it.each(states)("a check that is %s stands under what changed", (check) => {
    const page = tab(state(check));
    for (const id of NODES) {
      expect(lines(page, id), id).toEqual([
        "new · +30 −12",
        expect.stringMatching({ passed: /^Tests/, failed: /^2 checks/, stale: /^Checks/ }[check]),
      ]);
      // Said once: beside the count only when no line says it.
      expect(
        page.querySelector(`button[data-node="${id}"] .lm-node-right`)?.textContent,
      ).not.toMatch(/new/);
    }
  });

  it("gives way only to what happens there now", () => {
    const now = { node: NODES[0]!, tool: "claude-code", at: 1 };
    const said = lines(tab(state("failed", { editing: [now] })), NODES[0]!);
    expect(said).toEqual(["Claude Code editing core", "2 checks failed"]);
  });

  it("says that nothing changed there in the window, beside a check too", () => {
    const page = tab(state("failed", { changed: [] }), "ko");
    expect(lines(page, NODES[0]!)).toEqual(["최근 1시간 동안 변경 없음", "검사 2개 실패"]);
  });
});
