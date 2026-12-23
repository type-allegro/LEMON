// What the boxes of a map say about checks (docs/extension.md section 12.7): the check marks of the
// nodes and the tests boxes are one decision, so no two of them contradict each other.
import { describe, expect, it } from "vitest";
import { computeOverlays, type OverlayInputs } from "./mapView";
import type { FlowGraph, FlowNode } from "./shared/flow";
import type { EventDetail, JournalEvent, Session } from "./shared/journal";

const NOW = 1_797_000_000_000;
const MINUTE = 60_000;
const ago = (minutes: number) => NOW - minutes * MINUTE;

const node = (id: string, more: Partial<FlowNode> = {}): FlowNode =>
  ({
    id,
    level: id.startsWith("f:") ? "file" : id.startsWith("t:") ? "tests" : "module",
    path: id.slice(2).replace(/\/$/, ""),
    name: id,
    parent: null,
    open: false,
    openable: false,
    entry: null,
    files: 1,
    tests: null,
    ...more,
  }) as FlowNode;

type Known = NonNullable<FlowNode["tests"]>[number]["result"];
const testsNode = (paths: string[], result: Known = "not-run", id = "t:test/") =>
  node(id, { tests: paths.map((path) => ({ path, result })) });

const graphOf = (nodes: FlowNode[], imports: [from: string, to: string][] = []) =>
  ({ nodes, edges: imports.map(([from, to]) => ({ from, to })) }) as unknown as FlowGraph;

const session = (id: number, more: Partial<Session> = {}) =>
  ({
    id,
    tool: "claude-code",
    actor: "claude-code",
    state: "idle",
    origin: "hook",
    ...more,
  }) as Session;

let next = 0;
const event = (session: number, minutes: number, files: string[], detail: EventDetail) => {
  const id = ++next;
  return {
    id,
    seq: id,
    session,
    episode: null,
    at: ago(minutes),
    files,
    detail,
    kind: detail.kind,
  } as unknown as JournalEvent;
};
const edit = (session: number, minutes: number, path: string, more: object = {}) =>
  event(session, minutes, [path], {
    kind: "edit",
    path,
    added: 1,
    removed: 0,
    version: 1,
    ...more,
  } as EventDetail);
type Command = Extract<EventDetail, { kind: "command" }>;
const run = (session: number, minutes: number, failed: boolean, more: Partial<Command> = {}) =>
  event(session, minutes, [], {
    kind: "command",
    command: "npm test",
    exitCode: failed ? 1 : 0,
    failed,
    check: true,
    output: "",
    durationMs: 1000,
    declined: false,
    ...more,
  });
/** A check whose result no channel told. */
const untold = (session: number, minutes: number, more: Partial<Command> = {}) =>
  run(session, minutes, false, { exitCode: null, durationMs: null, ...more });

/** What each box says: a node its mark, a tests box its files, both with the time of `stale`. */
function said(graph: FlowGraph, events: JournalEvent[], more: Partial<OverlayInputs> = {}) {
  const sessions = [1, 2, 3].map((id) => session(id));
  const { checks, tests } = computeOverlays({
    graph,
    now: NOW,
    activity: "hour",
    sessions,
    episodes: [],
    events,
    decisions: [],
    ...more,
  });
  const boxes: Record<string, unknown> = {};
  for (const c of checks) {
    const { time, count } = c.text.args as { time?: number; count?: number };
    boxes[c.node] =
      c.state === "stale" ? ["stale", time] : c.state === "failed" ? ["failed", count] : "passed";
  }
  for (const t of tests ?? []) {
    const results = t.files.map((file) => file.result).join(" ");
    boxes[t.node] = t.since === null ? results : [results, t.since];
  }
  return boxes;
}

const MODULES = [
  "src/commands",
  "src/budget",
  "src/core",
  "src/io",
  "src",
  "app",
  "lib",
  "test-api",
];
const modules = graphOf([
  ...MODULES.map((path) => node(`m:${path}/`)),
  node("f:packages/web/src/page.ts"),
  node("f:packages/web/app/[id]/view.tsx"),
  node("f:packages/api/src/index.ts"),
  node("f:packages/web/src/index.ts"),
]);
/** The nodes that a failed check with this output marks; the journal knows one file of `budget`. */
const blamed = (output: string, more: Partial<OverlayInputs> = {}) =>
  Object.keys(
    said(modules, [edit(2, 50, "src/budget/limits.ts"), run(1, 4, true, { output })], more),
  );

describe("a failed check marks the nodes whose files its output names", () => {
  it.each([
    "AssertionError [ERR_ASSERTION]: The input did not match the regular expression",
    "running the library of the application: src core app lib test api io commands budget",
    "Error in src/io and src/core/ and ./app",
    "at Object.<anonymous> (node:internal/process/task_queues:95:5)",
    "all of src.",
  ])("not one of a folder whose name is all it has: %s", (output) => {
    expect(blamed(output)).toEqual([]);
  });

  it.each([
    ["the path", "FAIL src/budget/limits.ts", "m:src/budget/"],
    ["a file the journal does not know", "FAIL src/budget/other.ts", "m:src/budget/"],
    ["line and column", "src/budget/limits.ts:12:3 - error TS2322", "m:src/budget/"],
    ["a line in brackets", "src/budget/limits.ts(12,3): error TS2322", "m:src/budget/"],
    ["brackets", "    at cap (src/budget/limits.ts:12:3)", "m:src/budget/"],
    ["Windows", "at cap (src\\budget\\limits.ts:12:3)", "m:src/budget/"],
    ["quotes", "Cannot find 'src/budget/limits.ts'.", "m:src/budget/"],
    ["the name with the extension", "limits.ts:12 failed", "m:src/budget/"],
    ["colors", "\u001b[31msrc/budget/limits.ts\u001b[39m failed", "m:src/budget/"],
    ["a path from its package", "src/page.ts:3 failed", "f:packages/web/src/page.ts"],
    ["a path from a folder beside it", "../src/page.ts:3 failed", "f:packages/web/src/page.ts"],
    ["brackets in the path", "at app/[id]/view.tsx:3", "f:packages/web/app/[id]/view.tsx"],
  ])("by %s", (_, output, marked) => {
    expect(blamed(output)).toEqual([marked]);
  });

  it("not by a longer name, by a name that two files have, or by code of others", () => {
    expect(blamed("mylimits.ts limits.tsx limits.ts.snap old-limits.ts failed")).toEqual([]);
    expect(blamed("src/index.ts:1 failed")).toEqual([]);
    expect(blamed("packages/api/src/index.ts:1 failed")).toEqual(["f:packages/api/src/index.ts"]);
    expect(blamed("at node_modules/x/src/budget/limits.ts:3")).toEqual([]);
    expect(blamed("at /rustc/90b3/src/budget/limits.ts:3")).toEqual([]);
  });

  it("by a path from the root of the disk, below the folder of the checkout only", () => {
    const line = "at /home/dev/shop/src/budget/limits.ts:3";
    expect(blamed(line, { top: "/home/dev/shop" })).toEqual(["m:src/budget/"]);
    expect(blamed(line, { top: "/home/dev/other" })).toEqual([]);
    expect(blamed(line)).toEqual([]);
    const windows = "at file:///c:/Dev/Shop/src/budget/limits.ts:3";
    expect(blamed(windows, { top: "C:\\dev\\shop" })).toEqual(["m:src/budget/"]);
  });

  it("and a pending approval the nodes its command names", () => {
    const badges = (command: string) =>
      computeOverlays({
        graph: modules,
        now: NOW,
        activity: "hour",
        sessions: [],
        episodes: [],
        events: [],
        decisions: [],
        approvals: [{ id: 1, session: 1, state: "pending", detail: { command } }] as never,
      }).approvals;
    expect(badges("npm run migration -- --library")).toEqual([]);
    expect(badges("sed -i s/a/b/ src/budget/limits.ts")).toEqual(["m:src/budget/"]);
    expect(badges("rm -rf src/io")).toEqual(["m:src/io/"]);
  });
});

/** ledger.js imports money.js, which imports units.js; ledger.test.js tests ledger.js. */
const LEDGER = "f:src/ledger.js";
const MONEY = "f:src/money.js";
const UNITS = "f:src/units.js";
const TESTS = "t:test/";
const ledger = (result: Known = "not-run") =>
  graphOf(
    [
      node(LEDGER),
      node(MONEY),
      node(UNITS),
      node("f:src/cli.js"),
      testsNode(["test/ledger.test.js"], result),
    ],
    [
      [LEDGER, MONEY],
      [MONEY, UNITS],
      ["f:src/cli.js", LEDGER],
      [TESTS, LEDGER],
    ],
  );
const FAILED = "✖ test/ledger.test.js:9:3\n  AssertionError: 3 !== 4";

describe("`Tests pass` holds while nothing the node stands on changed", () => {
  const passed = () => [edit(1, 30, "src/ledger.js"), run(1, 29, false)];

  it.each([
    ["itself", "src/ledger.js"],
    ["a file it imports", "src/money.js"],
    ["a file that one imports", "src/units.js"],
  ])("a change of %s makes it stale since then, and the tests box with it", (_, path) => {
    const events = [...passed(), edit(2, 5, path), edit(2, 3, path)];
    expect(said(ledger(), events)).toMatchObject({
      [LEDGER]: ["stale", ago(5)],
      [TESTS]: ["stale", ago(5)],
    });
  });

  it("a change of what imports it does not, nor one before the check", () => {
    const events = [edit(2, 40, "src/money.js"), ...passed(), edit(2, 5, "src/cli.js")];
    expect(said(ledger(), events)).toMatchObject({ [LEDGER]: "passed", [TESTS]: "passed" });
  });

  it("a change of the test file makes the tests box stale and says nothing of the code", () => {
    const events = [...passed(), edit(2, 5, "test/ledger.test.js")];
    expect(said(ledger(), events)).toEqual({
      [LEDGER]: "passed",
      [TESTS]: ["stale", ago(5)],
    });
  });

  it("counts from when the check began, not from when it ended", () => {
    // Told at its end, after ten minutes: what another session changed meanwhile was not tested.
    const long = run(1, 20, false, { durationMs: 10 * MINUTE });
    const during = [edit(1, 40, "src/ledger.js"), edit(2, 25, "src/money.js"), long];
    expect(said(ledger(), during)[LEDGER]).toEqual(["stale", ago(25)]);
    const before = [edit(1, 40, "src/ledger.js"), edit(2, 31, "src/money.js"), long];
    expect(said(ledger(), before)[LEDGER]).toBe("passed");
    // An agent runs its check after its own edits, and what the check wrote is not news to it.
    const own = [edit(1, 40, "src/ledger.js"), edit(1, 25, "src/money.js"), long];
    expect(said(ledger(), own)[LEDGER]).toBe("passed");
    const wrote = [...before, edit(2, 24, "src/money.js", { via: long.id })];
    expect(said(ledger(), wrote)[LEDGER]).toBe("passed");
    // Told at its start by a stream, and changed when it ended.
    const driven = { sessions: [session(1, { origin: "driven" }), session(2)] };
    const stream = { ...long, at: ago(30), seq: ++next };
    const early = [edit(1, 40, "src/ledger.js"), edit(2, 35, "src/money.js"), stream];
    expect(said(ledger(), early, driven)[LEDGER]).toBe("passed");
  });
});

describe("a newer run of the same command takes the older result away", () => {
  const passed = () => [edit(1, 30, "src/ledger.js"), run(1, 29, false)];
  const alone = graphOf([node(LEDGER), node(MONEY)], [[LEDGER, MONEY]]);

  it("a failure without the node's name leaves it silent, or stale after a change", () => {
    expect(said(alone, [...passed(), run(2, 4, true)])).toEqual({});
    expect(
      said(alone, [...passed(), run(2, 4, true, { command: "npm  test 2>&1 | tail -20" })]),
    ).toEqual({});
    expect(said(alone, [...passed(), edit(3, 5, "src/money.js"), run(2, 4, true)])).toEqual({
      [LEDGER]: ["stale", ago(5)],
    });
    const either = { command: "npm test || npx vitest" };
    const others = [edit(1, 30, "src/ledger.js"), run(1, 29, false, either)];
    others.push(run(2, 4, true, { command: "npm test || npx jest" }));
    expect(said(alone, others)).toEqual({ [LEDGER]: "passed" });
    // Another command says nothing of what this one found.
    const other = run(2, 4, true, { command: "npx eslint ." });
    expect(said(alone, [...passed(), other])).toEqual({ [LEDGER]: "passed" });
  });

  it("a pass clears the failure, and never an older one", () => {
    const failed = run(1, 20, true, { output: "at src/ledger.js:3" });
    expect(said(alone, [failed])).toEqual({ [LEDGER]: ["failed", 1] });
    expect(said(alone, [failed, run(2, 4, false)])).toEqual({ [LEDGER]: "passed" });
    expect(said(alone, [run(2, 25, false), failed])).toEqual({ [LEDGER]: ["failed", 1] });
    // The same check that failed twice is one that fails, and two of them are two.
    const again = run(1, 10, true, { output: "at src/ledger.js:3" });
    expect(said(alone, [failed, again])).toEqual({ [LEDGER]: ["failed", 1] });
    const lint = run(1, 9, true, { command: "npm run lint", output: "src/ledger.js:3:1 no-undef" });
    expect(said(alone, [failed, again, lint])).toEqual({ [LEDGER]: ["failed", 2] });
    // What failed before a change is no failure of what is there now.
    const between = [failed, edit(2, 15, "src/ledger.js"), lint];
    expect(said(alone, between)).toEqual({ [LEDGER]: ["failed", 1] });
  });

  it("a run nobody told the result of is no pass and no failure: the earlier result stands", () => {
    expect(said(alone, [...passed(), untold(1, 4)])).toEqual({ [LEDGER]: "passed" });
    expect(said(alone, [edit(1, 30, "src/ledger.js"), untold(1, 4)])).toEqual({});
    const failed = run(1, 20, true, { output: "at src/ledger.js:3" });
    expect(said(alone, [failed, untold(1, 4)])).toEqual({ [LEDGER]: ["failed", 1] });
    // The tests box too, also where the host counted that run as passed.
    const box = (events: JournalEvent[]) => said(ledger("passed"), events)[TESTS];
    expect(box([untold(1, 4)])).toBe("not-run");
    expect(box([run(1, 9, true, { output: FAILED }), untold(1, 4)])).toBe("failed");
    expect(box([run(1, 9, false), untold(1, 4)])).toBe("passed");
    // One that was denied never ran.
    expect(box([untold(1, 4, { declined: true })])).toBe("passed");
  });

  it("a check that runs no tests does not say that they pass", () => {
    const lint = run(1, 4, false, { command: "npm run lint" });
    const events = [edit(1, 30, "src/ledger.js"), lint];
    expect(said(ledger(), events)).toEqual({ [TESTS]: "not-run" });
    expect(said(ledger(), [...passed(), lint])).toEqual({ [LEDGER]: "passed", [TESTS]: "passed" });
    const failed = run(2, 9, true, { command: "npm run lint", output: "src/ledger.js:1 no-undef" });
    expect(said(ledger(), [...passed(), failed])[LEDGER]).toEqual(["failed", 1]);
    expect(said(ledger(), [...passed(), failed, lint])[LEDGER]).toBe("passed");
    // Its own failure is cleared by its own pass, also where no tests ran.
    expect(said(alone, [failed])).toEqual({ [LEDGER]: ["failed", 1] });
    expect(said(alone, [failed, lint])).toEqual({});
  });
});

describe("the nodes and the tests boxes are one decision", () => {
  it("the auditor's picture: an older pass, and a newer run that failed after a change below", () => {
    const events = [
      edit(1, 30, "src/ledger.js"),
      run(1, 29, false),
      edit(2, 5, "src/money.js"),
      run(2, 4, true, { output: FAILED }),
    ];
    expect(said(ledger(), events)).toEqual({
      [LEDGER]: ["stale", ago(5)],
      [MONEY]: ["failed", 1],
      [TESTS]: "failed",
    });
  });

  it("no node passes under a tests box that failed, and none is stale under one that just passed", () => {
    const failed = [edit(1, 30, "src/ledger.js"), run(1, 29, false, { command: "npx vitest" })];
    failed.push(run(2, 4, true, { output: FAILED }));
    expect(said(ledger(), failed)).toEqual({ [TESTS]: "failed" });
    const passed = [edit(1, 30, "src/ledger.js"), run(1, 29, false), edit(2, 5, "src/money.js")];
    // No session that edited money.js ran a check since, so its box says nothing.
    expect(said(ledger(), [...passed, run(3, 4, false)])).toEqual({
      [LEDGER]: "passed",
      [TESTS]: "passed",
    });
  });

  it("a check the person ran counts for what anybody edited before it", () => {
    const own = [session(1), session(2), session(9, { actor: "person", tool: "vscode" })];
    const alone = graphOf([node(LEDGER), node(MONEY)], []);
    const drawn = (events: JournalEvent[]) => said(alone, events, { sessions: own });
    const events = [edit(1, 30, "src/ledger.js"), run(1, 29, true), edit(1, 20, "src/ledger.js")];
    events.push(edit(2, 19, "src/money.js"));
    expect(drawn(events)).toEqual({ [LEDGER]: ["stale", ago(20)] });
    const failed = run(9, 10, true);
    expect(drawn([...events, failed])).toEqual({
      [LEDGER]: ["failed", 1],
      [MONEY]: ["failed", 1],
    });
    // The check of another agent says nothing of it, and one that ran already did not see it.
    expect(drawn([...events, run(2, 10, true)])).toEqual({
      [LEDGER]: ["stale", ago(20)],
      [MONEY]: ["failed", 1],
    });
    const long = run(9, 10, true, { command: "npm run lint", durationMs: 9.5 * 60_000 });
    expect(drawn([...events, long])).toEqual({ [LEDGER]: ["failed", 1] });
    expect(drawn([...events, failed, run(9, 5, false)])).toEqual({
      [LEDGER]: "passed",
      [MONEY]: "passed",
    });
  });

  it("blames the test files that failed and spares the others of the same run", () => {
    const graph = graphOf([
      testsNode(["test/error.test.js", "test/add.test.js", "test/old.test.js"]),
    ]);
    const output = " ✓ test/error.test.js (3 tests)\n FAIL  test/add.test.js > adds\n 1 failed";
    expect(said(graph, [run(1, 4, true, { output })])).toEqual({
      [TESTS]: "passed failed not-run",
    });
    expect(said(graph, [run(1, 9, false), run(1, 4, true, { output })])).toEqual({
      [TESTS]: "passed failed passed",
    });
    const one = run(1, 4, true, { command: "node --test test/add.test.js", output: "not ok 1" });
    expect(said(graph, [run(1, 9, false), one])).toEqual({ [TESTS]: "passed failed passed" });
    expect(said(graph, [run(1, 9, false), run(1, 4, true)])).toEqual({
      [TESTS]: "failed failed failed",
    });
  });

  it("reads the script npm prints as the files a run was given, as the host does", () => {
    const graph = graphOf([
      testsNode(["test/error.test.js", "test/add.test.js", "test/old.test.js"]),
    ]);
    const npm = (files: string, place: string) =>
      `\n> w@1.0.0 test\n> node --test ${files}\n\n✔ errs (0.9ms)\n✖ adds (1.2ms)\n\n` +
      `✖ failing tests:\n\ntest at ${place}\n✖ adds (1.2ms)\n  AssertionError: 1 !== 2\n`;
    const command = "npm test -- test/error.test.js";
    // Impact ran one file, and the script of the project names another, which failed.
    const both = "test/error.test.js test/add.test.js test/error.test.js";
    const output = npm(both, "test/add.test.js:6:1");
    expect(said(graph, [run(1, 4, true, { command, output })])).toEqual({
      [TESTS]: "passed failed not-run",
    });
    expect(said(graph, [run(1, 4, true, { command: "npm test", output })])).toEqual({
      [TESTS]: "passed failed not-run",
    });
    // A place in a file the run was not given does not say that the one it was given passed.
    const other = npm("test/error.test.js", "file:///w/test/old.test.js:3:1");
    expect(said(graph, [run(1, 4, true, { command, output: other })])).toEqual({
      [TESTS]: "failed not-run not-run",
    });
  });

  it("a result only the host knows goes stale by the changes of the activity window", () => {
    const old = edit(1, 180, "src/money.js");
    expect(said(ledger("passed"), [old])).toEqual({ [TESTS]: "passed" });
    expect(said(ledger("passed"), [old, edit(1, 5, "src/money.js")])).toEqual({
      [TESTS]: ["stale", ago(5)],
    });
  });

  it("holds in every picture of 400 random histories", () => {
    let seed = 20261222;
    const pick = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const files = Array.from({ length: 6 }, (_, i) => `src/f${i}.js`);
    const testFiles = ["test/a.test.js", "test/b.test.js", "e2e/c.test.js"];
    const seen = new Set<string>();
    for (let round = 0; round < 400; round++) {
      const imports: [string, string][] = [];
      for (let i = 0; i < 7; i++) {
        const from = pick(6);
        imports.push([`f:${files[from]}`, `f:${files[pick(6)]}`]);
      }
      imports.push(["t:test/", `f:${files[pick(6)]}`], ["t:e2e/", `f:${files[pick(6)]}`]);
      const graph = graphOf(
        [
          ...files.map((path) => node(`f:${path}`)),
          testsNode(testFiles.slice(0, 2)),
          testsNode(testFiles.slice(2), "not-run", "t:e2e/"),
        ],
        imports,
      );
      const events = Array.from({ length: 8 }, (_, i) => {
        const [who, minutes] = [1 + pick(3), 50 - i * 5];
        if (pick(2) === 0) return edit(who, minutes, files[pick(6)]!);
        const command = ["npm test", "npm test", "npx vitest test/a.test.js", "npm run lint"][
          pick(4)
        ]!;
        const failed = pick(2) === 0;
        const output = `FAIL ${testFiles[pick(3)]} at ${files[pick(6)]}:3`;
        return pick(6) === 0
          ? untold(who, minutes, { command })
          : run(who, minutes, failed, { command, output: failed ? output : "" });
      });
      const boxes = said(graph, events);
      const below = (box: string) => {
        const reached = new Set([box]);
        for (const id of reached)
          for (const [from, to] of imports) if (from === id) reached.add(to);
        return [...reached].filter((id) => id !== box);
      };
      const tests = ["t:test/", "t:e2e/"].map((box) => ({
        nodes: below(box),
        failed: String(boxes[box]).includes("failed"),
        passed: typeof boxes[box] === "string" && !/failed|not-run|stale/.test(boxes[box]),
      }));
      const picture = JSON.stringify({ round, boxes, imports });
      const red = new Set(tests.filter((box) => box.failed).flatMap((box) => box.nodes));
      for (const box of tests)
        for (const id of box.nodes) {
          if (box.failed) expect(boxes[id], picture).not.toBe("passed");
          // Under a box that is fresh, only a failure that came after its run says otherwise.
          if (box.passed && !red.has(id) && Array.isArray(boxes[id])) {
            const failures = events.filter((e) => (e.detail as Command).failed).map((e) => e.at);
            const passes = events
              .filter((e) => (e.detail as Command).exitCode === 0)
              .map((e) => e.at);
            expect(Math.max(...failures), picture).toBeGreaterThan(Math.min(...passes));
          }
        }
      for (const says of Object.values(boxes))
        seen.add(Array.isArray(says) ? String(says[0]) : String(says));
    }
    // The histories did draw every kind of box.
    expect([...seen].join(" ")).toMatch(/(?=.*passed)(?=.*failed)(?=.*stale)(?=.*not-run)/);
  });

  it("walks the imports once for each check that decides, however many nodes ask", () => {
    const paths = Array.from({ length: 3000 }, (_, i) => `src/d${i % 50}/f${i}.js`);
    let read = 0;
    const edges = paths.slice(1).map((path, i) => ({
      from: `f:${path}`,
      get to() {
        read++;
        return `f:${paths[i]}`;
      },
    }));
    const graph = { nodes: paths.map((path) => node(`f:${path}`)), edges } as unknown as FlowGraph;
    const events = [
      ...paths.slice(0, 1500).map((path) => edit(1, 30, path)),
      run(1, 29, false),
      edit(2, 5, paths[0]!),
    ];
    const boxes = said(graph, events);
    expect(Object.keys(boxes)).toHaveLength(1501 - 1);
    expect(boxes[`f:${paths[1499]}`]).toEqual(["stale", ago(5)]);
    // And the lines are read once for a graph, however often the overlays are computed.
    said(graph, events);
    expect(read).toBe(edges.length);
  });
});
