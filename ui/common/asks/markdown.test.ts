// The text of a plan as blocks (docs/desktop.md section 7.5). It is data: never markup.
import { describe, expect, it } from "vitest";
import { blocksOf, wordsOf } from "./markdown.ts";

const text = (words: string) => [{ kind: "text", text: words }];

describe("the words of a line", () => {
  it("knows code, strong and emphasis, and leaves the rest as it is", () => {
    expect(wordsOf("Keep `a * b` and **this** or *that*.")).toEqual([
      { kind: "text", text: "Keep " },
      { kind: "code", text: "a * b" },
      { kind: "text", text: " and " },
      { kind: "strong", text: "this" },
      { kind: "text", text: " or " },
      { kind: "em", text: "that" },
      { kind: "text", text: "." },
    ]);
  });

  it("does not take a sign inside a name or a sum for emphasis", () => {
    for (const words of ["2 * 3 * 4", "a_b_c", "snake_case_name", "`open", "**open", "* a"])
      expect(wordsOf(words)).toEqual(text(words));
  });

  it("shows the text of a link with its address, and no element for HTML", () => {
    expect(wordsOf("See [the docs](https://example.org/a).")).toEqual(
      text("See the docs (https://example.org/a)."),
    );
    expect(wordsOf("<img src=x onerror=alert(1)>")).toEqual(text("<img src=x onerror=alert(1)>"));
  });

  it("names the file a link leads to, and not where it lies on this computer", () => {
    for (const [written, read] of [
      ["Made [src/price.mjs](/tmp/copies/cr-1/a/src/price.mjs) new.", "Made src/price.mjs new."],
      ["See [price.mjs:12](/w/src/price.mjs:12:3).", "See price.mjs:12."],
      ["See [the test](/w/test/price.test.mjs#L12).", "See the test (price.test.mjs)."],
      ["See [](/w/a.ts), [/w/a.ts](/w/a.ts).", "See a.ts, a.ts."],
      ["[a.ts](C:\\Users\\u\\my work\\a.ts) [b.ts](</home/u/my work/b.ts>)", "a.ts b.ts"],
      ["[c.ts](/home/u/my work/c.ts) and [d](file:///w/d.ts)", "c.ts and d (d.ts)"],
      ["[guide](docs/guide.md) and [x](https://example.org/a/b.ts)", null],
    ] as const)
      expect(wordsOf(written)).toEqual(
        text(read ?? "guide (docs/guide.md) and x (https://example.org/a/b.ts)"),
      );
  });
});

describe("the blocks of a text", () => {
  it("makes headings, paragraphs and lists", () => {
    expect(
      blocksOf("# Read receipts\n\nOne line\nand its end\n\n1. Find\n2. Take\n\n- Mail\n* Weeks\n"),
    ).toEqual([
      { kind: "heading", words: text("Read receipts") },
      { kind: "text", words: text("One line and its end") },
      {
        kind: "list",
        first: 1,
        items: [
          { words: text("Find"), blocks: [] },
          { words: text("Take"), blocks: [] },
        ],
      },
      {
        kind: "list",
        first: null,
        items: [
          { words: text("Mail"), blocks: [] },
          { words: text("Weeks"), blocks: [] },
        ],
      },
    ]);
  });

  it("puts a list below the item it belongs to, and goes on with an indented line", () => {
    expect(blocksOf("- One\n  goes on\n  1. In it\n- Two")).toEqual([
      {
        kind: "list",
        first: null,
        items: [
          {
            words: text("One goes on"),
            blocks: [{ kind: "list", first: 1, items: [{ words: text("In it"), blocks: [] }] }],
          },
          { words: text("Two"), blocks: [] },
        ],
      },
    ]);
  });

  it("keeps the number a list begins with, over empty lines", () => {
    const [list] = blocksOf("3. a\n\n4. b");
    expect(list).toMatchObject({ kind: "list", first: 3, items: [{}, {}] });
  });

  it("keeps a program and a table as they are written", () => {
    expect(blocksOf("```ts\nconst a = 1;\n\n# no heading\n```\n| a | b |\n|---|---|")).toEqual([
      { kind: "code", text: "const a = 1;\n\n# no heading" },
      { kind: "code", text: "| a | b |\n|---|---|" },
    ]);
    expect(blocksOf("```\nnever closed")).toEqual([{ kind: "code", text: "never closed" }]);
  });

  it("shows a task with its box, a quote as text, and leaves out a ruled line", () => {
    expect(blocksOf("- [x] Done\n- [ ] Open\n\n> Said\n\n---\nEnd")).toEqual([
      {
        kind: "list",
        first: null,
        items: [
          { words: text("☑ Done"), blocks: [] },
          { words: text("☐ Open"), blocks: [] },
        ],
      },
      { kind: "text", words: text("Said") },
      { kind: "text", words: text("End") },
    ]);
  });

  it("loses no word of a long text, in no time", () => {
    const long = Array.from({ length: 900 }, (_, i) => `${"  ".repeat(i % 7)}- step*${i} \`x`).join(
      "\n",
    );
    const since = performance.now();
    const shown = JSON.stringify(blocksOf(long + "*".repeat(5000) + "[".repeat(5000)));
    expect(performance.now() - since).toBeLessThan(200);
    for (const i of [0, 450, 899]) expect(shown).toContain(`step*${i} \`x`);
  });
});
