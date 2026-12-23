// @vitest-environment jsdom
// The mini map of the session window numbers the agent path (docs/extension.md sections 6.4 and
// 12.7, `session-live-*.png`): 1, 2, 3… on the nodes in the order the session reached them, and
// "2, 5" on a node it came back to later, each number in a round marker of its own; a stretch the
// agent walked again and again in a row carries one number on each node (G8-DESIGN-5 N5-P2-9 and
// N5-P2-11).
import { readFileSync } from "node:fs";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { setCatalog } from "../l10n";
import type { FlowGraph } from "../../src/shared/flow";
import type { MapOverlays } from "../../src/shared/messages";
import { windowFixture } from "../session/fixture";
import { MiniMap, miniLabelWidth } from "./MiniMap";

const english = Object.assign(
  {},
  ...Object.values(
    import.meta.glob<Record<string, string>>("../l10n/*.en.json", {
      eager: true,
      import: "default",
    }),
  ),
);

beforeEach(() => setCatalog("en", english));
afterEach(cleanup);

function mapOf(nodes: string[]) {
  const { graph, overlays } = windowFixture().miniMap!;
  return render(
    <MiniMap
      workspace="expense-cli"
      graph={graph}
      overlays={{ ...overlays, path: { ...overlays.path!, nodes } }}
      width={320}
      showLegend
    />,
  );
}

/** The numbers of a node's markers, one round marker each, as "2, 5". */
const marker = (container: HTMLElement, node: string) => {
  const step = container.querySelector(`[data-node="${node}"] .lm-mstep`);
  if (!step) return null;
  const numbers = [...step.querySelectorAll(".lm-mstep-n")].map((n) => n.textContent);
  expect(step.getAttribute("data-steps")).toBe(numbers.join(", "));
  return numbers.join(", ");
};

it("numbers the agent path on its nodes, twice-visited nodes with both numbers", () => {
  const { container } = mapOf(["cli", "commands", "budget", "core", "commands"]);
  expect(marker(container, "cli")).toBe("1");
  expect(marker(container, "commands")).toBe("2, 5");
  expect(marker(container, "budget")).toBe("3");
  expect(marker(container, "core")).toBe("4");
  expect(marker(container, "report")).toBeNull();
  // The numbers are in the node's accessible name too, not only drawn.
  const commands = container.querySelector('[data-node="commands"]');
  expect(commands?.getAttribute("aria-label")).toContain("Agent path 2, 5");
});

it("writes each number in a round marker of its own, as the trail of the tab writes its steps", () => {
  const { container } = mapOf(["cli", "commands", "budget", "core", "commands"]);
  const commands = container.querySelector('[data-node="commands"] .lm-mstep')!;
  expect([...commands.querySelectorAll(".lm-mstep-n")].map((n) => n.textContent)).toEqual([
    "2",
    "5",
  ]);
  // No list of numbers in one pill ("2, 5, 8" read as a list, N5-P2-9).
  expect(commands.textContent).not.toContain(",");
  const css = readFileSync("extension/webview/map/MiniMap.css", "utf8");
  expect(css).toMatch(/\.lm-mstep-n\s*\{[^}]*border-radius:\s*8px/);
  expect(css).toMatch(/\.lm-mstep-n\s*\{[^}]*border:\s*1px solid/);
});

it("folds a stretch the agent walked again and again in a row: one number on each of its nodes (N5-P2-11)", () => {
  const cycle = ["report", "budget", "io"];
  const { container } = mapOf(["cli", ...cycle, ...cycle, ...cycle]);
  expect(marker(container, "cli")).toBe("1");
  expect(marker(container, "report")).toBe("2");
  expect(marker(container, "budget")).toBe("3");
  expect(marker(container, "io")).toBe("4");
  // The step back to the start of the stretch, which no import joins, is still drawn: io to report.
  const steps = [...container.querySelectorAll<SVGPathElement>("path.lm-edge-step")].map(
    (p) => p.dataset.step,
  );
  expect(steps).toContain("io->report");
});

it("draws no markers without a path", () => {
  const { graph, overlays } = windowFixture().miniMap!;
  const { container } = render(
    <MiniMap
      workspace="expense-cli"
      graph={graph}
      overlays={{ ...overlays, path: null }}
      width={320}
    />,
  );
  expect(container.querySelectorAll(".lm-mstep")).toHaveLength(0);
});

it("reaches every node from the keyboard: real buttons in the tab order with a focus ring", () => {
  const { graph, overlays } = windowFixture().miniMap!;
  const opened: (string | undefined)[] = [];
  const { container } = render(
    <MiniMap
      workspace="expense-cli"
      graph={graph}
      overlays={overlays}
      width={320}
      onOpenMap={(node) => opened.push(node)}
    />,
  );
  // The group is only the labelled container; the nodes in it are what the keyboard reaches.
  const group = container.querySelector(".lm-mini")!;
  expect(group.getAttribute("role")).toBe("group");
  expect(group.getAttribute("aria-label")).toBeTruthy();
  expect(group.hasAttribute("onclick")).toBe(false);
  const nodes = [...container.querySelectorAll<HTMLButtonElement>("button[data-node]")];
  expect(nodes.length).toBeGreaterThan(1);
  for (const node of nodes) {
    expect(node.tagName).toBe("BUTTON");
    expect(node.tabIndex).toBeGreaterThanOrEqual(0);
    expect(node.getAttribute("aria-label")).toBeTruthy();
    node.focus();
    expect(document.activeElement).toBe(node);
  }
  // A button activates with Enter and Space, which the platform turns into this click.
  fireEvent.click(nodes[0]!);
  expect(opened).toEqual([nodes[0]!.dataset.node]);
  // The ring that shows where the focus is.
  const css = readFileSync("extension/webview/map/map.css", "utf8");
  expect(css).toMatch(/\.lm-mnode:focus-visible\s*\{[^}]*outline:\s*[^;]*--vscode-focusBorder/);
});

it("gives each node room for its whole name and marker, and no node runs into its neighbour", () => {
  const { container } = mapOf(["cli", "commands", "budget", "core", "commands"]);
  const nodes = [...container.querySelectorAll<HTMLElement>(".lm-mnode")].map((el) => ({
    id: el.dataset.node!,
    name: el.querySelector(".lm-node-title")?.textContent ?? "",
    steps: el.querySelector(".lm-mstep")?.textContent ?? undefined,
    x: parseFloat(el.style.left),
    y: parseFloat(el.style.top),
    w: parseFloat(el.style.width),
  }));
  expect(nodes.length).toBeGreaterThan(4);
  for (const n of nodes.filter((n) => !n.id.startsWith("t"))) {
    expect(n.w, n.id).toBeGreaterThanOrEqual(miniLabelWidth(n.name, n.steps));
  }
  for (const a of nodes)
    for (const b of nodes)
      if (a !== b && a.y === b.y && a.x < b.x)
        expect(a.x + a.w, `${a.id} ${b.id}`).toBeLessThanOrEqual(b.x);
});

type Results = NonNullable<FlowGraph["nodes"][number]["tests"]>[number]["result"][];

/** The tests box of the mini map when its files have these results: its mark and what it says. */
function testsBox(results: Results | null, tests?: MapOverlays["tests"]) {
  const { graph, overlays } = windowFixture().miniMap!;
  const nodes = graph!.nodes.map((n) =>
    n.level === "tests"
      ? {
          ...n,
          tests: results && results.map((result, i) => ({ path: `test/t${i}.test.ts`, result })),
        }
      : n,
  );
  const { container } = render(
    <MiniMap
      workspace="expense-cli"
      graph={{ ...graph!, nodes }}
      overlays={{ ...overlays, ...(tests ? { tests } : {}) }}
      width={320}
    />,
  );
  const box = container.querySelector(
    `[data-node="${nodes.find((n) => n.level === "tests")!.id}"]`,
  )!;
  const label = box.getAttribute("aria-label")!;
  // What the mark says is hidden from screen readers, so the title and the name say it in words.
  expect(box.getAttribute("title")).toBe(label);
  return { mark: box.querySelector(".codicon")?.className ?? null, label };
}

const PASS = "codicon codicon-pass lm-ok";
const FAIL = "codicon codicon-error lm-err";
const NOT_RUN = "codicon codicon-circle-outline lm-muted";

it("draws the green mark on the tests box only when every test file passed (G8-FIRSTFIX-1)", () => {
  expect(testsBox(["passed", "passed"])).toEqual({
    mark: PASS,
    label: expect.stringContaining("Tests pass"),
  });
  cleanup();
  const none = testsBox(["not-run", "not-run"]);
  expect(none.mark).toBe(NOT_RUN);
  expect(none.label).toContain("2 test files not run");
  expect(none.label).not.toContain("Tests pass");
  cleanup();
  const some = testsBox(["passed", "not-run"]);
  expect(some.mark).toBe(NOT_RUN);
  expect(some.label).toContain("1 test file not run");
  cleanup();
  const failed = testsBox(["passed", "failed", "not-run"]);
  expect(failed.mark).toBe(FAIL);
  expect(failed.label).toContain("1 test file failed, 1 test file not run");
  cleanup();
  // A host that says nothing about the tests: no result is made up.
  expect(testsBox(null).mark).toBeNull();
  cleanup();
  expect(testsBox([]).mark).toBeNull();
});

it("says a tests box whose code changed after its tests ran is stale, not green (G8-FIRSTFIX-1)", () => {
  // What the overlays decided (extension/src/checkMarks.ts) stands, also over the graph's results.
  const { graph } = windowFixture().miniMap!;
  const node = graph!.nodes.find((n) => n.level === "tests")!.id;
  const since = new Date(2026, 6, 28, 14, 5).getTime();
  const box = testsBox(
    ["passed"],
    [{ node, files: [{ path: "test/t0.test.ts", result: "stale" }], since }],
  );
  expect(box.mark).toBe(NOT_RUN);
  expect(box.label).toMatch(/Checks stale since .*2:05/);
  expect(box.label).not.toContain("Tests pass");
  cleanup();
  // A failure stays a failure, and a newer pass than the graph's result is one.
  const failed = { path: "test/t1.test.ts", result: "failed" as const };
  const files = [{ path: "test/t0.test.ts", result: "stale" as const }, failed];
  const red = testsBox(["passed", "passed"], [{ node, files, since }]);
  expect(red.mark).toBe(FAIL);
  expect(red.label).toContain("1 test file failed");
  cleanup();
  const passed = [{ path: "test/t0.test.ts", result: "passed" as const }];
  expect(testsBox(["failed"], [{ node, files: passed, since: null }]).mark).toBe(PASS);
});
