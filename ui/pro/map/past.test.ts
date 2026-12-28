import { describe, expect, it } from "vitest";
import type { AppEvent, Call } from "../../../shared/app.ts";
import type { FlowGraph } from "../../../shared/flow.ts";
import { build, pastAt } from "../timeline/calc/index.ts";
import { checksThen, laterFiles, lastRun } from "./past.ts";

const event = (kind: AppEvent["kind"], at: number, more: Partial<AppEvent> = {}): AppEvent =>
  ({
    ...{ id: at, at, until: at, call: "a", actor: "codex", kind, files: [], created: [] },
    ...{ deleted: [], tests: null, ok: true },
    ...more,
  }) as unknown as AppEvent;
const check = (at: number, passed: number, more: Partial<AppEvent> = {}) =>
  event("check", at, { until: at + 5, tests: { passed, total: 10 }, ...more });
const calls = [
  { id: "a", run: null },
  { id: "copy", run: "r" },
] as Call[];

describe("the last run of the tests", () => {
  it("is the one that ended last, of the project and not of a copy", () => {
    const events = [check(10, 8), check(20, 9), check(30, 1, { call: "copy" })];
    expect(lastRun({ events, calls })).toEqual({ passed: 9, total: 10, at: 25, ok: true });
    expect(lastRun({ events, calls }, 24)).toEqual({ passed: 8, total: 10, at: 15, ok: true });
    expect(lastRun({ events, calls }, 14)).toBeNull();
  });
  it("is the same answer until another one ends", () => {
    const events = [check(10, 8), check(20, 9)];
    expect(lastRun({ events, calls }, 16)).toBe(lastRun({ events, calls }, 24));
    expect(lastRun({ events, calls }, 25)).not.toBe(lastRun({ events, calls }, 24));
  });
  it("tells of a check that failed though all of its tests passed", () => {
    const events = [check(10, 10), check(20, 10, { ok: false })];
    expect(lastRun({ events, calls })).toEqual({ passed: 10, total: 10, at: 25, ok: false });
  });
  it("does not count one that goes on or said no numbers", () => {
    const events = [check(10, 8), check(20, 9, { until: null }), check(30, 9, { tests: null })];
    expect(lastRun({ events, calls })!.at).toBe(15);
  });
});

describe("the checks of an earlier time", () => {
  const node = (path: string, state: "passed" | "stale", at: number) => ({
    ...{ node: `f:${path}`, state, at, check: 1 },
    text: { code: "x", args: {}, text: "x" },
  });
  const nodes = [node("a", "passed", 10), node("b", "stale", 10), node("c", "passed", 50)];
  const graph: Pick<FlowGraph, "checks"> = { checks: { seq: 1, nodes, tests: [], began: {} } };
  const then = (at: number) =>
    checksThen(graph, { events: [event("read", 12), event("edit", 30)] }, at).checks!.nodes.map(
      ({ node: id, state }) => `${id} ${state}`,
    );

  it("leaves out what was checked later, and is older than a change only after one", () => {
    expect(then(20)).toEqual(["f:a passed", "f:b passed"]);
    expect(then(40)).toEqual(["f:a passed", "f:b stale"]);
    expect(then(60)).toHaveLength(3);
    expect(checksThen({}, { events: [] }, 5)).toEqual({});
  });
});

it("says when each file of now came that was not there yet", () => {
  const events = [
    event("edit", 10, { created: ["old.ts"] }),
    event("edit", 20, { created: ["new.ts", "gone.ts"] }),
    event("edit", 30, { created: ["new.ts"] }),
  ];
  const past = pastAt(build(events, null, []), 15);
  expect([...laterFiles(past, new Set(["old.ts", "new.ts"]))]).toEqual([["new.ts", 20]]);
});
