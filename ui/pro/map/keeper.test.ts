import { describe, expect, it } from "vitest";
import { graphOf, type Made } from "./calc/graph.fixture.ts";
import type { MapInput } from "./calc/types.ts";
import { Keeper, keeperOf } from "./keeper.ts";

const MADE: Made = {
  files: ["src/a/one.ts", "src/a/two.ts", "src/b/three.ts", "src/c/four.ts"],
  uses: [
    ["src/a/one.ts", "src/b/three.ts"],
    ["src/b/three.ts", "src/c/four.ts"],
  ],
};
const inputOf = (made: Made, more: Partial<MapInput> = {}): MapInput => ({
  graph: graphOf(made),
  project: "demo",
  room: { w: 900, h: 600 },
  ...more,
});
const colOf = (keeper: Keeper, input: MapInput, id: string) =>
  keeper.files(input).boxes.find((box) => box.id === id)!.col;

describe("the kept places", () => {
  it("answers the same input with the same layout", () => {
    const keeper = new Keeper();
    const input = inputOf(MADE);
    expect(keeper.files({ ...input })).toBe(keeper.files({ ...input }));
    expect(keeper.names({ ...input })).toBe(keeper.names({ ...input }));
    const code = { files: [], uses: [], room: input.room };
    expect(keeper.code({ ...code })).toBe(keeper.code({ ...code }));
  });
  it("keeps the sheets where they are once who calls whom was known", () => {
    const sheet = (path: string) => ({ path, hunks: [], change: null, mark: null });
    const files = [sheet("a.ts"), sheet("b.ts")];
    const room = { w: 1000, h: 600 };
    const use = { from: "b.ts", to: "a.ts", name: "one", call: true };
    const before = { files, uses: [], room };
    const after = { files, uses: [use], room };
    const colsOf = (keeper: Keeper, isRead: boolean) => {
      keeper.code(before);
      if (isRead) keeper.codeIsRead();
      return keeper.code(after).sheets.map(({ path, col }) => `${path} ${col}`);
    };
    expect(colsOf(new Keeper(), false).sort()).toEqual(["a.ts 1", "b.ts 0"]);
    expect(colsOf(new Keeper(), true).sort()).toEqual(["a.ts 0", "b.ts 1"]);
  });
  it("lays out for the canvas the project was first drawn on", () => {
    const keeper = new Keeper();
    expect(keeper.roomOf({ w: 900, h: 600 })).toEqual({ w: 900, h: 600 });
    expect(keeper.roomOf({ w: 300, h: 200 })).toEqual({ w: 900, h: 600 });
  });
  it("leaves a box in its column when the direction of use turns round", () => {
    const keeper = new Keeper();
    const turned = inputOf({ ...MADE, uses: MADE.uses!.map(([a, b]) => [b, a]) });
    expect(colOf(keeper, inputOf(MADE), "src/c/")).toBe(2);
    expect(colOf(keeper, turned, "src/c/")).toBe(2);
    expect(colOf(new Keeper(), turned, "src/c/")).toBe(0);
  });
  it("begins anew once the project is read", () => {
    const keeper = new Keeper();
    const graph = { ...graphOf({ ...MADE, uses: [] }), indexing: { done: 2, total: 4 } };
    keeper.files(inputOf(MADE, { graph }));
    expect(colOf(keeper, inputOf(MADE), "src/c/")).toBe(2);
  });
  it("are there again for a project the person comes back to, of the last few", () => {
    const first = keeperOf("p0");
    for (let i = 1; i < 5; i++) keeperOf(`p${i}`);
    expect(keeperOf("p0")).toBe(first);
    for (let i = 5; i < 10; i++) keeperOf(`p${i}`);
    expect(keeperOf("p0")).not.toBe(first);
  });
});
