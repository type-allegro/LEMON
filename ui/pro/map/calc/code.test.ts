import { describe, expect, it } from "vitest";
import { diffHunks } from "../../../model/diff.ts";
import { layoutCode, wordAt, type SheetFile } from "./code.ts";

const ROOM = { w: 874, h: 551 };
const sheet = (path: string, before: string[], after: string[]): SheetFile => ({
  path,
  hunks: diffHunks(before.join("\n"), after.join("\n")),
  change: null,
  mark: null,
});
const lines = (n: number, text = "x") => Array.from({ length: n }, (_, i) => `${text}${i};`);
const use = (from: string, to: string, name: string) => ({ from, to, name, call: true });

const add = sheet(
  "src/add.ts",
  ["go();"],
  ['import { left } from "./budget.ts";', "go();", "const rest = left(1);"],
);
const budget = sheet(
  "src/budget.ts",
  [],
  ["// left says what is left.", "export function left(n) {", "  return read(n);", "}"],
);
const store = sheet("src/store.ts", [], ["const months = 1;", "export function read(key) {", "}"]);

describe("the level Code", () => {
  const drawn = layoutCode({
    files: [store, budget, add],
    uses: [
      use("src/add.ts", "src/budget.ts", "left"),
      use("src/budget.ts", "src/store.ts", "read"),
    ],
    room: ROOM,
  });
  const of = (path: string) => drawn.sheets[drawn.sheetOf.get(path)!]!;

  it("sorts the sheets by who calls whom, in the columns that fit", () => {
    expect(of("src/add.ts").col).toBe(0);
    expect(of("src/budget.ts").col).toBe(1);
    // No third column fits: what budget.ts calls stands under it.
    expect(of("src/store.ts").col).toBe(1);
    expect(of("src/store.ts").y).toBeGreaterThan(of("src/budget.ts").y);
  });
  it("draws a call from the call to the definition, not from an import or a comment", () => {
    const line = drawn.lines.find((one) => one.name === "left")!;
    const [from, to] = [of("src/add.ts"), of("src/budget.ts")];
    const middle = (row: number) => 33 + row * 19 + 9.5;
    expect(line.points[0]).toEqual({ x: from.x + from.w, y: from.y + middle(2) });
    expect(line.tip).toEqual({ x: to.x, y: to.y + middle(1), dir: 1 });
  });
  it("begins at the line that passes a function on, not at its import", () => {
    const caller = sheet(
      "src/all.ts",
      [],
      ['import { left } from "./budget.ts";', "", "ns.map(left);"],
    );
    const uses = [use("src/all.ts", "src/budget.ts", "left")];
    const { sheets, lines: calls } = layoutCode({ files: [caller, budget], uses, room: ROOM });
    expect(calls[0]!.points[0]!.y - sheets[0]!.y).toBe(33 + 2 * 19 + 9.5);
  });
  it("says which characters of a line are the name", () => {
    const row = of("src/budget.ts").rows[2]!;
    expect(row.kind === "line" && row.names.map((n) => row.text.slice(n.from, n.to))).toEqual([
      "read",
    ]);
  });
  it("goes round the right side to a sheet under the caller", () => {
    const line = drawn.lines.find((one) => one.name === "read")!;
    const box = of("src/budget.ts");
    expect(line.tip.dir).toBe(-1);
    expect(Math.max(...line.points.map((p) => p.x))).toBeGreaterThan(box.x + box.w);
  });
  it("shows the parts of a file one after another, with what is left out between them", () => {
    const old = lines(100);
    const now = [...old];
    now[9] = "changed";
    now[59] = "changed too";
    const [only] = layoutCode({ files: [sheet("a.ts", old, now)], uses: [], room: ROOM }).sheets;
    const gaps = only!.rows.flatMap((row, i) => (row.kind === "gap" ? [[i, row.lines]] : []));
    // Lines 13 to 57 are between the two lines around the first change and those of the second.
    expect(gaps).toEqual([[6, 45]]);
  });
  it("shows of a long change the calls and the first lines, and opens the rest", () => {
    const text = [...lines(80), "read(1);", ...lines(60)];
    const files = [sheet("long.ts", [], text), store];
    const uses = [use("long.ts", "src/store.ts", "read")];
    const short = layoutCode({ files, uses, room: ROOM }).sheets[0]!;
    expect(short.rows.some((row) => row.kind === "line" && row.text === "read(1);")).toBe(true);
    expect(short.rows.filter((row) => row.kind === "line")).toHaveLength(28);
    const hidden = short.rows.reduce(
      (sum, row) => sum + (row.kind === "line" ? 0 : row.changed),
      0,
    );
    expect(hidden).toBe(141 - 28);
    const open = layoutCode({ files, uses, room: ROOM, open: new Set(["long.ts"]) }).sheets[0]!;
    expect(open.rows).toHaveLength(141);
  });
  it("begins two lines above the first name of a call, and says what changed above it", () => {
    const text = [...lines(8), "read(1);", ...lines(4), "read(2);", "}"];
    const files = [sheet("caller.ts", ["x0;"], text), store];
    const uses = [use("caller.ts", "src/store.ts", "read")];
    const drawn = layoutCode({ files, uses, room: ROOM });
    const { rows } = drawn.sheets[0]!;
    // The first line was there before: seven of the eight above the call are new, and five hidden.
    expect(rows[0]).toMatchObject({ kind: "above", changed: 5, y: 33 });
    expect(rows.slice(1, 4)).toMatchObject([
      { kind: "line", line: 7, y: 52 },
      { kind: "line", line: 8 },
      { kind: "line", line: 9, text: "read(1);" },
    ]);
    expect(rows).toHaveLength(1 + 15 - 6);
    // The line of the call goes to where its name stands now.
    expect(drawn.lines[0]!.points[0]!.y - drawn.sheets[0]!.y).toBe(33 + 3 * 19 + 9.5);
    // What is called begins at its definition, which here has one line above it: all is shown.
    expect(drawn.sheets[1]!.rows.map(({ kind }) => kind)).toEqual(["line", "line", "line"]);
    const open = layoutCode({ files, uses, room: ROOM, open: new Set(["caller.ts"]) });
    expect(open.sheets[0]!.rows).toHaveLength(15);
  });
  it("has no row for lines above the call that are as they were", () => {
    const old = [...lines(8), "}"];
    const now = [...lines(8), "read(1);", "}"];
    const files = [sheet("caller.ts", old, now), store];
    const uses = [use("caller.ts", "src/store.ts", "read")];
    const { rows } = layoutCode({ files, uses, room: ROOM }).sheets[0]!;
    expect(rows[0]).toMatchObject({ kind: "line", line: 7 });
  });
  it("begins a sheet without a call at its first changed lines", () => {
    const files = [sheet("alone.ts", [], lines(6))];
    const { rows } = layoutCode({ files, uses: [], room: ROOM }).sheets[0]!;
    expect(rows).toHaveLength(6);
  });
  it("keeps the sheets where they are when one more file changes", () => {
    const input = { files: [store, budget, add], uses: [], room: ROOM };
    const before = layoutCode(input);
    const more = sheet("src/a-new-one.ts", [], ["1;"]);
    const after = layoutCode({ ...input, files: [...input.files, more], kept: before.kept });
    for (const { path, x, y } of before.sheets)
      expect(after.sheets.find((one) => one.path === path)).toMatchObject({ x, y });
  });
  it("has no sheets without changes", () => {
    expect(layoutCode({ files: [], uses: [], room: ROOM })).toMatchObject({
      sheets: [],
      lines: [],
    });
  });
});

describe("wordAt", () => {
  it("finds a name only as a whole word", () => {
    expect(wordAt("const readMonths = readMonth(key)", "readMonth")).toBe(19);
    expect(wordAt("unread", "read")).toBe(-1);
    expect(wordAt("read", "")).toBe(-1);
  });
});
