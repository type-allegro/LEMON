import { describe, expect, it } from "vitest";
import type { AppEvent, ChangeSet } from "../../../shared/app.ts";
import type { FlowGraph, FlowImpact } from "../../../shared/flow.ts";
import type { Coded, Decision } from "../../../shared/journal.ts";
import { build } from "../timeline/calc/index.ts";
import { MINUTE, NOON, made, madeCall } from "../timeline/calc/madeEvents.ts";
import {
  changedAt,
  changedSinceChecks,
  decisionsFor,
  isDeleted,
  isListed,
  setsWith,
  testsOf,
} from "./about.ts";
import { doneSince } from "./finished.ts";
import { kept } from "./kept.ts";

const min = (minutes: number) => NOON + minutes * MINUTE;
const CALLS = [
  madeCall("claude-code/a"),
  madeCall("codex/b"),
  madeCall("codex/copy", { run: "run-1", origin: "app" }),
];
const B = { call: "codex/b", actor: "codex", prompt: 2 } as const;
const COPY = { call: "codex/copy", actor: "codex", prompt: 3 } as const;
/** What LEMON or the person did, in no conversation. */
const NONE = { call: null, actor: "other", prompt: null } as const;
const model = (events: AppEvent[]) => build(events, null, CALLS);

const said = (code: string, args: Coded["args"] = {}): Coded => ({ code, args, text: code });

describe("the tests of a file", () => {
  const test = (path: string, covers: Coded, result: string, time?: number) => ({
    path,
    covers,
    result: said(`flow.impact.result.${result}`, time === undefined ? {} : { time }),
  });
  const own = said("flow.impact.covers.imports", { path: "a.ts" });
  const other = said("flow.impact.covers.imports", { path: "b.ts" });
  const far = said("flow.impact.covers.reaches", { path: "a.ts", count: 2 });
  const of = (...tests: FlowImpact["tests"]) =>
    testsOf({ start: { path: "a.ts", symbol: null }, tests });

  it("begin with those that failed, then those that import it", () => {
    const tests = of(
      test("far.test.ts", far, "passed", 5),
      test("other.test.ts", other, "passed", 5),
      test("own.test.ts", own, "passed", 5),
      test("bad.test.ts", far, "failed", 5),
    );
    expect(tests.map(({ path }) => path)).toEqual([
      ...["bad.test.ts", "own.test.ts", "far.test.ts", "other.test.ts"],
    ]);
  });

  it("say what the last run says of the file now", () => {
    const states = [
      ...["passed", "passedApart", "failed", "failedBefore"],
      ...["stale", "untold", "notRun", "somethingNew"],
    ].map((result) => of(test("t", own, result, 7))[0]!.state);
    expect(states).toEqual([
      ...["passed", "passed", "failed", "failed"],
      ...["stale", "untold", "notRun", "notRun"],
    ]);
    expect(of(test("t", own, "passed", 7))[0]!.at).toBe(7);
    expect(of(test("t", own, "notRun"))[0]!.at).toBeNull();
  });
});

describe("what changed after the last checks", () => {
  const check = made(2, "check", min(2), { until: min(3), ok: true });
  const since = (...events: AppEvent[]) => changedSinceChecks(model(events));

  it("is each file once with its newest change, the newest first", () => {
    const events = [
      made(1, "edit", min(1), { files: ["before.ts"] }),
      check,
      made(3, "edit", min(4), { files: ["a.ts"] }),
      made(4, "edit", min(5), { ...B, files: ["b.ts"] }),
      made(5, "edit", min(6), { files: ["a.ts"] }),
    ];
    expect(since(...events)).toEqual([
      { path: "a.ts", at: min(6) },
      { path: "b.ts", at: min(5) },
    ]);
  });

  it("has what changed while they ran, for they may not have seen it", () => {
    expect(since(check, made(3, "edit", min(2.5), { files: ["a.ts"] }))).toHaveLength(1);
  });

  it("is nothing without checks", () => {
    expect(since(made(1, "edit", min(1), { files: ["a.ts"] }))).toEqual([]);
  });

  it("leaves out copies, edits that failed, reads and commits", () => {
    const events = [
      check,
      made(3, "edit", min(4), { ...COPY, files: ["copy.ts"] }),
      made(4, "edit", min(4), { files: ["failed.ts"], ok: false }),
      made(5, "read", min(4), { files: ["read.ts"] }),
      made(6, "commit", min(4), { files: ["saved.ts"] }),
    ];
    expect(since(...events)).toEqual([]);
  });

  it("leaves out the merge whose result these checks tested, not another one", () => {
    const tested = made(2, "check", min(2), { ...NONE, prompt: 9, until: min(3), ok: true });
    const merge = (prompt: number) =>
      made(3, "merge", min(4), { ...NONE, prompt, files: ["a.ts"], ok: true });
    expect(since(tested, merge(9))).toEqual([]);
    expect(since(tested, merge(8))).toHaveLength(1);
  });
});

describe("who changed a file", () => {
  const set = (task: string, more: Partial<ChangeSet> = {}): ChangeSet => ({
    task,
    run: null,
    at: min(50),
    agents: ["claude-code"],
    files: [{ path: "a.ts", status: "modified", added: 1, removed: 0 }],
    reverted: false,
    ...more,
  });

  it("is each set with it that was not taken back", () => {
    const sets = [
      set("prompt:1"),
      set("prompt:2", { reverted: true }),
      set("prompt:3", {
        files: [{ path: "b.ts", status: "modified", added: 1, removed: 0 }],
      }),
    ];
    expect(setsWith(sets, "a.ts").map(({ task }) => task)).toEqual(["prompt:1"]);
  });

  it("has the time of its last change of this file, else that of the set", () => {
    const events = [
      made(1, "prompt", min(0)),
      made(2, "edit", min(1), { files: ["a.ts"] }),
      made(3, "edit", min(2), { files: ["a.ts"] }),
      made(4, "edit", min(9), { files: ["b.ts"] }),
    ];
    const all = model(events);
    const { key } = all.tracks[0]!;
    expect(changedAt(all, set(key), "a.ts")).toBe(min(2));
    expect(changedAt(all, set(key), "none.ts")).toBe(min(50));
    expect(changedAt(all, set("prompt:404"), "a.ts")).toBe(min(50));
  });
});

it("names the decisions that hold for the file, open assumptions among them", () => {
  const decision = (id: number, status: Decision["status"], ...paths: string[]) =>
    ({ id, status, paths }) as Decision;
  const all = [
    decision(1, "decided", "a.ts"),
    decision(2, "assumption", "b.ts", "a.ts"),
    decision(3, "replaced", "a.ts"),
    decision(4, "retired", "a.ts"),
    decision(5, "confirmed", "b.ts"),
  ];
  expect(decisionsFor(all, "a.ts").map(({ id }) => id)).toEqual([1, 2]);
});

describe("a file that is gone", () => {
  const graph = (more: Partial<FlowGraph>) =>
    ({ nodes: [], edges: [], others: [], indexing: null, ...more }) as unknown as FlowGraph;

  it("is known only once the project is read", () => {
    const node = { id: "f:a.ts", path: "a.ts" } as FlowGraph["nodes"][number];
    const tests = { id: "t", tests: [{ path: "a.test.ts" }] } as FlowGraph["nodes"][number];
    const all = graph({ nodes: [node, tests], others: ["notes.md"] });
    for (const path of ["a.ts", "a.test.ts", "notes.md"]) expect(isListed(all, path)).toBe(true);
    expect(isListed(all, "b.ts")).toBe(false);
    expect(isListed(null, "b.ts")).toBeNull();
    const reading = graph({ indexing: { done: 1, total: 2 } as FlowGraph["indexing"] });
    expect(isListed(reading, "b.ts")).toBeNull();
  });

  it("was deleted when that is the last that happened to it", () => {
    const gone = made(1, "edit", min(1), { files: ["a.ts"], deleted: ["a.ts"] });
    const back = made(2, "edit", min(2), { files: ["a.ts"], created: ["a.ts"] });
    expect(isDeleted(model([gone]), "a.ts")).toBe(true);
    expect(isDeleted(model([gone, back]), "a.ts")).toBe(false);
    expect(isDeleted(model([{ ...gone, ...COPY }]), "a.ts")).toBe(false);
    expect(isDeleted(model([]), "a.ts")).toBe(false);
  });
});

describe("what was finished today", () => {
  const over = { state: "idle" as const };
  const calls = (ended: Record<string, number>) =>
    CALLS.map((call) => ({
      ...call,
      ...over,
      ended: ended[call.id] === undefined ? null : { at: ended[call.id]!, how: "closed" as const },
    }));
  const events = [
    made(1, "prompt", min(0)),
    made(3, "edit", min(1), { files: ["a.ts"] }),
    made(4, "check", min(2), { until: min(3), ok: false, tests: { passed: 1, total: 3 } }),
    made(5, "check", min(4), { until: min(5), ok: true, tests: { passed: 3, total: 3 } }),
    made(6, "check", min(5), { until: null, ok: null }),
    made(2, "prompt", min(6), B),
    made(7, "edit", min(7), { ...B, files: ["b.ts"] }),
    made(8, "edit", min(8), { ...NONE, actor: "person", files: ["c.ts"] }),
  ].sort((a, b) => a.at - b.at || a.id - b.id);
  const all = build(events, null, calls({ "claude-code/a": min(6), "codex/b": min(9) }));

  it("is each ended task with its last checks, the newest first, without the person's edits", () => {
    expect(doneSince(all, min(-60))).toEqual([
      { key: "prompt:2", who: ["codex"], checks: null },
      {
        key: "prompt:1",
        who: ["claude-code"],
        checks: { ok: true, tests: { passed: 3, total: 3 } },
      },
    ]);
  });

  it("is not what ended before", () => {
    expect(doneSince(all, min(6.5)).map(({ key }) => key)).toEqual(["prompt:2"]);
  });
});

it("gives the same answer again while it says the same", () => {
  let asked = 0;
  const even = kept((list: readonly number[]) => {
    asked += 1;
    return list.filter((n) => n % 2 === 0);
  });
  const list = [1, 2];
  const first = even(list);
  expect(even(list)).toBe(first);
  expect(asked).toBe(1);
  expect(even([1, 2, 3])).toBe(first);
  expect(even([4])).toEqual([4]);
});
