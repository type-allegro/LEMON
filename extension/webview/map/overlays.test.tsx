// @vitest-environment jsdom
// P2 (docs/extension.md section 12.10): edits, reads, agent path, failed check, decisions,
// approvals, Run worktree, desktop overlays rendered on the right nodes, in English and Korean.
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { MapOverlays, TestFileResult } from "../../src/shared/messages";
import { MapTabPage } from "./MapTabPage";
import { MiniMap } from "./MiniMap";
import { loadMapCatalog, makeApi, makeBus, makeTabState } from "./testFixtures";

afterEach(cleanup);

describe("P2: Project Map live overlays", () => {
  it("renders every overlay of section 12.7 on the matching node", () => {
    loadMapCatalog("en");
    const state = makeTabState();
    const { container } = render(
      <MapTabPage language="en" state={state} api={makeApi()} subscribe={makeBus().subscribe} />,
    );

    const node = (id: string) => container.querySelector(`button[data-node="${id}"]`)!;

    // Editing now + pending approval + stale check on commands
    const commands = node("m:src/commands/");
    expect(commands.className).toContain("lm-node-editing");
    expect(commands.textContent).toContain("Claude Code editing lines 28–30");
    expect(commands.querySelector(".codicon-shield")).not.toBeNull();

    // Reading now + 1 assumption + Tests pass on budget
    const budget = node("m:src/budget/");
    expect(budget.className).toContain("lm-node-reading");
    expect(budget.textContent).toContain("Claude Code read");
    expect(budget.textContent).toContain("1 assumption");
    expect(budget.textContent).toContain("Tests pass");

    // Failed check + 1 decision on report
    const report = node("m:src/report/");
    expect(report.className).toContain("lm-node-failed");
    expect(report.textContent).toContain("2 checks failed");
    expect(report.textContent).toContain("1 decision");

    // Run worktree on io
    const io = node("m:src/io/");
    expect(io.textContent).toContain("Run #7: Codex editing csv.ts");
    expect(io.textContent).toContain("worktree");

    // Desktop session on Other files
    const other = node("o:/");
    expect(other.textContent).toContain("Cursor on desktop");

    // Numbered agent path markers (commands visited at step 2 and 5 -> "2, 5") and bottom path box
    const markers = [...container.querySelectorAll(".lm-pstep")].map((el) => el.textContent);
    expect(markers).toContain("1");
    expect(markers).toContain("2, 5");
    expect(markers).toContain("3");
    expect(markers).toContain("4");
    expect(container.querySelector(".lm-path-box")?.textContent).toContain("Claude Code #14 path");
  });

  it("draws in the tests box what the checks decided, the files that did not pass first", () => {
    loadMapCatalog("en");
    const box = (tests: MapOverlays["tests"], checks = true) => {
      cleanup();
      const { overlays, toggles } = makeTabState();
      const state = makeTabState({
        overlays: { ...overlays, ...(tests ? { tests } : {}) },
        toggles: { ...toggles, checks },
      });
      const { container } = render(
        <MapTabPage language="en" state={state} api={makeApi()} subscribe={makeBus().subscribe} />,
      );
      const node = container.querySelector('button[data-node="t:test/"]')!;
      const rows = [...node.querySelectorAll(".lm-node-status .codicon")].map((icon) => [
        icon.className.replace(/codicon |codicon-/g, ""),
        icon.nextElementSibling?.textContent,
      ]);
      return { rows, text: node.textContent, label: node.getAttribute("aria-label") };
    };
    const files = (...results: TestFileResult[]) =>
      results.map((result, i) => ({ path: `test/t${i}.test.ts`, result }));
    const since = new Date(2026, 6, 28, 14, 5).getTime();

    // The third file failed: it is not hidden behind the two that passed.
    const failed = box([
      { node: "t:test/", files: files("passed", "passed", "failed"), since: null },
    ]);
    expect(failed.rows[0]).toEqual(["error lm-err", "t2.test.ts"]);
    expect(failed.text).not.toContain("stale");
    expect(failed.label).toContain("1 test file failed");

    const stale = box([{ node: "t:test/", files: files("passed", "stale"), since }]);
    expect(stale.rows).toEqual([
      ["circle-outline lm-muted", "t1.test.ts"],
      ["pass lm-ok", "t0.test.ts"],
    ]);
    expect(stale.text).toMatch(/Checks stale since .*2:05/);
    expect(stale.label).toMatch(/Checks stale since .*2:05/);
    expect(box([{ node: "t:test/", files: files("stale"), since }], false).text).not.toContain(
      "stale",
    );

    // Overlays without it: the results of the graph.
    const known = box(undefined);
    expect(known.rows[0]).toEqual(["error lm-err", "report.test.ts"]);

    // The mini map beside it says the same words.
    for (const tests of [
      undefined,
      [{ node: "t:test/", files: files("passed", "stale", "failed", "not-run"), since }],
      [{ node: "t:test/", files: files("stale"), since }],
      [{ node: "t:test/", files: files("passed"), since: null }],
    ]) {
      const big = box(tests).label;
      cleanup();
      const { graph, overlays } = makeTabState();
      const { container } = render(
        <MiniMap
          workspace="expense-cli"
          graph={graph}
          overlays={{ ...overlays, path: null, ...(tests ? { tests } : {}) }}
          width={320}
        />,
      );
      expect(container.querySelector('[data-node="t:test/"]')!.getAttribute("aria-label")).toBe(
        big,
      );
    }
  });

  it("hides path, checks and decisions when their toolbar toggles are off, and renders Korean", () => {
    loadMapCatalog("ko");
    const state = makeTabState({
      toggles: { path: false, checks: false, decisions: false },
    });
    const { container } = render(
      <MapTabPage language="ko" state={state} api={makeApi()} subscribe={makeBus().subscribe} />,
    );
    expect(container.querySelector(".lm-path-box")).toBeNull();
    expect(container.querySelectorAll(".lm-pstep").length).toBe(0);
    expect(container.querySelector(".lm-node-failed")).toBeNull();
    expect(container.querySelector(".lm-legend")?.textContent).toContain("수정 중");
  });
});
