import { beforeEach, describe, expect, it } from "vitest";
import type { AppEvent, ChangedPath } from "../../../shared/app.ts";
import type { Plan } from "../../../shared/plan.ts";
import { graphOf } from "../map/calc/graph.fixture.ts";
import { build, pastAt } from "../timeline/calc/index.ts";
import { MINUTE, NOON, made, madeCall, madePlan, madeStep } from "../timeline/calc/madeEvents.ts";
import { isOpen, keptOf, setFilter, setOpen, show, useKept } from "./open.ts";
import { findName, foldersOf, openAtFirst, pathsOf, rowsOf, treeOf } from "./rows.ts";
import { whoIsAt, whoWasAt } from "./who.ts";

const names = (tree: ReturnType<typeof treeOf>): unknown[] =>
  tree.map(({ name, inside }) => (inside ? [name, ...names(inside)] : name));
const change = (path: string, status: ChangedPath["status"] = "modified"): ChangedPath => ({
  ...{ path, status, added: 1, removed: 0 },
});

describe("the files", () => {
  const graph = {
    ...graphOf({
      files: ["src/b.ts", "src/a.ts"],
      tests: [{ path: "test/a.test.ts", result: "passed" }],
    }),
    others: ["README.md"],
  };

  it("are those of the index, with tests and what is no source", () => {
    expect(pathsOf(graph, [], null)).toEqual([
      "README.md",
      "src/a.ts",
      "src/b.ts",
      "test/a.test.ts",
    ]);
    expect(pathsOf(null, [change("a.ts")], null)).toEqual([]);
  });

  it("have those that were deleted today", () => {
    expect(pathsOf(graph, [change("src/old.ts", "deleted")], null)).toContain("src/old.ts");
  });

  it("are those of an earlier time", () => {
    const later = [change("src/b.ts")];
    const notYet = new Map([["src/b.ts", 5]]);
    expect(pathsOf(graph, later, { notYet, gone: [] })).not.toContain("src/b.ts");
    const then = pathsOf(graph, [], { notYet, gone: ["src/old.ts"] });
    expect(then).toEqual(["README.md", "src/a.ts", "src/old.ts", "test/a.test.ts"]);
  });

  it("stand after the folders, by name whatever the letters, and numbers as numbers", () => {
    const paths = [
      "z.ts",
      "B.ts",
      "a.ts",
      "src/x10.ts",
      "src/x9.ts",
      "src/in/deep/y.ts",
      "lib/q.ts",
    ];
    expect(names(treeOf(paths))).toEqual([
      ["lib", "q.ts"],
      ["src", ["in", ["deep", "y.ts"]], "x9.ts", "x10.ts"],
      ...["a.ts", "B.ts", "z.ts"],
    ]);
  });
});

describe("the rows", () => {
  const tree = treeOf(["src/in/a.ts", "src/b.ts", "c.ts"]);
  const row = (depth: number, open: boolean | null, place: number, of: number) => ({
    ...{ depth, open, place, of },
  });

  it("are what the open folders show, each with its place", () => {
    expect(rowsOf(tree, () => false).map(({ path }) => path)).toEqual(["src", "c.ts"]);
    expect(rowsOf(tree, (folder) => folder === "src")).toEqual([
      { path: "src", name: "src", ...row(0, true, 1, 2) },
      { path: "src/in", name: "in", ...row(1, false, 1, 2) },
      { path: "src/b.ts", name: "b.ts", ...row(1, null, 2, 2) },
      { path: "c.ts", name: "c.ts", ...row(0, null, 2, 2) },
    ]);
  });

  it("know the folders of a file", () => {
    expect(foldersOf("src/in/a.ts")).toEqual(["src/in", "src"]);
    expect(foldersOf("c.ts")).toEqual([]);
  });

  it("are found by the first letters of their name, and round again", () => {
    const rows = rowsOf(treeOf(["bar.ts", "baz.ts", "Foo.ts"]), () => true);
    expect(findName(rows, "b", -1)).toBe(1);
    expect(findName(rows, "b", 0)).toBe(1);
    expect(findName(rows, "b", 1)).toBe(0);
    expect(findName(rows, "ba", 1)).toBe(1);
    expect(findName(rows, "baz", 0)).toBe(1);
    expect(findName(rows, "f", 0)).toBe(2);
    expect(findName(rows, "x", 0)).toBeNull();
    expect(findName([], "x", 0)).toBeNull();
  });
});

describe("open at first", () => {
  const graph = {
    ...graphOf({
      files: ["bin/cli.ts", "src/in/a.ts", "src/b.ts", "bench/x.ts"],
      uses: [["bin/cli.ts", "src/in/a.ts"]],
      tests: [{ path: "test/a.test.ts", result: "passed" }],
    }),
    others: ["docs/notes.md"],
  };
  const tree = treeOf(pathsOf(graph, [], null));
  const at = (room: number, now: string[] = [], changed: string[] = []) =>
    [...openAtFirst(tree, graph, { now, changed }, room)].sort();

  it("are the folders whose files use each other", () => {
    // bench, bin with cli.ts, docs, src with in, a.ts and b.ts, test
    expect(at(9, ["bench/x.ts"])).toEqual(["bin", "src", "src/in"]);
  });

  it("is only the way to what matters now when these do not fit", () => {
    expect(at(8, ["bench/x.ts", "README.md"])).toEqual(["bench"]);
    expect(at(8)).toEqual([]);
  });

  it("has the way to what else changed as long as all of it fits", () => {
    // bench with x.ts, bin, docs, src, test: 6 rows; with src/in, a.ts and b.ts 9.
    const [now, changed] = [["bench/x.ts"], ["src/in/a.ts", "docs/notes.md"]];
    expect(at(8, now, ["docs/notes.md"])).toEqual(["bench", "docs"]);
    expect(at(8, now, changed)).toEqual(["bench"]);
    // What is worked on now is shown, also when that alone is more than there is room for.
    expect(at(2, [...now, "src/in/a.ts"], changed)).toEqual(["bench", "src", "src/in"]);
  });

  it("is that way too when no file uses another", () => {
    const apart = { nodes: graph.nodes, edges: [] };
    expect([...openAtFirst(tree, apart, { now: ["src/in/a.ts"], changed: [] }, 99)].sort()).toEqual(
      ["src", "src/in"],
    );
  });
});

describe("the agents at a file", () => {
  const min = (minutes: number) => NOON + minutes * MINUTE;
  const B = { call: "codex/b", actor: "codex", prompt: 2 } as const;
  const CALLS = [
    madeCall("claude-code/a", { state: "working" }),
    madeCall("codex/b"),
    madeCall("codex/copy", { run: "run-1", origin: "app" }),
  ];
  const at = (events: AppEvent[], files: string[], plan: Plan | null = null, calls = CALLS) =>
    whoIsAt(
      build(events, plan, calls),
      [],
      min(0),
      files.map((path) => change(path)),
    );
  const edit = (id: number, minute: number, path: string, more: Partial<AppEvent> = {}) =>
    made(id, "edit", min(minute), { files: [path], ...more });

  it("are those that work on it now", () => {
    expect(at([edit(1, 1, "a.ts"), edit(2, 2, "b.ts")], [])).toEqual({ "b.ts": ["claude-code"] });
  });

  it("are else those that changed it today", () => {
    const events = [
      edit(1, -5, "a.ts", B),
      edit(2, 1, "b.ts", B),
      edit(3, 2, "c.ts", B),
      edit(4, 3, "b.ts"),
      edit(5, 4, "d.ts"),
    ];
    expect(at(events, ["a.ts", "b.ts"])).toEqual({
      "b.ts": ["claude-code", "codex"],
      "d.ts": ["claude-code"],
    });
  });

  it("are not those of a change a commit holds, that failed, or that is in a copy", () => {
    const events = [
      edit(1, 1, "a.ts", B),
      made(2, "commit", min(2), { ...B, files: ["a.ts"] }),
      edit(3, 3, "a.ts"),
      edit(4, 4, "b.ts", { ...B, ok: false }),
      edit(5, 5, "b.ts", { call: "codex/copy", actor: "codex" }),
      made(6, "read", min(6), { files: ["z.ts"] }),
    ];
    expect(at(events, ["a.ts", "b.ts"])).toEqual({
      "a.ts": ["claude-code"],
      "z.ts": ["claude-code"],
    });
  });

  it("are not a conversation that ended with a step in progress (14.2)", () => {
    const ended = { at: min(6), how: "closed" } as const;
    const calls = [madeCall("claude-code/a", { ended }), madeCall("codex/b", { ended })];
    const events = [edit(1, 1, "a.ts"), edit(2, 2, "b.ts", B), edit(3, 3, "b.ts")];
    const plan = (state: "doing" | "done") =>
      madePlan([madeStep("s", { state, owners: ["claude-code/a"], started: min(0) })]);
    const files = ["a.ts", "b.ts"];
    expect(at(events, files, plan("doing"), calls)).toEqual({ "b.ts": ["codex"] });
    expect(at(events, files, plan("done"), calls)).toEqual({
      "a.ts": ["claude-code"],
      "b.ts": ["claude-code", "codex"],
    });
  });

  it("are not LEMON, which applies the result of a Run", () => {
    const merged = made(1, "merge", min(1), { call: null, actor: "other", files: ["a.ts"] });
    expect(at([merged], ["a.ts"])).toEqual({});
  });

  it("stand in the order in which they were called, whoever was there last", () => {
    const calls = [
      madeCall("claude-code/a", { state: "working", called: min(1) }),
      madeCall("codex/b", { state: "working", called: min(0) }),
    ];
    const both = (...events: AppEvent[]) => whoIsAt(build(events, null, calls), [], min(0), []);
    const [a, b] = [edit(1, 3, "a.ts"), edit(2, 4, "a.ts", B)];
    expect(both(a, b)).toEqual({ "a.ts": ["codex", "claude-code"] });
    expect(both(a, b, edit(3, 5, "a.ts"))).toEqual({ "a.ts": ["codex", "claude-code"] });
  });

  it("are at an earlier time those that were at work then", () => {
    const events = [edit(1, 1, "a.ts"), edit(2, 2, "b.ts", { ...B, until: min(9) })];
    const model = build(events, null, CALLS);
    expect(whoWasAt(model, pastAt(model, min(5)))).toEqual({ "b.ts": ["codex"] });
  });
});

describe("what is open", () => {
  beforeEach(() => useKept.setState({}, true));
  const open = (folder: string, project = "p") =>
    isOpen(keptOf(useKept.getState(), project), folder);

  it("stays with its project", () => {
    setOpen("p", ["src"], true);
    expect([open("src"), open("src", "q")]).toEqual([true, false]);
    setOpen("p", ["src"], false);
    expect(open("src")).toBe(false);
  });

  it("is everything while a filter is on, but what the person closed then", () => {
    setFilter("p", "changed");
    expect(open("src")).toBe(true);
    setOpen("p", ["src"], false);
    expect(open("src")).toBe(false);
    setFilter("p", "agents");
    expect(open("src")).toBe(true);
    setFilter("p", "all");
    expect(open("src")).toBe(false);
  });

  it("has the way to a file that was marked", () => {
    show("p", "src/in/a.ts");
    expect([open("src"), open("src/in"), open("lib")]).toEqual([true, true, false]);
  });
});
