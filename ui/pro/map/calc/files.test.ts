import { describe, expect, it } from "vitest";
import { callLines } from "./calls.ts";
import { fitsOn, layout, shortenPath } from "./files.ts";
import { graphOf, projectOfSize, type Made } from "./graph.fixture.ts";
import type { Box, FileMark, Layout, MapInput, Row } from "./types.ts";

const ROOM = { w: 874, h: 551 };
const mark = (more: Partial<FileMark>): FileMark => ({
  work: null,
  next: false,
  change: null,
  check: null,
  reach: null,
  later: null,
  ...more,
});
const WAIT = mark({ work: { kind: "wait", who: ["codex"], since: 1, until: null } });
const CHANGED = mark({ change: { status: "modified", added: 5, removed: 1 } });

/** The shape of the approved screens: an entry, what it uses, and what stands apart. */
const SMALL: Made = {
  files: [
    "bin/cli.ts",
    "bench/report.ts",
    "src/budget.ts",
    "src/commands/add.ts",
    "src/commands/list.ts",
    "src/core/money.ts",
    "src/io/csv.ts",
    "src/io/store.ts",
  ],
  uses: [
    ["bin/cli.ts", "src/commands/add.ts"],
    ["bin/cli.ts", "src/commands/list.ts"],
    ["src/commands/add.ts", "src/budget.ts"],
    ["src/budget.ts", "src/io/store.ts"],
    ["src/budget.ts", "src/core/money.ts"],
    ["src/commands/list.ts", "src/io/store.ts"],
  ],
  entries: ["bin/cli.ts"],
  tests: [
    { path: "test/a.test.ts", result: "passed" },
    { path: "test/b.test.ts", result: "failed" },
  ],
  others: ["README.md", "package.json"],
};
const inputOf = (made: Made, more: Partial<MapInput> = {}): MapInput => ({
  graph: graphOf(made),
  project: "demo",
  room: ROOM,
  others: made.others ?? [],
  ...more,
});
const boxOf = (drawn: Layout, id: string): Box => {
  const box = drawn.boxes.find((one) => one.id === id);
  if (!box) throw new Error(`no box ${id} in ${drawn.boxes.map((b) => b.id).join(" ")}`);
  return box;
};
const names = (rows: readonly Row[]) =>
  rows.map((row) =>
    row.kind === "file" ? row.path : row.kind === "rest" ? `+${row.files}` : "tests",
  );

describe("the level Files", () => {
  const drawn = layout(inputOf(SMALL));

  it("has the columns by the direction of use, from the entry point", () => {
    const col = (id: string) => boxOf(drawn, id).col;
    expect(["bin/", "src/commands/", "src/", "src/io/"].map(col)).toEqual([0, 1, 2, 3]);
    expect(col("src/core/")).toBe(3);
  });
  it("has the sizes of the approved screens", () => {
    const box = boxOf(drawn, "src/commands/");
    expect([box.w, box.h, box.rows.map((row) => row.y)]).toEqual([176, 77, [28, 52]]);
    const own = boxOf(drawn, "src/");
    expect([own.title, own.h, own.rows[0]!.y]).toEqual([null, 26, 1]);
    expect([boxOf(drawn, "bin/").x, box.x]).toEqual([20, 240]);
  });
  it("puts what nothing uses and that uses nothing below", () => {
    const bottom = Math.max(...drawn.frames.map((frame) => frame.y + frame.h));
    const below = ["/", "bench/", "tests"].map((id) => boxOf(drawn, id));
    expect(below.every((box) => box.y >= bottom + 34)).toBe(true);
    expect(below.map((box) => box.title)).toEqual(["demo", "bench", "test"]);
  });
  it("has one box for the tests, with their numbers and the file that failed only by its check", () => {
    const run = { passed: 1, total: 2, at: 9, ok: false };
    const failed = mark({ check: { state: "failed", at: 1 } });
    const input = inputOf(SMALL, { run, marks: new Map([["test/b.test.ts", failed]]) });
    const box = boxOf(layout(input), "tests");
    expect(box.rows[0]).toMatchObject({
      kind: "tests",
      numbers: { files: 2, passed: 1, failed: 1, run },
    });
    expect(names(box.rows)).toEqual(["tests", "test/b.test.ts"]);
    expect(names(boxOf(drawn, "tests").rows)).toEqual(["tests"]);
  });
  it("says nothing of the tests of now at an earlier time without a run", () => {
    const numbersOf = (more: Partial<MapInput>) =>
      boxOf(layout(inputOf(SMALL, more)), "tests").rows[0];
    const numbers = (passed: number) => ({ numbers: { files: 2, passed, run: null } });
    expect(numbersOf({})).toMatchObject(numbers(1));
    expect(numbersOf({ isPast: true })).toMatchObject(numbers(0));
  });
  it("names a test that somebody is at or that is marked, not one a request would change", () => {
    const rows = (more: Partial<MapInput>) =>
      names(boxOf(layout(inputOf(SMALL, more)), "tests").rows);
    const at = (one: FileMark) => rows({ marks: new Map([["test/b.test.ts", one]]) });
    expect(at(mark({ next: true }))).toEqual(["tests"]);
    expect(at(WAIT)).toEqual(["tests", "test/b.test.ts"]);
    expect(rows({ selected: "test/b.test.ts" })).toEqual(["tests", "test/b.test.ts"]);
  });
  it("has room for a function's name only beside what the row says already", () => {
    expect(fitsOn(176, "a.ts", null, "read")).toBe(true);
    expect(fitsOn(176, "a.ts", CHANGED, "read")).toBe(true);
    expect(fitsOn(176, "a.ts", CHANGED, "readEveryMonth")).toBe(false);
    expect(fitsOn(176, "a-long-name.ts", CHANGED, "read")).toBe(false);
    expect(fitsOn(240, "a-long-name.ts", CHANGED, "read")).toBe(true);
  });
  it("has a frame around the folders of one folder, and none around a single one", () => {
    expect(drawn.frames.map((frame) => frame.id)).toEqual(["src/"]);
    const one = layout(inputOf({ files: ["a/b/c/one.ts", "d/two.ts"] }));
    expect(one.frames).toEqual([]);
    expect(one.boxes.map((box) => box.title).sort()).toEqual(["a/b/c", "d"]);
  });
  it("names a frame by the end of its path that no other frame has", () => {
    const files = (dir: string) => [`${dir}/x/one.ts`, `${dir}/y/two.ts`];
    const many = layout(
      inputOf({
        files: ["src/admin", "src/orders", "apps/web/src", "apps/api/src"].flatMap(files),
      }),
    );
    expect(many.frames.map(({ path, title }) => [path, title]).sort()).toEqual([
      ["apps/api/src", "api/src"],
      ["apps/web/src", "web/src"],
      ["src/admin", "admin"],
      ["src/orders", "orders"],
    ]);
  });
  it("keeps the order of the names where the lines are as straight the one way as the other", () => {
    const { y: core } = boxOf(drawn, "src/core/");
    const { y: io } = boxOf(drawn, "src/io/");
    expect(core).toBeLessThan(io);
  });
  it("gives a file somebody is at a second line, and moves what is below it down", () => {
    const busy = boxOf(
      layout(inputOf(SMALL, { marks: new Map([["src/io/csv.ts", WAIT]]) })),
      "src/io/",
    );
    expect(busy.rows.map((row) => [row.y, row.h])).toEqual([
      [28, 42],
      [70, 24],
    ]);
  });

  describe("a folder with many files", () => {
    const many: Made = {
      files: Array.from({ length: 30 }, (_, i) => `src/file${String(i).padStart(2, "0")}.ts`),
    };
    const marks = new Map([
      ["src/file03.ts", CHANGED],
      ["src/file20.ts", WAIT],
    ]);
    it("shows those that matter now and a row for the rest", () => {
      const box = boxOf(layout(inputOf(many, { marks, selected: "src/file11.ts" })), "src/");
      expect(names(box.rows)).toEqual(["src/file03.ts", "src/file11.ts", "src/file20.ts", "+27"]);
      expect(box.sum).toMatchObject({ files: 30, changed: 1, waiting: 1 });
    });
    it("shows all of them once the row was opened", () => {
      const box = boxOf(layout(inputOf(many, { marks, open: new Set(["src/"]) })), "src/");
      expect(names(box.rows)).toEqual(many.files);
    });
    it("says how many changed files are behind the row", () => {
      const all = new Map(many.files.map((path) => [path, CHANGED]));
      const box = boxOf(layout(inputOf(many, { marks: all })), "src/");
      expect(box.rows).toHaveLength(13);
      expect(box.rows[12]).toMatchObject({ kind: "rest", files: 18, changed: 18 });
    });
  });

  it("widens a column for long names, and cuts what is longer still", () => {
    const made = { files: ["src/a-name-of-some-length.ts", `lib/${"x".repeat(80)}.ts`] };
    const wide = layout(inputOf(made));
    const [short, long] = [boxOf(wide, "src/"), boxOf(wide, "lib/")];
    expect(short.rows[0]).toMatchObject({ label: "a-name-of-some-length.ts" });
    expect(long.w).toBe(256);
    expect(long.rows[0]).toMatchObject({ label: expect.stringMatching(/^x+…x+\.ts$/) });
  });

  it("dims what a reach does not touch, a whole box once", () => {
    const marks = new Map([
      ["src/io/store.ts", mark({ reach: { how: "start", names: [] } })],
      ["src/budget.ts", mark({ reach: { how: "direct", names: ["read"] } })],
    ]);
    const reach = layout(inputOf(SMALL, { marks }));
    expect(boxOf(reach, "bench/").dim).toBe(true);
    const io = boxOf(reach, "src/io/");
    expect(io.dim).toBe(false);
    expect(io.rows.map((row) => row.kind === "file" && row.dim)).toEqual([true, false]);
    expect(boxOf(drawn, "bench/").dim).toBe(false);
  });

  it("shows at an earlier time a folder that came later without lines", () => {
    const marks = new Map([["src/budget.ts", mark({ later: 5 })]]);
    const ago = layout(inputOf(SMALL, { marks }));
    const at = ago.boxes.findIndex((box) => box.id === "src/");
    expect(ago.boxes[at]!.ghost).toBe(true);
    expect(ago.wires.some(({ from, to }) => from.includes(at) || to.includes(at))).toBe(false);
    const now = drawn.boxes.findIndex((box) => box.id === "src/");
    expect(drawn.wires.some(({ from, to }) => from.includes(now) || to.includes(now))).toBe(true);
  });
});

describe("a project with clusters", () => {
  const made = projectOfSize(900, 90);
  const count = (drawn: Layout) => drawn.boxes.filter((box) => box.kind === "cluster").length;
  it("has a box for each cluster, which opens and closes", () => {
    const graph = graphOf(made);
    const input = inputOf(made, { graph });
    const closed = layout(input);
    expect(count(closed)).toBe(graph.clusters.length);
    const id = graph.clusters[0]!.node;
    const open = layout({ ...input, open: new Set([id]) });
    expect(count(open)).toBe(graph.clusters.length - 1);
    expect(open.boxes.length).toBeGreaterThan(closed.boxes.length);
  });
  it("opens the one with a file somebody is at, unless the person closed it", () => {
    const marks = new Map([[made.files[0]!, WAIT]]);
    const graph = graphOf(made);
    const input = inputOf(made, { graph, marks });
    expect(count(layout(input))).toBe(graph.clusters.length - 1);
    const closed = new Set(graph.clusters.map((c) => c.node));
    expect(count(layout({ ...input, closed }))).toBe(graph.clusters.length);
  });
});

describe("a stable map", () => {
  /** How far each box stands from where it stood, in pixels. */
  const moved = (before: Layout, after: Layout) => {
    const at = new Map(before.boxes.map((box) => [box.id, box]));
    return after.boxes.flatMap((box) => {
      const old = at.get(box.id);
      return old
        ? [{ id: box.id, col: box.col - old.col, by: Math.hypot(box.x - old.x, box.y - old.y) }]
        : [];
    });
  };
  const made = projectOfSize(300, 45, 11);
  const before = layout(inputOf(made));
  const add = (path: string, uses: Made["uses"] = []): Made => ({
    ...made,
    files: [...made.files, path],
    uses: [...made.uses!, ...uses],
  });

  it("moves nothing but what is below when one file is added to a project of 300", () => {
    const cases = made.files
      .filter((_, i) => i % 15 === 0)
      .map((file) => {
        const path = file.replace(/file\d+/, "added");
        return add(path, [[path, made.files[made.files.length - 1]!]]);
      });
    let far = 0;
    let still = 0;
    let all = 0;
    for (const one of cases) {
      const steps = moved(before, layout(inputOf(one, { kept: before.kept })));
      expect(steps).toHaveLength(before.boxes.length);
      expect(steps.filter((step) => step.col !== 0)).toEqual([]);
      for (const { by } of steps) {
        far = Math.max(far, by);
        all++;
        if (by === 0) still++;
      }
    }
    // The new row is 24 high: nothing moves further, and nearly everything stays.
    expect(far).toBeLessThanOrEqual(24);
    expect(still / all).toBeGreaterThan(0.9);
  });
  it("moves nothing for a new folder, whatever it uses", () => {
    const path = "brand/new/first.ts";
    const after = layout(inputOf(add(path, [[path, made.files[40]!]]), { kept: before.kept }));
    expect(after.boxes.length).toBe(before.boxes.length + 1);
    expect(moved(before, after).filter((step) => step.by > 0)).toEqual([]);
  });
  it("moves nothing when files go", () => {
    const files = made.files.slice(3);
    const known = new Set(files);
    const uses = made.uses!.filter(([a, b]) => known.has(a) && known.has(b));
    const less = { ...made, files, uses };
    const steps = moved(before, layout(inputOf(less, { kept: before.kept })));
    expect(steps.filter((step) => step.by > 0)).toEqual([]);
  });
});

describe("white lines", () => {
  const drawn = layout(inputOf(SMALL));
  const use = (from: string, to: string, name: string) => ({ from, to, name, call: true });
  it("run from the row of the caller to the row that is used, with the name of the function", () => {
    const [line] = callLines(drawn, [use("src/commands/add.ts", "src/budget.ts", "left")]);
    const [from, to] = [boxOf(drawn, "src/commands/"), boxOf(drawn, "src/")];
    const { points } = line!.callers[0]!;
    expect(points[0]).toEqual({ x: from.x + from.w, y: from.y + 28 + 12 });
    expect(line!.tip).toEqual({ x: to.x, y: to.y + 13, dir: 1 });
    expect(line!.label?.text).toBe("left()");
  });
  it("find room for a name in a short way between two columns", () => {
    // The row that is used stands a little lower than the caller: 42 high is all there is.
    const marks = new Map([["src/budget.ts", mark({ work: { ...WAIT.work!, kind: "check" } })]]);
    const uses = [use("src/budget.ts", "src/io/store.ts", "readMonth")];
    const [line] = callLines(layout(inputOf(SMALL, { marks })), uses);
    expect(line!.label?.text).toBe("readMonth()");
  });
  it("say the names at the callers where these use different functions", () => {
    const [line] = callLines(drawn, [
      use("src/commands/add.ts", "src/io/store.ts", "append"),
      use("src/commands/list.ts", "src/io/store.ts", "read"),
    ]);
    expect(line!.label).toBeNull();
    expect(line!.callers.map(({ names: list }) => list)).toEqual([["append()"], ["read()"]]);
  });
  it("leave out a file that is not on the map", () => {
    expect(callLines(drawn, [use("gone.ts", "src/budget.ts", "left")])).toEqual([]);
  });
});

describe("shortenPath", () => {
  it("keeps the first and the last folder", () => {
    expect(shortenPath("packages/web/src/features/checkout", 160)).toMatch(
      /^packages\/.*…\/checkout$/,
    );
    expect(shortenPath("src/io", 160)).toBe("src/io");
  });
});
