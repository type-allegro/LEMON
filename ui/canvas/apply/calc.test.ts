import { describe, expect, it } from "vitest";
import type { AppEvent, ChangeSet } from "../../../shared/app.ts";
import {
  appliedOf,
  chosenOf,
  earlierOf,
  groupsOf,
  ownFiles,
  REST,
  shortNames,
  sumOf,
  type ResultFile,
  takenOf,
} from "./calc.ts";

const plan = {
  steps: [
    { id: "s1", feature: "f1" },
    { id: "s2", feature: "f2" },
    { id: "s3", feature: "f2" },
  ],
  features: [
    { id: "f1", name: "First", percent: 100 },
    { id: "f2", name: "Second", percent: 40 },
  ],
} as unknown as Parameters<typeof groupsOf>[1];
const file = (path: string, added = 1, removed = 0): ResultFile => ({ path, added, removed });
const setOf = (task: string, at: number, paths: string[], more: Partial<ChangeSet> = {}) =>
  ({
    ...{ task, at, agents: ["codex"], run: null, reverted: null },
    files: paths.map((path) => file(path)),
    ...more,
  }) as unknown as ChangeSet;
const edit = (step: string | null, at: number, files: string[], more: Partial<AppEvent> = {}) =>
  ({ kind: "edit", step, at, files, ok: true, ...more }) as AppEvent;

const pathsOf = (groups: readonly { id: string; files: readonly ResultFile[] }[]) =>
  groups.map(({ id, files }) => [id, files.map(({ path }) => path)]);

describe("the files of a result by feature", () => {
  it("puts a file with the feature of the step that changed it last", () => {
    const groups = groupsOf(
      [file("a", 5, 2), file("b", 3), file("c", 1, 1)],
      plan,
      [setOf("step:s1", 10, ["a", "b"]), setOf("step:s2", 20, ["b", "c"])],
      [],
      "The work",
    );
    expect(pathsOf(groups)).toEqual([
      ["f1", ["a"]],
      ["f2", ["b", "c"]],
    ]);
    expect(groups[0]).toMatchObject({ name: "First", percent: 100, added: 5, removed: 2 });
    expect(groups[1]).toMatchObject({ name: "Second", percent: 40, added: 4, removed: 1 });
  });

  it("knows the work in a copy by its edits, which no set of the day has", () => {
    const edits = [
      edit("s1", 10, ["a"]),
      edit("s3", 30, ["a", "b"]),
      edit("s1", 40, ["b"], { ok: false }),
      edit("s1", 40, ["b"], { denied: true } as Partial<AppEvent>),
      edit(null, 50, ["b"]),
    ];
    const groups = groupsOf([file("a"), file("b")], plan, [], edits, "The work");
    expect(pathsOf(groups)).toEqual([["f2", ["a", "b"]]]);
  });

  it("has the files of a feature in the order in which the work came to them", () => {
    const edits = [edit("s1", 10, ["z"]), edit("s1", 20, ["a"]), edit("s1", 30, ["z"])];
    const groups = groupsOf([file("a"), file("z")], plan, [], edits, "The work");
    expect(pathsOf(groups)).toEqual([["f1", ["z", "a"]]]);
  });

  it("has the files of no step in one group under the title of the work, as the last", () => {
    const sets = [
      setOf("step:s2", 10, ["b"]),
      setOf("step:gone", 20, ["b", "c"]),
      setOf("own", 30, ["b"]),
      setOf("step:s1", 40, ["b"], { reverted: 50 } as unknown as Partial<ChangeSet>),
    ];
    const groups = groupsOf([file("b"), file("c"), file("d")], plan, sets, [], "The work");
    expect(pathsOf(groups)).toEqual([
      ["f2", ["b"]],
      [REST, ["c", "d"]],
    ]);
    expect(groups[1]).toMatchObject({ name: "The work", percent: null });
  });

  it("has every file once", () => {
    const files = ["a", "b", "c", "d"].map((path) => file(path));
    const edits = [edit("s1", 1, ["a", "b"]), edit("s2", 2, ["b", "c"])];
    const all = groupsOf(files, plan, [], edits, "The work").flatMap((group) => group.files);
    expect(all.map(({ path }) => path).sort()).toEqual(["a", "b", "c", "d"]);
  });
});

describe("what of it is chosen", () => {
  const edits = [edit("s1", 1, ["a"]), edit("s2", 2, ["b", "c"])];
  const groups = groupsOf([file("a"), file("b"), file("c")], plan, [], edits, "The work");

  it("is all of it at first", () => {
    const chosen = chosenOf(groups, {}, []);
    expect(chosen.files.map(({ path }) => path)).toEqual(["a", "b", "c"]);
    expect(chosen.left).toEqual([]);
  });

  it("leaves out the files of a feature that is turned off", () => {
    const chosen = chosenOf(groups, { f2: false }, []);
    expect(pathsOf(chosen.groups)).toEqual([["f1", ["a"]]]);
    expect(pathsOf(chosen.left)).toEqual([["f2", ["b", "c"]]]);
  });

  it("has a feature with a file that other work touches off, until the person turns it on", () => {
    expect(chosenOf(groups, {}, ["c"]).groups.map(({ id }) => id)).toEqual(["f1"]);
    expect(chosenOf(groups, { f2: true }, ["c"]).left).toEqual([]);
  });

  it("is what an approval took once it is applied", () => {
    const chosen = appliedOf(groups, ["b", "c"]);
    expect(pathsOf(chosen.groups)).toEqual([["f2", ["b", "c"]]]);
    expect(chosen.files.map(({ path }) => path)).toEqual(["b", "c"]);
  });

  it("has of a feature the files alone that are in the folder, and one that was left out whole", () => {
    const taken = takenOf(groups, ["c"]);
    expect(pathsOf(taken)).toEqual([
      ["f1", ["a"]],
      ["f2", ["c"]],
    ]);
    expect(taken[1]).toMatchObject(sumOf([file("c")]));
    expect(pathsOf(appliedOf(taken, ["c"]).left)).toEqual([["f1", ["a"]]]);
  });
});

describe("what went into the folder before", () => {
  const files = [file("a"), file("b")];
  it("is the three newest sets that are no part of the result, the oldest first", () => {
    const sets = [
      setOf("prompt:1", 10, ["a"]),
      setOf("prompt:2", 20, ["x"]),
      setOf("own", 40, ["b"], { agents: [] }),
      setOf("prompt:3", 30, ["y"], { agents: ["cursor"] }),
      setOf("step:s1", 50, ["a", "b"]),
      setOf("step:s2", 60, ["a", "x"]),
      setOf("run:r1", 70, ["x"], { run: "r1" }),
      setOf("prompt:4", 80, ["x"], { reverted: 90 } as unknown as Partial<ChangeSet>),
    ];
    expect(earlierOf(sets, "r1", plan, files)).toEqual([
      { task: "prompt:3", at: 30, who: "cursor" },
      { task: "own", at: 40, who: "me" },
      { task: "step:s2", at: 60, who: "codex" },
    ]);
  });
});

it("a folder in the way is no file of the person", () => {
  expect(ownFiles(["build/", "src/budget.mjs", "dist/app.js/cache/"])).toEqual(["src/budget.mjs"]);
  expect(ownFiles(["build/"])).toEqual([]);
  expect(ownFiles(undefined)).toEqual([]);
});

it("two files that would read the same keep their folder", () => {
  expect(shortNames(["src/a.ts", "src/b/index.ts", "lib/index.ts", "index.ts"])).toEqual([
    "a.ts",
    "b/index.ts",
    "lib/index.ts",
    "index.ts",
  ]);
});
