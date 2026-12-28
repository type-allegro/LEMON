import { expect, test } from "vitest";
import { compareTexts } from "./lines.ts";
import {
  briefOf,
  changesIn,
  columnsOf,
  lineAt,
  rowsOf,
  type CodeRow,
  type MarkedLine,
} from "./rows.ts";

const NONE: ReadonlySet<number> = new Set();
const text = (lines: readonly string[]) => lines.map((line) => `${line}\n`).join("");
const half = (one: MarkedLine | null) => (one ? `${one.line.sign}${one.line.text}` : "");
const say = (row: CodeRow) => {
  if (row.kind === "line") return `${row.line.sign}${row.line.text}`;
  if (row.kind === "pair") return `${half(row.before)} | ${half(row.after)}`;
  const { hidden } = row;
  const folded = hidden ? ` ${hidden.lines} from ${hidden.id}` : "";
  return `${row.kind === "place" ? row.text : "rest"}${folded}`;
};
const many = Array.from({ length: 30 }, (_, i) => `l${i + 1}`);
const changed = many.with(9, "ten").with(24, "twenty five");
const lines = compareTexts(text(many), text(changed));

test("three lines stand above and below a change, the rest is folded", () => {
  expect(rowsOf(lines, NONE, false).map(say)).toEqual([
    "@@ -7,7 +7,7 @@ 6 from 1",
    ...[" l7", " l8", " l9", "-l10", "+ten", " l11", " l12", " l13"],
    "@@ -22,7 +22,7 @@ 8 from 14",
    ...[" l22", " l23", " l24", "-l25", "+twenty five", " l26", " l27", " l28"],
    "rest 2 from 29",
  ]);
});

test("a fold that was opened joins the parts beside it", () => {
  const rows = rowsOf(lines, new Set([14]), false).map(say);
  expect(rows.filter((row) => row.startsWith("@@"))).toEqual(["@@ -7,22 +7,22 @@ 6 from 1"]);
  expect(rows).toContain(" l17");
  const all = rowsOf(lines, new Set([1, 14, 29]), false).map(say);
  expect(all[0]).toBe("@@ -1,30 +1,30 @@");
  expect(all).toHaveLength(1 + 32);
});

test("two changes with six lines between them are one part", () => {
  const near = compareTexts(text(many), text(many.with(9, "a").with(16, "b")));
  expect(rowsOf(near, NONE, false).filter(({ kind }) => kind === "place")).toHaveLength(1);
  const far = compareTexts(text(many), text(many.with(9, "a").with(17, "b")));
  expect(rowsOf(far, NONE, false).filter(({ kind }) => kind === "place")).toHaveLength(2);
});

test("a new and a deleted file say that there was or is nothing", () => {
  expect(say(rowsOf(compareTexts("", "a\nb"), NONE, false)[0]!)).toBe("@@ -0,0 +1,2 @@");
  expect(say(rowsOf(compareTexts("a\nb", ""), NONE, false)[0]!)).toBe("@@ -1,2 +0,0 @@");
  expect(rowsOf(compareTexts("a", "a"), NONE, false)).toEqual([]);
});

test("side by side, what was removed stands beside what was added in its place", () => {
  const rows = rowsOf(compareTexts("a\nb\nc\nd\n", "a\nB\nd\nE\n"), NONE, true).map(say);
  expect(rows.slice(1)).toEqual([" a |  a", "-b | +B", "-c | ", " d |  d", " | +E"]);
});

test("one line that was changed says what of it is other, several do not", () => {
  const marks = (before: string, after: string) =>
    rowsOf(compareTexts(before, after), NONE, false).flatMap((row) =>
      row.kind === "line" && row.mark ? [row.line.text.slice(...row.mark)] : [],
    );
  expect(marks("list({ month })", "list({ month, json })")).toEqual([", json"]);
  expect(marks("call(one)\ncall(two)", "call(1)\ncall(2)")).toEqual([]);
});

test("the changes of a file are its runs of changed lines", () => {
  const rows = rowsOf(lines, NONE, false);
  expect(changesIn(rows).map((i) => say(rows[i]!))).toEqual(["-l10", "-l25"]);
  const beside = rowsOf(lines, NONE, true);
  expect(changesIn(beside).map((i) => say(beside[i]!))).toEqual([
    "-l10 | +ten",
    "-l25 | +twenty five",
  ]);
  expect(rows.map(lineAt).slice(0, 6)).toEqual([null, 7, 8, 9, null, 10]);
});

test("each row keeps its key when lines above it change", () => {
  const keys = (rows: CodeRow[]) => new Map(rows.map((row) => [say(row), row.key]));
  const before = keys(rowsOf(lines, NONE, false));
  const more = compareTexts(text(many), text(["new", ...changed]));
  const after = keys(rowsOf(more, NONE, false));
  for (const row of ["-l10", " l12", "-l25", " l28"]) expect(after.get(row)).toBe(before.get(row));
  expect(new Set(rowsOf(more, NONE, true).map(({ key }) => key)).size).toBe(
    rowsOf(more, NONE, true).length,
  );
});

test("the width of a line counts tabs and wide letters", () => {
  expect(columnsOf("ab")).toBe(2);
  expect(columnsOf("\ta")).toBe(5);
  expect(columnsOf("한글 a")).toBe(6);
});

test("a small box has the changed lines and one beside them, without empty ones at its edges", () => {
  const before = ["", "one", "two", "", "x", "y", "z", "end"];
  const after = ["", "1", "two", "", "x", "y", "Z", "end"];
  const brief = briefOf(compareTexts(text(before), text(after)));
  expect(brief.map((line) => line && `${line.sign}${line.text}`)).toEqual([
    ...["-one", "+1", " two", null, " y", "-z", "+Z", " end"],
  ]);
});
