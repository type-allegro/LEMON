// Which files were changed, where and by whom, and which of them stand open (docs/design/canvas-timeline/
// SPEC.md 8.1).
import { describe, expect, it } from "vitest";
import type { ChangeEdit, ChangeFile } from "../../../shared/changes.ts";
import type { CodeRun } from "../../../shared/coderun.ts";
import type { FlowGraph } from "../../../shared/flow.ts";
import { build } from "../../pro/timeline/calc/index.ts";
import { A, B, made, madeCall, min } from "../../scene/testing.ts";
import { keyOf, placeAt, type Place } from "../../state/far.ts";
import * as files from "./files.ts";
import { lostSince } from "./Rewound.tsx";

const edit = (event: number, at: number, actor = "claude-code", more: object = {}): ChangeEdit =>
  ({ event, at: min(at), actor, added: 1, removed: 0, version: event, ...more }) as ChangeEdit;
const file = (path: string, edits: ChangeEdit[], more: object = {}): ChangeFile =>
  ({
    path,
    status: "modified",
    added: 1,
    removed: 0,
    base: 1,
    head: 2,
    edits,
    ...more,
  }) as ChangeFile;
const run = (more: object = {}): CodeRun =>
  ({
    ...{ id: "run", state: "working", createdAt: min(0), updatedAt: min(0), applied: null },
    agents: [
      { letter: "a", tool: "claude-code", result: { changes: [{ path: "x.ts" }] } },
      { letter: "b", tool: "codex", result: { changes: [{ path: "x.ts" }] } },
    ],
    ...more,
  }) as unknown as CodeRun;
const inBoth = (edits: ChangeEdit[]) =>
  file("x.ts", edits, {
    run: {
      by: null,
      parts: [
        { agent: "a", tool: "claude-code", added: 3, removed: 1, status: "modified" },
        { agent: "b", tool: "codex", added: 2, removed: 2, status: "modified" },
      ],
    },
  });

describe("the changed files", () => {
  it("have who changed them, the last one first, and the counts of the only place", () => {
    const [one, two] = files.changedFiles(
      [
        file("b.ts", [edit(1, 1), edit(2, 5, "codex"), edit(3, 3, "person")], { added: 9 }),
        file("a.ts", [edit(4, 2)]),
        file("c.ts", [edit(5, 2)], { reverted: {} }),
      ],
      [],
      [],
      null,
    );
    expect(one!.path).toBe("a.ts");
    expect(two!.who).toEqual(["codex", "me", "claude-code"]);
    expect(files.countsOf(two!)).toEqual({ added: 9, removed: 0 });
  });

  it("are apart in the copies of two agents, without one number for both", () => {
    const edits = [edit(1, 1, "claude-code", { agent: "a" }), edit(2, 5, "codex", { agent: "b" })];
    const copies = [{ run: run(), files: [inBoth(edits)] }];
    const [one] = files.changedFiles([], copies, [], null);
    expect(one!.places.map(({ letter, owner, counts }) => ({ letter, owner, counts }))).toEqual([
      { letter: "b", owner: "codex", counts: { added: 2, removed: 2 } },
      { letter: "a", owner: "claude-code", counts: { added: 3, removed: 1 } },
    ]);
    expect(files.countsOf(one!)).toBeNull();
    // At an earlier moment: only what was saved by then, and no count that nobody kept.
    const [then] = files.changedFiles([], copies, [], min(3));
    expect(then!.places.map(({ letter }) => letter)).toEqual(["a"]);
    const later = [...edits, edit(3, 6, "claude-code", { agent: "a" })];
    const [other] = files.changedFiles([], [{ run: run(), files: [inBoth(later)] }], [], min(3));
    expect(other!.places[0]!.counts).toBeNull();
  });

  it("of a copy are not the folder's, though the host lists them with the folder", () => {
    // The host lists a file once for each tree: the copy of an agent is another one than the folder.
    const copy = "../../data/worktrees/run/a";
    const there = file("x.ts", [edit(1, 2, "codex")], { tree: copy });
    const part = { agent: "a", tool: "codex", added: 1, removed: 0, status: "modified" };
    const listed = file("x.ts", [edit(1, 2, "codex", { agent: "a" })], { run: { parts: [part] } });
    const working = run();
    // While the work is apart the folder has not changed: the file is in the copy alone.
    const [before] = files.changedFiles(
      [there],
      [{ run: working, files: [listed] }],
      [working],
      null,
    );
    expect(before!.places.map(({ run: of, letter }) => [of, letter])).toEqual([["run", "a"]]);
    // Once it is applied the folder has it, and the copy is gone.
    const applied = run({ state: "approved", applied: { files: ["x.ts"], at: min(9) } });
    const here = file("x.ts", [edit(2, 9, "codex")], { tree: "" });
    const [after] = files.changedFiles([there, here], [], [applied], null);
    expect(after!.places.map(({ id, edits }) => [id, edits[0]!.event])).toEqual([["", 2]]);
    // A checkout that is no copy of a work stays what it was.
    const own = file("y.ts", [edit(3, 4)], { tree: "../worktrees/mine" });
    expect(files.changedFiles([own], [], [applied], null)).toHaveLength(1);
  });

  it("of an applied result are of the agents that made it", () => {
    const applied = run({ state: "approved", applied: { files: ["x.ts"], at: min(9) } });
    const [one] = files.changedFiles([file("x.ts", [edit(1, 9, "lemonade")])], [], [applied], null);
    expect(one!.who).toEqual(["claude-code", "codex"]);
  });
});

it("copies are apart until their work is over", () => {
  const applied = run({ state: "approved", applied: { files: [], at: min(9) } });
  expect(files.apart([applied], null)).toEqual([]);
  expect(files.apart([applied], min(8))).toEqual([applied]);
  expect(files.apart([applied], min(9))).toEqual([]);
  expect(files.apart([applied], min(-1))).toEqual([]);
  expect(files.apart([run()], null)).toHaveLength(1);
});

describe("the open files", () => {
  const changed = files.changedFiles(
    [
      file("src/small.ts", [edit(1, 1)], { added: 2 }),
      file("src/big.ts", [edit(2, 2)], { added: 20 }),
      file("test/huge.test.ts", [edit(3, 9)], { added: 90 }),
      file("README.md", [edit(4, 3)], { added: 5 }),
      file("test/only.test.ts", [edit(5, 4)], { added: 5 }),
    ],
    [],
    [],
    null,
  );
  const steps: Record<number, string> = { 1: "a", 2: "a", 3: "a", 4: "b", 5: "c" };
  const purpose = (event: number) => ({ step: steps[event] ?? null });
  const features = [{ steps: ["b"] }, { steps: ["a"] }, { steps: ["c"] }, { steps: ["none"] }];
  const open = (more: object = {}) =>
    files.opened(features, changed, purpose, { chosen: null, past: false, rest: null, ...more });

  it("are of each feature the one that changed most, no test, and documents last", () => {
    expect(open()).toEqual({
      file: "src/big.ts",
      tabs: ["src/big.ts", "test/only.test.ts", "README.md"],
    });
  });

  it("have the chosen one among them, or before them", () => {
    expect(open({ chosen: "README.md" }).tabs).toEqual(open().tabs);
    expect(open({ chosen: "src/small.ts" }).tabs[0]).toBe("src/small.ts");
  });

  it("begin at an earlier moment with the one that was saved last", () => {
    expect(open({ past: true })).toMatchObject({ file: "test/huge.test.ts" });
  });

  it("are the changed files without a plan, and the one that is given without a change", () => {
    const none = { chosen: null, past: false, rest: "src/a.ts" };
    expect(files.opened([], changed, () => null, none).tabs).toHaveLength(5);
    expect(files.opened(features, [], purpose, none)).toEqual({
      ...{ file: "src/a.ts", tabs: ["src/a.ts"] },
    });
    expect(files.opened([], [], purpose, { ...none, rest: null }).file).toBeNull();
  });
});

it("before a change it is the file that was read last, or that most others use", () => {
  const events = [
    made(1, "read", min(1), { files: ["a", "b"] }),
    made(2, "read", min(5), { files: ["c"] }),
  ];
  expect(files.lastRead(events, null)).toBe("c");
  expect(files.lastRead(events, min(3))).toBe("b");
  expect(files.lastRead(events, min(0))).toBeNull();
  const graph = {
    nodes: ["a", "b", "c"].map((path) => ({ id: `f:${path}`, path, level: "file" })),
    edges: [
      { from: "f:a", to: "f:c" },
      { from: "f:b", to: "f:c" },
      { from: "f:a", to: "f:b" },
    ],
  } as unknown as FlowGraph;
  expect(files.mostUsed(graph)).toBe("c");
  expect(files.mostUsed({ nodes: graph.nodes, edges: [] })).toBeNull();
});

describe("a check that failed", () => {
  const tests = { passed: 1, total: 2 };
  const events = [
    made(1, "check", min(1), { until: min(2), ok: false, tests }),
    made(2, "check", min(3), { until: min(4), ok: true, call: B, actor: "codex", tests }),
    made(3, "edit", min(5), { until: min(6), ok: true, files: ["a"] }),
  ];
  const model = build(events, null, [madeCall(A), madeCall(B)]);

  it("counts until its conversation did something about it", () => {
    expect(files.failedCheck(model, A, min(5))?.id).toBe(1);
    expect(files.failedCheck(model, A, null)).toBeNull();
    expect(files.failedCheck(model, A, min(1))).toBeNull();
    expect(files.failedCheck(model, B, null)).toBeNull();
    expect(files.failedCheck(model, null, null)).toBeNull();
  });

  it("is the last check until another one ended", () => {
    expect(files.lastCheck(events, null)?.id).toBe(2);
    expect(files.lastCheck(events, min(3))?.id).toBe(1);
    expect(files.lastCheck(events, min(1))).toBeNull();
  });
});

it("the folders stand by their names, and the files at the top last", () => {
  expect(
    files.foldersOf(["z.md", "src/b.ts", "src/A.ts", "src/io/c.ts", "lib/a10.ts", "lib/a9.ts"]),
  ).toEqual([
    {
      path: "lib",
      files: [
        { path: "lib/a9.ts", name: "a9.ts" },
        { path: "lib/a10.ts", name: "a10.ts" },
      ],
    },
    {
      path: "src",
      files: [
        { path: "src/A.ts", name: "A.ts" },
        { path: "src/b.ts", name: "b.ts" },
      ],
    },
    { path: "src/io", files: [{ path: "src/io/c.ts", name: "c.ts" }] },
    { path: "", files: [{ path: "z.md", name: "z.md" }] },
  ]);
});

it("a file that came or went after a moment is not as it is now", () => {
  const events = [
    made(1, "edit", min(1), { created: ["old"], files: ["old"] }),
    made(2, "edit", min(5), { created: ["new"], files: ["new"] }),
    made(3, "edit", min(6), { deleted: ["old", "new"], files: [] }),
    made(4, "edit", min(7), { created: ["copy"], files: ["copy"] }),
  ];
  const { notYet, gone } = files.otherwise(events, ({ id }) => id === 4, min(3));
  expect([...notYet.keys()]).toEqual(["new"]);
  expect(gone).toEqual(["old"]);
});

describe("the work that going back loses", () => {
  const steps = [
    { id: "a", name: "A", ended: min(9) },
    { id: "b", name: "B", ended: null },
    { id: "c", name: "C", ended: min(3) },
  ];
  const saved = (id: number, at: number, step: string | null, more: object = {}) =>
    made(id, "edit", min(at), { ok: true, step, files: ["x"], ...more });
  const NAS = placeAt("h-00000000000000a1", "far-one");
  const STUDIO = placeAt("h-00000000000000a2", "far-one");
  /** A file that was saved in the folder of a paired computer. */
  const there = (on: Place, id: number, ...rest: [number, string | null, object?]) =>
    saved(keyOf(on, id), ...rest);
  const folder = (on: Place) => keyOf(on, on.project);

  it("is what was saved after the moment, by the step, and stands in the folder here", () => {
    const events = [
      saved(1, 2, "c"),
      saved(2, 6, "a"),
      saved(3, 7, "b"),
      saved(4, 8, "b", { ok: false }),
      saved(5, 5, null, { actor: "person", call: null }),
      saved(6, 6, "b", { until: null }),
    ];
    expect(lostSince(events, steps, min(4))).toEqual([
      {
        folder: null,
        saved: min(7),
        lost: [
          { id: ":person", who: "me", name: null, at: min(5) },
          { id: "b", who: "claude-code", name: "B", at: min(7) },
          { id: "a", who: "claude-code", name: "A", at: min(9) },
        ],
      },
    ]);
    expect(lostSince(events, steps, min(8))).toEqual([{ folder: null, saved: 0, lost: [] }]);
  });

  it("stands in the folder of the computer it was saved on, also where two worked on one step", () => {
    const events = [
      saved(1, 5, "b"),
      // The hosts count for themselves, so the same ID is given twice.
      there(NAS, 1, 6, "b", { actor: "codex" }),
      saved(2, 7, "a"),
      there(NAS, 2, 8, "a"),
    ];
    expect(lostSince(events, steps, min(4))).toEqual([
      {
        folder: null,
        saved: min(7),
        lost: [
          { id: "b", who: "claude-code", name: "B", at: min(5) },
          { id: "a", who: "claude-code", name: "A", at: min(9) },
        ],
      },
      {
        folder: folder(NAS),
        saved: min(8),
        lost: [
          { id: "b", who: "codex", name: "B", at: min(6) },
          { id: "a", who: "claude-code", name: "A", at: min(9) },
        ],
      },
    ]);
  });

  it("on no step is told by who did it, on each computer for itself", () => {
    const own = { actor: "person", call: null };
    const events = [saved(1, 5, null, own), there(NAS, 1, 6, null, own), there(NAS, 2, 7, null)];
    expect(
      lostSince(events, steps, min(4)).map(({ folder, lost }) => [
        folder,
        lost.map(({ id, who, name, at }) => [id, who, name, at]),
      ]),
    ).toEqual([
      [null, [[":person", "me", null, min(5)]]],
      [
        folder(NAS),
        [
          [":person", "me", null, min(6)],
          [":claude-code", "claude-code", null, min(7)],
        ],
      ],
    ]);
  });

  it("has no group of a computer without work after the moment, and always one of this computer", () => {
    const events = [there(NAS, 1, 3, "b"), there(STUDIO, 1, 6, "b")];
    expect(lostSince(events, steps, min(4)).map(({ folder }) => folder)).toEqual([
      null,
      folder(STUDIO),
    ]);
    expect(lostSince(events, steps, min(4))[0]!.lost).toEqual([]);
  });

  it("tells two folders of one computer apart", () => {
    const other = placeAt(NAS.computer, "far-two");
    const events = [there(NAS, 1, 5, "a"), there(other, 1, 6, "a")];
    expect(lostSince(events, steps, min(4)).map(({ folder }) => folder)).toEqual([
      null,
      folder(NAS),
      folder(other),
    ]);
  });

  it("is only what was saved later in a folder that went back already", () => {
    const events = [there(NAS, 1, 5, "a"), there(NAS, 2, 6, "b")];
    const went = { [folder(NAS)]: min(6) };
    expect(lostSince(events, steps, min(4), went)[1]).toEqual({
      ...{ folder: folder(NAS), saved: min(6), lost: [] },
    });
    const more = [...events, there(NAS, 3, 7, "b"), there(STUDIO, 1, 5, "c")];
    const [, nas, studio] = lostSince(more, steps, min(4), went);
    expect(nas!.lost.map(({ id, at }) => [id, at])).toEqual([["b", min(7)]]);
    expect(studio!.lost).toHaveLength(1);
  });
});
