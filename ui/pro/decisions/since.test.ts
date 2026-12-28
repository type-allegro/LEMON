import { expect, it } from "vitest";
import type { ChangeSet } from "../../../shared/app.ts";
import type { ChangedFile } from "../timeline/calc/index.ts";
import { sumsOf } from "./since.ts";

const file = (path: string, task: string, who: ChangedFile["who"] = "codex"): ChangedFile => ({
  ...{ path, task, who, at: 1, call: null, event: 1 },
});
const set = (task: string, run: string | null, agents: ChangeSet["agents"], paths: string[]) => ({
  ...{ task, run, agents, at: 2, reverted: false },
  files: paths.map((path) => ({ path, added: 3, removed: 1 })) as unknown as ChangeSet["files"],
});

it("adds up what every task changed in a file", () => {
  const sets = [set("step:a", null, ["codex"], ["x", "y"]), set("step:b", null, ["cursor"], ["x"])];
  const sums = sumsOf([file("x", "step:a"), file("y", "step:a"), file("z", "step:a")], sets);
  expect(sums.get("x")).toEqual({ added: 6, removed: 2, agents: [] });
  expect(sums.get("y")).toEqual({ added: 3, removed: 1, agents: [] });
  // The host has not said it yet.
  expect(sums.get("z")).toEqual({ added: 0, removed: 0, agents: [] });
});

it("the agents of an applied result are those of its Run, not of the task's other edits", () => {
  const sets = [
    set("step:a", "run-1", ["codex", "claude-code"], ["x"]),
    set("step:a", null, ["cursor"], ["x"]),
  ];
  expect(sumsOf([file("x", "step:a", "other")], sets).get("x")!.agents).toEqual([
    ...["codex", "claude-code"],
  ]);
  expect(sumsOf([file("x", "step:b", "other")], sets).get("x")!.agents).toEqual([]);
});
