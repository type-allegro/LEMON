// What the map says about each step (docs/desktop.md 5.9, 8.1, 11.2, 11.6 and 11.8).
import { describe, expect, it } from "vitest";
import type { Reason } from "../../shared/plan.ts";
import { call, plan, request, step } from "../state/testing.ts";
import {
  REASON_MS,
  agentsOf,
  atWork,
  counted,
  doneBy,
  endedCalls,
  featureRows,
  isStopped,
  marks,
  onTop,
  versionOf,
  waitsOn,
  workOf,
} from "./model.ts";

const why = (kind: Reason["kind"], at: number): Reason => ({
  kind,
  at,
  text: "because",
  conversation: "codex/1",
});
const none: ReadonlySet<string> = new Set();
const feature = (id: string, order: number, percent = 0) => ({
  ...{ id, name: id, after: [], order, percent },
});

describe("the agents of a step", () => {
  it("stand once each, in the order of their conversations", () => {
    expect(agentsOf(["codex/a", "claude-code/b", "codex/c"])).toEqual(["codex", "claude-code"]);
  });
  it("are only those LEMON knows", () => {
    expect(agentsOf(["", "somebody", "other/1", "cursor/2"])).toEqual(["cursor"]);
  });
});

describe("the version in a title", () => {
  it("is the number of a title that says nothing else", () => {
    const titles = ["0.4", "v0.4", "Version 0.4", "version v0.4", "Release 0.4", "0.4 release"];
    const korean = ["0.4 버전", "버전 0.4", "0.4 릴리스", "0.4 출시", " 0.4버전 "];
    for (const title of [...titles, ...korean]) expect(versionOf(title), title).toBe("0.4");
    expect(versionOf("v2.10.3")).toBe("2.10.3");
  });
  it("is missing in every other title", () => {
    for (const title of [
      ...["Version 4", "4", "Ready", "", "v0.4-beta", "0.4 and 0.5", "0.4%", "Pay 0.4 cents"],
      ...["Version 0.4 with limits", "Fix 0.4", "0.4 버전 계획", "한도 0.4", "0.4."],
    ])
      expect(versionOf(title), title).toBe(null);
  });
});

describe("the marks of a change", () => {
  const added = step("new", { reason: why("added", 1000) });

  it("stay on a new step for ten minutes, also when it starts", () => {
    const doing = step("begun", { state: "doing", reason: why("split", 1000) });
    const all = plan("p", [step("old"), added, doing]);
    expect(marks(all, 1000 + REASON_MS - 1).came).toEqual(["new", "begun"]);
    expect(marks(all, 1000 + REASON_MS).came).toEqual([]);
  });

  it("go from a step that is finished, and never stand on one that was only moved", () => {
    const all = plan("p", [
      step("ready", { state: "done", reason: why("added", 1000) }),
      step("moved", { reason: why("moved", 1000) }),
      step("larger", { reason: why("resized", 1000) }),
    ]);
    expect(marks(all, 1001).came).toEqual([]);
  });

  it("stay on a dropped step until the plan is changed again, not until the next report", () => {
    const dropped = step("gone", { state: "dropped", reason: why("dropped", 5000) });
    const same = step("instead", { reason: why("added", 5000) });
    const later = step("later", { reason: why("resized", 5001) });
    const hour = 5000 + 60 * 60_000;
    expect(marks(plan("p", [dropped, same], { updated: hour }), hour).went).toEqual(["gone"]);
    expect(marks(plan("p", [dropped, same, later]), 5002).went).toEqual([]);
  });

  it("are none in a plan without steps", () => {
    expect(marks(plan("p", []), 1)).toEqual({ came: [], went: [] });
  });
});

describe("the requests of a plan", () => {
  const first = request("first", { step: "a", at: 1 });
  const second = request("second", { step: "a", at: 2 });
  const other = request("other", { step: "a", project: "two", at: 0 });
  const plain = request("plain", { step: null, at: 3 });

  it("stand on their steps, the oldest of each, and only those of the project", () => {
    const waits = waitsOn([other, first, second, plain], "one");
    expect([...waits]).toEqual([["a", first]]);
  });

  it("colour no step when the agent goes on without the answer", () => {
    const aside = request("aside", { step: "a", at: 0, goesOn: true });
    expect([...waitsOn([aside, first], "one")]).toEqual([["a", first]]);
    expect(waitsOn([aside], "one").size).toBe(0);
  });

  it("have one on top: the one that was opened, else the oldest", () => {
    expect(onTop([first, second], "second")).toBe(second);
    expect(onTop([first, second], "closed long ago")).toBe(first);
    expect(onTop([], null)).toBeNull();
  });
});

describe("the agents at work", () => {
  const of = (id: string, state: "working" | "waiting" | "idle" | "ended", run: string | null) =>
    call(id, { state, run });
  const result = request("result", {
    ...{ kind: "apply", via: "run" },
    detail: {
      ...{ kind: "apply", run: "r", files: [], checks: null },
      ...{ changed: false, shared: null, blocked: null },
    },
  });
  const tool = request("tool", { call: "codex/b" });

  it("have a turn, also one that waits for an answer", () => {
    const calls = [of("claude-code/a", "working", null), of("codex/b", "waiting", null)];
    expect(atWork(calls, [tool])).toEqual(["claude-code", "codex"]);
    // Another file of its copy can wait for the person beside that (7.14).
    expect(atWork([of("codex/b", "waiting", "r")], [result, tool])).toEqual(["codex"]);
    expect(atWork([of("codex/b", "idle", null), of("cursor/c", "ended", null)], [])).toEqual([]);
  });

  it("are through with a result that waits for the person", () => {
    const calls = [of("codex/b", "waiting", "r"), of("claude-code/a", "working", null)];
    expect(atWork(calls, [result])).toEqual(["claude-code"]);
    expect(atWork(calls.slice(0, 1), [result])).toEqual([]);
  });
});

describe("a step whose conversation has ended", () => {
  const ended = endedCalls([
    call("codex/1", { state: "ended" }),
    call("claude-code/2", { state: "idle" }),
  ]);
  it("stands still when everyone who worked on it has left", () => {
    const doing = { state: "doing", owners: ["codex/1"] } as const;
    expect(isStopped({ ...doing, owners: ["codex/1"] }, ended)).toBe(true);
    expect(isStopped({ ...doing, owners: ["codex/1", "claude-code/2"] }, ended)).toBe(false);
  });
  it("goes on when nobody is named, or somebody LEMON does not know", () => {
    expect(isStopped({ state: "doing", owners: [] }, ended)).toBe(false);
    expect(isStopped({ state: "doing", owners: ["cursor/9"] }, ended)).toBe(false);
  });
  it("is one in progress: a finished one stays finished", () => {
    expect(isStopped({ state: "done", owners: ["codex/1"] }, ended)).toBe(false);
  });
});

describe("the agent of a finished step", () => {
  const done = (id: string, owners: string[], after: string[] = []) =>
    step(id, { state: "done", owners, after });

  it("is named where several agents worked beside each other", () => {
    const all = plan("p", [
      done("one", ["codex/1"]),
      done("two", ["claude-code/2"]),
      done("join", ["codex/1", "claude-code/2"], ["one", "two"]),
      done("last", ["codex/1"], ["join"]),
    ]);
    expect([...doneBy(all)]).toEqual([
      ["one", "codex"],
      ["two", "claude-code"],
    ]);
  });

  it("is not named where one agent did them, or in another feature", () => {
    const alone = plan("p", [done("one", ["codex/1"]), done("two", ["codex/2"])]);
    expect(doneBy(alone).size).toBe(0);
    const apart = plan("p", [
      done("one", ["codex/1"]),
      { ...done("two", ["claude-code/2"]), feature: "g" },
    ]);
    expect(doneBy(apart).size).toBe(0);
  });

  it("is named beside one that is still being worked on", () => {
    const all = plan("p", [
      done("one", ["codex/1"]),
      step("two", { state: "doing", owners: ["claude-code/2"] }),
    ]);
    expect([...doneBy(all)]).toEqual([["one", "codex"]]);
  });
});

describe("the step the map follows", () => {
  const steps = [
    step("early", { state: "doing", started: 1, owners: ["codex/1"] }),
    step("late", { state: "doing", started: 9, owners: ["codex/2"] }),
    step("ready", { state: "done", started: 20 }),
  ];
  it("is the one of the request on top", () => {
    expect(workOf(steps, "early", none)?.id).toBe("early");
  });
  it("is else what began last, without those that stand still", () => {
    expect(workOf(steps, null, none)?.id).toBe("late");
    expect(workOf(steps, "not in this plan", new Set(["codex/2"]))?.id).toBe("early");
    expect(workOf([step("todo")], null, none)).toBeNull();
  });
});

describe("the rows of the narrow window", () => {
  const all = plan(
    "p",
    [
      step("a1", { feature: "a", state: "done" }),
      step("a2", { feature: "a", state: "doing", started: 2 }),
      step("b1", { feature: "b" }),
      step("c1", { feature: "c", state: "done" }),
      step("d1", { feature: "d", state: "doing", owners: ["codex/1"] }),
      step("e1", { feature: "e", state: "dropped" }),
      step("f1", { feature: "f", state: "done" }),
      step("f2", { feature: "f" }),
    ],
    { features: ["f", "e", "d", "c", "b", "a"].map((id, i) => feature(id, 6 - i)) },
  );
  const rows = (asking: string | null, ...waiting: string[]) =>
    featureRows(
      all,
      waitsOn(
        waiting.map((id) => request(id, { step: id })),
        "one",
      ),
      asking,
      new Set(["codex/1"]),
    );

  it("stand in the order of the plan, without a feature whose steps were all dropped", () => {
    expect(rows(null).map((row) => row.feature.id)).toEqual(["a", "b", "c", "d", "f"]);
  });
  it("say how each feature stands and what is being done in it", () => {
    expect(rows(null).map((row) => [row.look, row.step?.id ?? null, row.stopped])).toEqual([
      ["doing", "a2", false],
      ["todo", null, false],
      ["done", null, false],
      ["doing", "d1", true],
      ["doing", null, false],
    ]);
  });
  it("are yellow where the person is waited for, the strongest where the open card belongs", () => {
    const [a, b] = rows("b1", "a2", "b1");
    expect([a?.look, a?.later, a?.step?.id]).toEqual(["waiting", true, "a2"]);
    expect([b?.look, b?.later, b?.step?.id]).toEqual(["waiting", false, "b1"]);
    expect(rows(null, "a2")[0]?.later).toBe(false);
  });
});

it("a dropped step does not count", () => {
  expect(counted(plan("p", [step("a", { state: "dropped" }), step("b")]))).toBe(1);
  expect(counted(plan("p", [step("a", { state: "dropped" })]))).toBe(0);
});
