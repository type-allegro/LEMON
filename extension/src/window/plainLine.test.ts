// One-line texts say plain words (docs/extension.md section 6.4).
import { describe, expect, it } from "vitest";
import { plainLine } from "./plainLine";

describe("plainLine", () => {
  it.each([
    // A link says its label, whatever it leads to.
    ["Updated [README.md](/var/tmp/run/lemon-1/README.md).", "Updated README.md."],
    ["See [the guide](https://example.com/a_(b)?q=1#x) first", "See the guide first"],
    ['See [the guide](<docs/my file.md> "Guide")', "See the guide"],
    [
      "Fixed [`src/a_b.ts`](/r/src/a_b.ts:12) and [**two** more](x)",
      "Fixed src/a_b.ts and two more",
    ],
    [
      "![Chart](chart.png) added, see [notes][1] and <https://example.com>",
      "Chart added, see notes and https://example.com",
    ],
    ["[README.md](/r/README.md)를 고쳤습니다.", "README.md를 고쳤습니다."],
    // What an agent asks, in the notification and the APPROVALS row.
    [
      "Should [`limits.ts`](/r/src/limits.ts) keep `monthly_cap`, or read [the config](https://example.com/c)?",
      "Should limits.ts keep monthly_cap, or read the config?",
    ],
    // Code, emphasis and headings lose their marks.
    ["Ran `npm test` and ``a`b``", "Ran npm test and a`b"],
    [
      "**Done.** Added *two* _limits_ and ~~one~~ ***more***",
      "Done. Added two limits and one more",
    ],
    ["_**Both**_ marks, **`code`** in one", "Both marks, code in one"],
    ["**결제**를 고치고 `재시도`를 추가했습니다", "결제를 고치고 재시도를 추가했습니다"],
    ["## Summary ##", "Summary"],
    ["> - [x] Add a limit", "Add a limit"],
    ["1. First\n2. Second", "First Second"],
    ["| File | Change |\n| --- | --- |", "File · Change"],
    ["Escaped \\*stars\\* and snake\\_case", "Escaped *stars* and snake_case"],
    // What only looks like a mark stays.
    [
      "Renamed snake_case_name to _private and __init__.py",
      "Renamed snake_case_name to _private and __init__.py",
    ],
    ["Matches *.ts, src/**/*.tsx and **/*.md", "Matches *.ts, src/**/*.tsx and **/*.md"],
    ["2 * 3 * 4, 2**8, a[0](x), #12 and C#", "2 * 3 * 4, 2**8, a[0](x), #12 and C#"],
    ["Use `**kwargs`, `a_b` and `[x](y)`", "Use **kwargs, a_b and [x](y)"],
    ["Map<string, number> || null", "Map<string, number> || null"],
    // A mark whose end was cut off.
    ["**Added the limits to", "Added the limits to"],
    ["the limits** and `npm test", "the limits and npm test"],
    ["Updated [README.md](/var/tmp/run/lem", "Updated README.md"],
    ["Put the note at the top of [src/…", "Put the note at the top of src/…"],
    ["See ![the `diagram…", "See the diagram…"],
    ["Set a[0…", "Set a[0…"],
    // Marks alone say nothing.
    ["```js", ""],
    ["---", ""],
    ["  Added   a\nlimit ", "Added a limit"],
  ])("%s", (text, plain) => {
    expect(plainLine(text)).toBe(plain);
    // Reading it twice takes nothing more away from plain words.
    if (!/[*_`[|]/.test(plain)) expect(plainLine(plain)).toBe(plain);
  });

  it("reads a long text of marks that never close at once", () => {
    const started = performance.now();
    for (const mark of ["**a ", "[a](", "`a ", "_a ", "[", "~~a ", "| "])
      plainLine(mark.repeat(5_000));
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});
