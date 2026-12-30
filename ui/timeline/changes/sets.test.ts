import { describe, expect, it } from "vitest";
import type { AppEvent, ChangeSet } from "../../../shared/app.ts";
import { axisOf } from "./axis.ts";
import {
  blocksOf,
  chosenOf,
  inOrder,
  labelOf,
  lastChange,
  nameOf,
  rowHeight,
  ROWS,
  taskKeyOf,
  whoOf,
  type DaySet,
} from "./sets.ts";

const set = (task: string, at: number, files = 1, more: Partial<ChangeSet> = {}): ChangeSet => ({
  ...{ task, at, run: null, agents: ["codex"], reverted: false },
  files: Array.from({ length: files }, (_, i) => ({
    ...{ path: `src/${task}/${i}.ts`, status: "modified" as const, added: 1, removed: 0 },
  })),
  ...more,
});

describe("the sets of the day", () => {
  it("stand in the order of their last change", () => {
    // The host gives the last one first.
    const sets = [set("c", 3), set("b", 2), set("a", 2)];
    expect(inOrder(sets).map(({ task }) => task)).toEqual(["a", "b", "c"]);
  });

  it("belong to their agents, and without one to the person", () => {
    expect(whoOf({ agents: ["codex", "cursor"] })).toEqual(["codex", "cursor"]);
    expect(whoOf({ agents: [] })).toEqual(["me"]);
  });

  it("show the one that was chosen, else the newest", () => {
    const [a, folder, run] = [set("a", 1), set("b", 2), set("b", 3, 1, { run: "run-1" })];
    const sets = [a, folder, run];
    expect(chosenOf(sets, null, null)).toBe(run);
    expect(chosenOf(sets, "a", null)).toBe(a);
    expect(chosenOf(sets, "gone", null)).toBe(run);
    expect(chosenOf([], "a", null)).toBeNull();
    // Two sets of one task: which of them says the key.
    expect(chosenOf(sets, "b", "b ")).toBe(folder);
    expect(chosenOf(sets, "b", "b run-1")).toBe(run);
    // The way from a conversation knows the Run alone.
    expect(chosenOf([a, run, folder], "run:run-1", null)).toBe(run);
    expect(chosenOf(sets, "run:gone", null)).toBe(run);
  });
});

describe("a set of a paired computer", () => {
  const REF = "h-0000000000000001";
  const place = { computer: REF, name: "nas", project: "far", away: null };
  const there = (task: string, at: number, more: Partial<ChangeSet> = {}): DaySet => ({
    ...set(task, at, 1, more),
    far: { key: `far@${REF}`, place, until: null },
  });

  it("is told from the set here of the same step", () => {
    const [here, far] = [set("step:a", 1), there("step:a", 2)];
    const sets = [here, far];
    expect(taskKeyOf(here)).toBe(taskKeyOf(far));
    expect(chosenOf(sets, "step:a", nameOf(here))).toBe(here);
    expect(chosenOf(sets, "step:a", nameOf(far))).toBe(far);
    const keys = blocksOf(sets).map(({ key }) => key);
    expect(new Set(keys).size).toBe(2);
  });

  it("is found by the keys that the window names its work by", () => {
    const [call, prompt, run] = [
      there("call:codex/1", 1),
      there("prompt:7", 2),
      there("step:b", 3, { run: "r1" }),
    ];
    const sets = [set("call:codex/1", 1), call, prompt, set("step:b", 3, 1, { run: "r1" }), run];
    expect(taskKeyOf(call)).toBe(`call:codex/1@${REF}`);
    expect(chosenOf(sets, `call:codex/1@${REF}`, null)).toBe(call);
    expect(chosenOf(sets, "call:codex/1", null)).toBe(sets[0]);
    expect(chosenOf(sets, `prompt:7@${REF}`, null)).toBe(prompt);
    // The way from a conversation there has the key of its Run.
    expect(chosenOf(sets, `run:r1@${REF}`, null)).toBe(run);
    expect(chosenOf(sets, "run:r1", null)).toBe(sets[3]);
  });
});

describe("the rows", () => {
  it("are those of each set, also for a file that two of them changed", () => {
    const blocks = blocksOf([set("a", 1, 3), set("b", 2, 2)]);
    expect(blocks.map(({ first, rows }) => [first, rows.length])).toEqual([
      [0, 3],
      [3, 2],
    ]);
  });

  it("say how many more files a large set has", () => {
    const [block, next] = blocksOf([set("a", 1, 250), set("b", 2, 0)]);
    expect(block!.rows).toHaveLength(ROWS);
    expect(block!.rows.at(-1)).toEqual({ path: null, more: 151 });
    // One of which nothing is left has a place too.
    expect([next!.first, next!.rows]).toEqual([ROWS, [{ path: null, more: 0 }]]);
  });

  it("get lower the more there are", () => {
    expect([1, 10, 14, 200].map(rowHeight)).toEqual([36, 30, 21, 21]);
  });
});

describe("the name beside a bar", () => {
  const DAY = new Date(2026, 11, 26).getTime();
  const at = (hour: number, minute: number) => DAY + (hour * 60 + minute) * 60_000;
  const axis = axisOf([at(9, 46), at(11, 15), at(14, 30)], 190, 1226);
  const side = (time: number, wide: number) => labelOf(axis.at(time), wide, axis, 1440).side;

  it("is at the right while there is room", () => {
    expect(side(at(9, 46), 200)).toBe("right");
    expect(side(at(14, 30), 200)).toBe("right");
  });

  it("goes to the left where it would touch a pause or the edge", () => {
    expect(side(at(11, 15), 130)).toBe("left");
    expect(side(at(14, 30), 300)).toBe("left");
  });

  it("stays at the right when there is no room at the left either", () => {
    expect(side(at(9, 46), 900)).toBe("right");
  });
});

it("asks for an earlier moment up to its last change of that day", () => {
  const events = [5, 20, 25, 30].map(
    (at) => ({ at, kind: at === 25 ? "check" : "edit" }) as AppEvent,
  );
  const last = (all: readonly AppEvent[], at: number) =>
    lastChange(all, ({ kind }) => kind === "edit", 10, at);
  expect(last(events, 29)).toBe(20);
  expect(last(events, 30)).toBe(30);
  expect(last(events, 19)).toBeNull();
  expect(last([], 19)).toBeNull();
});
