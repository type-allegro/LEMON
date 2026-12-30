import { describe, expect, it } from "vitest";
import { compareTexts } from "../common/code/lines.ts";
import { around } from "./around.ts";

const before = Array.from({ length: 12 }, (_, i) => `line ${i + 1}`).join("\n");
const after = before.replace("line 2\n", "line two\n").replace("line 10\n", "line ten\n");

const written = (context: number) =>
  around(compareTexts(before, after), context).map((line) => line && `${line.sign}${line.text}`);

describe("the lines that are shown", () => {
  it("are the changed ones with a few around them, and a gap between", () => {
    expect(written(1)).toEqual([
      " line 1",
      "-line 2",
      "+line two",
      " line 3",
      null,
      " line 9",
      "-line 10",
      "+line ten",
      " line 11",
    ]);
  });

  it("are one part where the changes are near each other", () => {
    expect(written(4)).toHaveLength(14);
    expect(written(4)).not.toContain(null);
  });

  it("are none where nothing changed", () => {
    expect(around(compareTexts(before, before), 2)).toEqual([]);
  });

  it("keep a gap that was there", () => {
    const [first, second] = compareTexts("", "a\nb\n");
    expect(around([first!, null, second!], 0)).toEqual([first, null, second]);
  });
});
