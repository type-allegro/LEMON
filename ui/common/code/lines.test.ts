import { expect, test } from "vitest";
import { compareTexts, linesOf, marksOf, type CodeLine } from "./lines.ts";

const text = (lines: readonly string[]) => lines.map((line) => `${line}\n`).join("");
const say = ({ sign, text, before, after }: CodeLine) =>
  `${before ?? "."} ${after ?? "."} ${sign}${text}`;
/** What the lines say each text was. */
const sides = (lines: readonly CodeLine[]) => [
  lines.filter(({ sign }) => sign !== "+").map(({ text }) => text),
  lines.filter(({ sign }) => sign !== "-").map(({ text }) => text),
];
/** Both numbers go up by one without a gap, each on its own side. */
function numbered(lines: readonly CodeLine[]) {
  let [a, b] = [0, 0];
  for (const { before, after } of lines) {
    if (before !== null) expect(before).toBe(++a);
    if (after !== null) expect(after).toBe(++b);
  }
}

test("each line has its number before and after", () => {
  expect(
    compareTexts(text(["one", "two", "three"]), text(["one", "2", "zwei", "three"])).map(say),
  ).toEqual(["1 1  one", "2 . -two", ". 2 +2", ". 3 +zwei", "3 4  three"]);
});

test("changes far from each other leave what is between them", () => {
  const before = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`);
  const after = before.with(4, "five").toSpliced(20, 1);
  const lines = compareTexts(text(before), text(after));
  expect(lines.filter(({ sign }) => sign !== " ").map(say)).toEqual([
    "5 . -line 5",
    ". 5 +five",
    "21 . -line 21",
  ]);
  expect(sides(lines)).toEqual([before, after]);
  numbered(lines);
});

test("a new file, a deleted one, and empty lines at the end", () => {
  expect(compareTexts("", "a\n\n").map(say)).toEqual([". 1 +a", ". 2 +"]);
  expect(compareTexts("a\nb", "").map(say)).toEqual(["1 . -a", "2 . -b"]);
  expect(compareTexts("a\n\n\n", "a\n").map(say)).toEqual(["1 1  a", "2 . -", "3 . -"]);
  expect(compareTexts("", "")).toEqual([]);
});

test("another end of the lines is no change of a line", () => {
  expect(compareTexts("a\r\nb\r\n", "a\nb").every(({ sign }) => sign === " ")).toBe(true);
  expect(linesOf("a\r\nb\r\n")).toEqual(["a", "b"]);
});

test("two small changes at the ends of a long file are two small changes", () => {
  const before = Array.from({ length: 20_000 }, (_, i) =>
    i % 5 === 4 ? "}" : `const n${i} = ${i};`,
  );
  const after = before.with(10, "first").with(19_990, "last").toSpliced(9_000, 0, "}", "new");
  const lines = compareTexts(text(before), text(after));
  expect(lines.filter(({ sign }) => sign !== " ")).toHaveLength(6);
  expect(sides(lines)).toEqual([before, after]);
  numbered(lines);
});

test("a long file without one line that is there once is still told whole", () => {
  const before = Array.from({ length: 900 }, (_, i) => `${i % 7}`);
  const after = Array.from({ length: 900 }, (_, i) => `${(i * 3) % 7}`);
  const lines = compareTexts(text(before), text(after));
  expect(sides(lines)).toEqual([before, after]);
  numbered(lines);
});

test("any two texts are told whole, whatever moved in them", () => {
  let seed = 7;
  const next = (most: number) => (seed = (seed * 48_271) % 2_147_483_647) % most;
  for (let round = 0; round < 40; round++) {
    const before = Array.from({ length: next(1500) }, () => `${next(2000)}`);
    const after = before.flatMap((line) => {
      const what = next(12);
      return what === 0 ? [] : what === 1 ? [line, `new ${next(50)}`] : [line];
    });
    after.push(...after.splice(next(after.length + 1), next(80)));
    const lines = compareTexts(text(before), text(after));
    expect(sides(lines)).toEqual([before, after]);
    numbered(lines);
  }
});

test("what changed inside a line is marked when enough of it stayed", () => {
  const [before, after] = marksOf("list({ month, json }) {", "list({ month }) {");
  expect("list({ month, json }) {".slice(...before!)).toBe(", json");
  // Nothing of the new line is new: it has only less than before.
  expect(after).toBeNull();
  expect(marksOf('  console.log("Added.");', "  const left = await budgetLeft();")).toEqual([
    null,
    null,
  ]);
});

test("a mark does not cut a letter in two", () => {
  const [before] = marksOf('const face = "😀";', 'const face = "😁";');
  expect('const face = "😀";'.slice(...before!)).toBe("😀");
});
