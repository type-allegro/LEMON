import { describe, expect, it } from "vitest";
import { layoutCode } from "./calc/code.ts";
import { layout } from "./calc/files.ts";
import { graphOf, type Made } from "./calc/graph.fixture.ts";
import { layoutNames } from "./calc/names.ts";
import { around, closeKey, groupsOf, openKey, walk, type WalkKey } from "./walk.ts";

const MADE: Made = {
  files: [
    "bin/cli.ts",
    "src/commands/add.ts",
    "src/commands/list.ts",
    "src/core/money.ts",
    "src/io/csv.ts",
    "src/io/store.ts",
  ],
  uses: [
    ["bin/cli.ts", "src/commands/list.ts"],
    ["src/commands/add.ts", "src/core/money.ts"],
    ["src/commands/list.ts", "src/io/store.ts"],
  ],
  entries: ["bin/cli.ts"],
  others: ["README.md"],
};
const input = {
  graph: graphOf(MADE),
  project: "demo",
  room: { w: 874, h: 551 },
  others: ["README.md"],
};
const linkedOf = (path: string) =>
  new Set(MADE.uses!.flatMap(([a, b]) => (a === path ? [b] : b === path ? [a] : [])));
const NONE: ReadonlySet<string> = new Set();

describe("the arrow keys on the files", () => {
  const groups = groupsOf("files", layout(input), NONE);
  const go = (from: string, key: WalkKey) => walk(groups, from, key, linkedOf(from))?.key ?? null;

  it("go along the lines to the right and back", () => {
    expect(go("bin/cli.ts", "ArrowRight")).toBe("src/commands/list.ts");
    expect(go("src/commands/list.ts", "ArrowRight")).toBe("src/io/store.ts");
    expect(go("src/commands/add.ts", "ArrowRight")).toBe("src/core/money.ts");
    expect(go("src/io/store.ts", "ArrowLeft")).toBe("src/commands/list.ts");
  });
  it("go to what stands beside a file that no line leaves", () => {
    expect(go("src/io/csv.ts", "ArrowLeft")).toMatch(/^src\/commands\//);
    expect(go("src/io/csv.ts", "ArrowRight")).toBeNull();
  });
  it("go through a box and on to the next one", () => {
    expect(go("src/commands/add.ts", "ArrowDown")).toBe("src/commands/list.ts");
    expect(go("src/commands/list.ts", "ArrowUp")).toBe("src/commands/add.ts");
    expect(go("src/io/csv.ts", "Home")).toBe("src/io/csv.ts");
    expect(go("src/io/csv.ts", "End")).toBe("src/io/store.ts");
    expect(go("bin/cli.ts", "ArrowDown")).toBe("README.md");
    expect(go("README.md", "ArrowUp")).toBe("bin/cli.ts");
  });
  it("begin at the first file when what they stood at is gone", () => {
    expect(walk(groups, "gone.ts", "ArrowDown", NONE)).toBe(groups[0]!.stops[0]);
    expect(walk([], "gone.ts", "ArrowDown", NONE)).toBeNull();
  });
});

describe("what the keys can stand at", () => {
  it("is each file of a project by its names, in the order of its folder", () => {
    const groups = groupsOf("names", layoutNames(input), NONE);
    expect(groups.flatMap(({ stops }) => stops.map(({ key }) => key)).sort()).toEqual(
      [...MADE.files, "README.md"].sort(),
    );
    const go = (from: string, key: WalkKey) => walk(groups, from, key, NONE)?.key;
    expect(go("src/commands/add.ts", "ArrowDown")).toBe("src/commands/list.ts");
  });
  it("is the row that opens the rest of a box", () => {
    const many = { files: Array.from({ length: 30 }, (_, i) => `src/a${i}.ts`) };
    const groups = groupsOf("files", layout({ ...input, graph: graphOf(many), others: [] }), NONE);
    expect(groups.map(({ stops }) => stops.map(({ key }) => key))).toEqual([[openKey("src/")]]);
  });
  it("is the name of a frame that can be closed", () => {
    const frames = groupsOf("files", layout(input), new Set(["src/"]));
    expect(frames[0]!.stops[0]).toMatchObject({ key: closeKey("src/"), kind: "close" });
  });
  it("is each sheet of the code", () => {
    const sheet = (path: string) => ({ path, hunks: [], change: null, mark: null });
    const code = layoutCode({ files: [sheet("a.ts"), sheet("b.ts")], uses: [], room: input.room });
    expect(groupsOf("code", code, NONE).map(({ stops }) => stops[0]!.key)).toEqual([
      "a.ts",
      "b.ts",
    ]);
  });
});

describe("what a screen reader gets", () => {
  const group = (id: string, count: number) => {
    const rect = { x: 0, y: 0, w: 1, h: 1 };
    const stops = Array.from({ length: count }, (_, i) => ({
      key: `${id}${i}`,
      kind: "file" as const,
      rect,
    }));
    return { id, title: id, files: count, rect, stops };
  };
  const groups = [group("a", 5), group("b", 50), group("c", 5)];
  const said = (active: string | null, most: number) =>
    around(groups, active, most).map(
      ({ group: { id }, at, from, stops }) => `${id} ${at} ${from} ${stops.length}`,
    );

  it("is the whole of a small map", () => {
    expect(said("b3", 60)).toEqual(["a 0 0 5", "b 1 0 50", "c 2 0 5"]);
  });
  it("is what stands around in a large one", () => {
    expect(said("b20", 10)).toEqual(["b 1 15 10"]);
    expect(said("b1", 10)).toEqual(["a 0 1 4", "b 1 0 6"]);
    expect(said("c4", 10)).toEqual(["b 1 45 5", "c 2 0 5"]);
    expect(said(null, 10)).toEqual(["a 0 0 5", "b 1 0 5"]);
  });
});
