import { describe, expect, it } from "vitest";
import type { ChangeSet } from "../../../shared/app.ts";
import { lastChanges } from "./changed.ts";

const set = (at: number, agents: ChangeSet["agents"], paths: string[], reverted = false) => ({
  ...{ task: `step:${at}`, run: null, at, agents, reverted },
  files: paths.map((path) => ({ path, status: "modified" as const, added: 1, removed: 0 })),
});

describe("lastChanges", () => {
  it("names who changed a file last, in whatever order the sets come", () => {
    const last = lastChanges([
      set(10, ["codex"], ["a.ts", "b.ts"]),
      set(30, [], ["b.ts"]),
      set(20, ["cursor"], ["a.ts"]),
    ]);
    expect(last.get("a.ts")).toEqual({ who: ["cursor"], at: 20 });
    // The person's own edit has nobody to name.
    expect(last.get("b.ts")).toEqual({ who: [], at: 30 });
  });
  it("leaves out what was taken back: its lines are not on the sheet", () => {
    const last = lastChanges([
      set(20, ["cursor"], ["a.ts", "b.ts"], true),
      set(10, ["codex"], ["a.ts"]),
    ]);
    expect([...last]).toEqual([["a.ts", { who: ["codex"], at: 10 }]]);
  });
});
