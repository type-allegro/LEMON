import { expect, it } from "vitest";
import type { CodeRun } from "../../../shared/coderun.ts";
import { copiesOf } from "./asked.ts";

type Agent = CodeRun["agents"][number];
const run = (id: string, createdAt: number, state: string, branches: string[]) =>
  ({
    ...{ id, createdAt, state },
    agents: branches.map(
      (branch, i) => ({ letter: "ab"[i], branch, tool: i ? "claude-code" : "codex" }) as Agent,
    ),
  }) as CodeRun;

it("the copies stand in the order in which they were made, each with the name of its branch (12.10)", () => {
  const copies = copiesOf([
    run("late", 20, "running", ["lemonade/dates"]),
    run("early", 10, "blocked", ["lemonade/csv-codex", "lemonade/csv-claude"]),
  ]);
  expect(copies).toEqual([
    {
      ...{ id: "early/a", run: "early", letter: "a", agent: "codex" },
      ...{ name: "csv-codex", branch: "lemonade/csv-codex" },
    },
    {
      ...{ id: "early/b", run: "early", letter: "b", agent: "claude-code" },
      ...{ name: "csv-claude", branch: "lemonade/csv-claude" },
    },
    {
      ...{ id: "late/a", run: "late", letter: "a", agent: "codex" },
      ...{ name: "dates", branch: "lemonade/dates" },
    },
  ]);
});

it("work that was applied, given up or replaced has no copy any more", () => {
  const states = ["approved", "rejected", "cancelling", "cancelled", "superseded"];
  expect(copiesOf(states.map((state, i) => run(state, i, state, ["lemonade/x"])))).toEqual([]);
});
